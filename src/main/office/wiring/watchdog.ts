// Office mode (D119): the one-minute watchdog — the stuck ladder for an idle owner, the missing owner that is
// recreated, and the reminders for the questions that wait for the person (D144).

import type { OfficeWiringContext } from './context'
import type { OfficeTask } from '../officeContract'
import { STUCK_NUDGE_MS, questionReminderBody, questionReminderStage, stalledWaitText, stalledWaits } from '../officeAutoRecovery'
import { recoveryOn } from '../../../shared/officeRecovery'
import { questionsForTask } from '../officeWiringLogic'
import { STUCK_WATCH_MS } from './rules'
import { sendBriefToPm } from './briefs'

export interface CreateWatchdogDeps extends Pick<OfficeWiringContext, 'addFlow' | 'advisorRoles' | 'briefDeps' | 'buildTesterOwnedBrief' | 'climbStuckLadder' | 'deps' | 'developerSlotFree' | 'ensureTesterForTask' | 'hangs' | 'io' | 'noticeWaitingForInput' | 'officeTasks' | 'ownerSessionId' | 'questionHub' | 'readSettings' | 'recoverHang' | 'reportError' | 'resumeDayBudgetIfDue' | 'resumeQuotaPauseIfDue' | 'retryAgentError' | 'sendStep' | 'service'> {}

export interface CreateWatchdogCapability extends Pick<OfficeWiringContext, 'checkStuckOwners' | 'recoverMissingOwner' | 'scheduleStuckWatch' | 'stopStuckWatch' | 'startStuckWatch'> {}

