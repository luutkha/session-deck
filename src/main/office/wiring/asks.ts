// Office mode (D104): asking one adviser and waiting for its answer — one ask per adviser at a time (D104),
// the ask window a task is charged for (D120) and the sessions the usage limit stopped (D105).

import type { OfficeWiringContext } from './context'
import type { OfficeAdvisorRole, OfficeRole } from '../../../shared/officeTypes'
import { errorMessage } from '../../../shared/guards'
import { taskSpend } from '../officeBudget'
import type { AdviserWindow } from '../officeBudget'
import { assertPromptTyped, isQueuedSend, isUnreadableAnswer } from '../officeWiringLogic'
import { ASK_START_RETRIES, ASK_START_RETRY_MS, ASK_TIMEOUT_SECONDS } from './rules'

export interface CreateAsksDeps extends Pick<OfficeWiringContext, 'addActivity' | 'deps' | 'ensureTesterForTask' | 'io' | 'officeTasks' | 'sendOfficeText' | 'service' | 'template'> {}

export interface CreateAsksCapability extends Pick<OfficeWiringContext, 'askChains' | 'asksInFlight' | 'limitedSessions' | 'adviserWindows' | 'windowsFor' | 'askRole'> {}

export function createAsks(ctx: CreateAsksDeps): CreateAsksCapability {

  const {
    addActivity,
    deps,
    ensureTesterForTask,
    io,
    officeTasks,
    sendOfficeText,
    service,
    template
  } = ctx

  // ---- the tools the Office sessions call ------------------------------------------------------------------------
  /**
   * D104: asks to one adviser run one at a time (a second question would land in the same turn), so two askers can
   * never read each other's answer. The in-flight pairs also stop a deadlock: a role that is itself waiting on the
   * caller is asked back only to be refused.
   */
  const askChains = new Map<OfficeAdvisorRole, Promise<unknown>>()
  const asksInFlight: { readonly from: OfficeRole; readonly to: OfficeAdvisorRole }[] = []
  /** D105: the sessions Claude's usage limit stopped, so an ask stuck on one says why instead of "did not finish". */
  const limitedSessions = new Set<string>()
  /** D120: adviser ask windows per task; advisers are shared, so only these turns count toward a task's spend. */
  const adviserWindows = new Map<string, AdviserWindow[]>()
  const windowsFor = (taskId: string): readonly AdviserWindow[] => adviserWindows.get(taskId) ?? []

  const askRole = (
    role: OfficeAdvisorRole,
    from: OfficeRole,
    question: string,
    options?: { readonly taskId?: string }
  ): Promise<string> => {
    if (asksInFlight.some((ask) => ask.from === role && ask.to === from)) {
      return Promise.reject(new Error(`${role} is waiting for your answer; answer it without asking it back.`))
    }
    const inFlight = { from, to: role }
    asksInFlight.push(inFlight)
    const run = (askChains.get(role) ?? Promise.resolve()).then(async (): Promise<string> => {
      let askedSessionId: string | undefined
      // D120: an ask about a task is its advice window; the turns the adviser spends in it belong to that task.
      const askedFrom = io.now()
      try {
        let session: { readonly id: string; readonly name: string }
        if (role === 'tester') {
          // D118: never ensureAdvisor('tester') — use the task's ticket-bound Tester only.
          const taskId = options?.taskId?.trim()
          if (taskId === undefined || taskId.length === 0) {
            throw new Error('Asking the Tester requires task_id so the ticket-bound Tester session is used.')
          }
          const task = await officeTasks.get(taskId)
          if (task === undefined) throw new Error(`No task with id ${taskId}.`)
          const ensured = await ensureTesterForTask(task)
          session = { id: ensured.sessionId, name: ensured.name }
        } else {
          const ensured = await service.ensureAdvisor(role)
          session = { id: ensured.id, name: ensured.name }
        }
        askedSessionId = session.id
        const typed = await sendOfficeText(
          session.id,
          session.id,
          `[Office] ${template(from).title} asks: ${question}\n\nAnswer concisely.`
        )
        // D119: a queued prompt was not typed now; reading the previous turn's answer would be a wrong answer.
        if (isQueuedSend(typed)) throw new Error('the adviser is busy (the question was queued)')
        // A refused prompt (e.g. the folder-trust question) must fail now, not after waiting minutes for no answer.
        assertPromptTyped(session.name, typed)
        const waited = await deps.runJarvisTool('wait_for_session', {
          session: session.id,
          timeout_seconds: ASK_TIMEOUT_SECONDS
        })
        // D104: the waiter says "still working" when it gave up; the adviser's PREVIOUS answer must never pass for one.
        if (/still working/i.test(waited)) {
          throw new Error(`the adviser did not finish within ${ASK_TIMEOUT_SECONDS} s`)
        }
        let answer = await deps.runJarvisTool('get_last_answer', { session: session.id })
        // D122: a session that has just started can look idle before its first turn begins (Claude Code 2.1.33x shows
        // its trust notice with no menu), so "no conversation yet" is read again a few times before it counts.
        for (let retry = 0; retry < ASK_START_RETRIES && isUnreadableAnswer(answer); retry += 1) {
          await io.sleep(ASK_START_RETRY_MS)
          const again = await deps.runJarvisTool('wait_for_session', {
            session: session.id,
            timeout_seconds: ASK_TIMEOUT_SECONDS
          })
          if (/still working/i.test(again)) {
            throw new Error(`the adviser did not finish within ${ASK_TIMEOUT_SECONDS} s`)
          }
          answer = await deps.runJarvisTool('get_last_answer', { session: session.id })
        }
        // D119: get_last_answer's "no conversation"/"no reply yet" texts carry a screen dump, not an answer.
        if (isUnreadableAnswer(answer)) throw new Error('the adviser gave no readable answer')
        if (answer.trim() === '') throw new Error('the adviser gave no answer')
        // D120: a task's activity records the answers that moved it forward.
        const answeredTask = options?.taskId?.trim() ?? ''
        if (answeredTask.length > 0) {
          const answeredAt = io.now()
          const window = { sessionId: session.id, from: askedFrom, to: answeredAt }
          const windows = adviserWindows.get(answeredTask) ?? []
          // D122: the ask's cost is the same measured delta the D120 budget sees, so it is added to adviserCostUsd
          // without counting a Tester/developer turn twice (taskSpend already owns those sessions).
          const tasks = await officeTasks.list()
          const askedTask = await officeTasks.get(answeredTask)
          if (askedTask !== undefined) {
            const before = taskSpend(askedTask, tasks, deps.turnsOf, answeredAt, windows)
            const withAsk = taskSpend(askedTask, tasks, deps.turnsOf, answeredAt, [...windows, window])
            const delta = withAsk === undefined ? undefined : withAsk - (before ?? 0)
            if (delta !== undefined && delta > 0) {
              try {
                await officeTasks.update(answeredTask, {
                  adviserCostUsd: (askedTask.adviserCostUsd ?? 0) + delta
                })
              } catch (error) {
                // The answer stands even when its cost cannot be written.
                deps.onError('office adviser cost', error)
              }
            }
          }
          // D120: the adviser's turns inside the ask belong to the task's spend.
          adviserWindows.set(answeredTask, [...windows, window])
          addActivity({
            at: answeredAt,
            taskId: answeredTask,
            actor: template(role).title,
            kind: 'answer',
            text: `${template(role).title} answered ${template(from).title}: ${answer.trim()}`
          })
        }
        return answer
      } catch (error) {
        // D105: a turn cut by the usage limit is not a slow adviser: saying so lets the person wait for the reset.
        const detail =
          askedSessionId !== undefined && limitedSessions.has(askedSessionId)
            ? "the adviser hit Claude's usage limit"
            : errorMessage(error)
        throw new Error(`Office could not get an answer from ${role}: ${detail}`)
      }
    })
    askChains.set(role, run.then(() => undefined, () => undefined))
    return run.finally(() => {
      const index = asksInFlight.indexOf(inFlight)
      if (index >= 0) asksInFlight.splice(index, 1)
    })
  }

  return {
    askChains,
    asksInFlight,
    limitedSessions,
    adviserWindows,
    windowsFor,
    askRole
  }

}