export function createWatchdog(ctx: CreateWatchdogDeps): CreateWatchdogCapability {

  const {
    addFlow,
    advisorRoles,
    briefDeps,
    buildTesterOwnedBrief,
    climbStuckLadder,
    deps,
    developerSlotFree,
    ensureTesterForTask,
    hangs,
    io,
    noticeWaitingForInput,
    officeTasks,
    ownerSessionId,
    questionHub,
    readSettings,
    recoverHang,
    reportError,
    resumeDayBudgetIfDue,
    resumeQuotaPauseIfDue,
    retryAgentError,
    sendStep,
    service
  } = ctx

  let stuckTimer: ReturnType<typeof setTimeout> | null = null
  let stuckRunning = false
  /** D119: tasks whose missing-owner recovery already failed, so the banner hears it once, not every minute. */
  const stuckOwnerErrors = new Set<string>()

  /** D144: reminders already given, by task, oldest open question and stage; stalled-wait notices by task + blockers. */
  const remindersGiven = new Set<string>()
  const waitNoticesGiven = new Set<string>()

  /** D144: one reminder per task when its oldest open question has waited 1 hour, and one more at 4 hours. */
  const remindOpenQuestions = async (tasks: readonly OfficeTask[], now: number): Promise<void> => {
    const open = (await questionHub.list()).filter((question) => question.status === 'open')
    for (const task of tasks.filter((candidate) => candidate.status === 'pending-question')) {
      const mine = questionsForTask(open, task)
      const oldest = mine.reduce<number | undefined>((min, question) => (min === undefined || question.createdAt < min ? question.createdAt : min), undefined)
      if (oldest === undefined) continue
      const stage = questionReminderStage(oldest, now)
      if (stage === 0) continue
      const key = `${task.id}:${String(oldest)}:${String(stage)}`
      if (remindersGiven.has(key)) continue
      remindersGiven.add(key)
      deps.notify(`Office: ${task.title} waits for you`, questionReminderBody(mine.length, now - oldest))
      deps.playSound('office-question')
      addFlow(task.id, `Reminder ${String(stage)}: ${String(mine.length)} open question(s) still wait for the person`)
    }
  }

  /** D144: a task waiting behind work that cannot move by itself gets one note and one notice (per set of blockers). */
  const noticeStalledWaits = async (tasks: readonly OfficeTask[]): Promise<void> => {
    for (const wait of stalledWaits(tasks, { slotsFull: !developerSlotFree() })) {
      const key = `${wait.taskId}:${wait.blockers.map((blocker) => blocker.id).sort().join(',')}`
      if (waitNoticesGiven.has(key)) continue
      waitNoticesGiven.add(key)
      const text = stalledWaitText(wait)
      const title = tasks.find((task) => task.id === wait.taskId)?.title ?? wait.taskId
      await officeTasks.update(wait.taskId, { note: text })
      addFlow(wait.taskId, text)
      deps.notify(`Office: ${title} is waiting`, text)
    }
  }

  /**
   * The 1-minute watchdog (D119, D143). A quota pause past its reset continues; a working owner is only checked for a
   * hang; a waiting one is never typed into; a temporary error is retried first; otherwise the stuck ladder runs. A
   * missing owner is stuck too: a test task gets its ticket Tester recreated, anything else goes back to the PM once.
   */
  const checkStuckOwners = async (): Promise<void> => {
    const now = io.now()
    const recovery = readSettings().recovery
    const tasks = await officeTasks.list()
    const sessionExists = (id: string): boolean =>
      deps.store.get().sessions.some((session) => session.id === id)
    // D144: the person's open questions and the work waiting behind stalled tasks are never silent.
    try {
      if (recoveryOn(recovery, 'questionReminders')) await remindOpenQuestions(tasks, now)
      await noticeStalledWaits(tasks)
    } catch (error) {
      deps.onError('office reminders', error)
    }
    for (const task of tasks) {
      if (task.status === 'done' || task.status === 'cancelled' || task.status === 'backlog') continue
      try {
        if (task.paused !== undefined) {
          await resumeQuotaPauseIfDue(task, now, recoveryOn(recovery, 'opencodeWindow'))
          if (recoveryOn(recovery, 'resumeDayBudget')) await resumeDayBudgetIfDue(task, now)
          continue
        }
        if (task.status === 'pending-question') continue
        if (task.ownerRole === undefined && task.lastStep === undefined) continue
        const sessionId = ownerSessionId(task)
        // D119: no session (none was ever made, or the one bound was removed) is stuck, not "nothing to do".
        if (sessionId === undefined || !sessionExists(sessionId)) {
          if (now - (task.lastStep?.at ?? task.updatedAt) >= STUCK_NUDGE_MS) {
            await recoverMissingOwner(task, task.ownerRole ?? task.stuck?.role ?? 'pm')
          }
          continue
        }
        const ownerRuntime = deps.getRuntime(sessionId)
        const activityNow = ownerRuntime?.activity
        if (activityNow === 'working') {
          if (recoveryOn(recovery, 'hangCheck')) await recoverHang(task, sessionId, now)
          continue
        }
        if (hangs.get(task.id)?.notified !== true) hangs.delete(task.id)
        if (activityNow === 'needs-input') {
          await noticeWaitingForInput(task, sessionId, now)
          continue
        }
        if (recoveryOn(recovery, 'retryApiErrors') && (await retryAgentError(task, sessionId, now))) continue
        await climbStuckLadder(task, now, ownerRuntime?.activityAt)
      } catch (error) {
        // One task's failure never stops the others, and the timer keeps running.
        deps.onError('office stuck watch', error)
      }
    }
  }

  /** D119: a task whose owner session is gone is stuck: re-brief its ticket Tester, or send it back to PM once. */
  const recoverMissingOwner = async (task: OfficeTask, role: string): Promise<void> => {
    try {
      const now = io.now()
      if (task.intent === 'test' && advisorRoles().includes('tester')) {
        const tester = await ensureTesterForTask(task)
        const folder = deps.store.get().sessions.find((session) => session.id === tester.sessionId)?.cwd
        const brief = buildTesterOwnedBrief(
          { ...task, intent: 'test', ownerRole: 'tester', testerSession: tester.sessionId },
          folder,
          'Resume the test work and report pass/fail with evidence',
          'Test-only: do not implement features; do not tour BA/SA/DBA'
        )
        await officeTasks.update(task.id, {
          testerSession: tester.sessionId,
          ownerRole: 'tester',
          stuck: {
            role: 'tester',
            message: `Owner missing; the Tester was recreated`,
            at: now,
            count: (task.stuck?.count ?? 0) + 1
          },
          note: 'Stuck watchdog: recreated the missing Tester'
        })
        await sendStep(task.id, tester.sessionId, 'Tester brief (recovered)', brief)
        return
      }
      await officeTasks.update(task.id, {
        stuck: {
          role: task.ownerRole ?? 'pm',
          message: `Owner missing; rerouted to PM`,
          at: now,
          count: (task.stuck?.count ?? 0) + 1
        },
        ownerRole: null,
        note: `Stuck watchdog: owner (${role}) was missing; rerouted to PM`
      })
      const refreshed = await officeTasks.get(task.id)
      if (refreshed !== undefined) {
        await service.ensureAdvisor('pm')
        await sendBriefToPm(briefDeps, refreshed)
      }
    } catch (error) {
      // Never throw out of the timer every minute: the same task's recovery failure is reported once.
      if (!stuckOwnerErrors.has(task.id)) {
        stuckOwnerErrors.add(task.id)
        reportError('office stuck owner', error)
      }
    }
  }

  const scheduleStuckWatch = (): void => {
    stuckTimer = io.setTimeout(() => {
      stuckTimer = null
      void checkStuckOwners()
        .catch((error: unknown) => deps.onError('office stuck watch', error))
        .finally(() => {
          if (stuckRunning) scheduleStuckWatch()
        })
    }, STUCK_WATCH_MS)
  }

  /** D143: the watchdog runs only while the wiring is up. */
  const startStuckWatch = (): void => {
    if (!stuckRunning) {
      stuckRunning = true
      scheduleStuckWatch()
    }
  }

  const stopStuckWatch = (): void => {
    stuckRunning = false
    if (stuckTimer !== null) {
      io.clearTimeout(stuckTimer)
      stuckTimer = null
    }
  }

  return {
    checkStuckOwners,
    recoverMissingOwner,
    scheduleStuckWatch,
    stopStuckWatch,
    startStuckWatch
  }

}
