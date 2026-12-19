// Office mode (D104): the actions the window and Jarvis trigger on a task — retry, nudge, reroute,
// continue and start (D119: one cancel path for all of them lives next door).

import type { OfficeWiringContext } from './context'
import type { OfficeTask } from '../officeContract'
import { daySpend, localDayStart, taskSpend } from '../officeBudget'
import { nextAutoStartBacklogTask } from '../officeWiringLogic'
import { DEVELOPER_OWNED_STATUSES } from './rules'
import { sendBriefToPm } from './briefs'

export interface CreateTaskActionsDeps extends Pick<OfficeWiringContext, 'addFlow' | 'briefDeps' | 'budgetPauses' | 'currentAdviserSessions' | 'deps' | 'inferBudgetScope' | 'io' | 'officeTasks' | 'readSettings' | 'saveDayOverride' | 'sendStep' | 'service' | 'sessionsApi' | 'windowsFor'> {}

export interface CreateTaskActionsCapability extends Pick<OfficeWiringContext, 'resendLastStep' | 'retryTask' | 'continueTask' | 'startBacklogTask' | 'maybeAutoStartBacklog' | 'markReviewedTask' | 'ownerSessionId' | 'isPmOwned' | 'nudgeTask' | 'sendNudge' | 'rerouteTask'> {}

export function createTaskActions(ctx: CreateTaskActionsDeps): CreateTaskActionsCapability {

  const {
    addFlow,
    briefDeps,
    budgetPauses,
    currentAdviserSessions,
    deps,
    inferBudgetScope,
    io,
    officeTasks,
    readSettings,
    saveDayOverride,
    sendStep,
    service,
    sessionsApi,
    windowsFor
  } = ctx

  /** D105: resends the task's last step to the same session, after waking it if the app restarted since. */
  const resendLastStep = async (task: OfficeTask): Promise<void> => {
    const step = task.lastStep
    if (step === undefined) throw new Error('Nothing to retry yet for this task.')
    sessionsApi.revive(step.sessionId)
    await sendStep(task.id, step.sessionId, step.label, `[Office] Retry of the last step: ${step.prompt}`)
    // sendStep records what it typed; keep the original step so a second Retry resends the step, not its retry.
    await officeTasks.update(task.id, { lastStep: step })
  }

  /** Retry re-sends the task's last step. */
  const retryTask = async (task: OfficeTask): Promise<void> => {
    if (task.lastStep === undefined) throw new Error('Nothing to retry yet for this task.')
    if (task.status === 'pending-question') {
      throw new Error(`Task ${task.id} is waiting for the real person's answers; retry it once they have answered.`)
    }
    if (task.status === 'done' || task.status === 'cancelled') {
      throw new Error(`Task ${task.id} is ${task.status}; there is nothing to retry.`)
    }
    await resendLastStep(task)
  }


  /**
   * D105: a paused task goes back to work: its pause is cleared, a budget pause is given room (one more per-task cap, or
   * a raised day cap) and its last step is resent, so the session that stopped carries on where it was.
   */
  const continueTask = async (task: OfficeTask): Promise<void> => {
    const paused = task.paused
    if (paused === undefined) throw new Error(`Task ${task.id} is not paused.`)
    // Checked before the pause is cleared: a task with nothing to resend must not look active again.
    if (task.lastStep === undefined) throw new Error('Nothing to resume yet for this task.')
    // D120: a budget pause from before this build has no persisted scope, so the spend says which cap it hit.
    const pauseKind =
      paused.scope ??
      budgetPauses.get(task.id) ??
      (paused.reason === 'budget' ? await inferBudgetScope(task) : undefined)
    budgetPauses.delete(task.id)
    const perTaskUsd = readSettings().budget.perTaskUsd
    let budgetUsd: number | undefined
    if (paused.reason === 'budget' && pauseKind === 'day') {
      // A day pause is not this task's fault: today's cap is raised by one more day's budget.
      const now = io.now()
      const perDayUsd = readSettings().budget.perDayUsd
      if (perDayUsd > 0) {
        const spent = daySpend(
          await officeTasks.list(),
          deps.turnsOf,
          localDayStart(now),
          now,
          currentAdviserSessions()
        )
        await saveDayOverride(spent + perDayUsd)
      }
    } else if (paused.reason === 'budget') {
      const cap = task.budgetUsd ?? perTaskUsd
      if (cap > 0 && perTaskUsd > 0) {
        const spent =
          taskSpend(task, await officeTasks.list(), deps.turnsOf, io.now(), windowsFor(task.id)) ?? 0
        budgetUsd = spent + perTaskUsd
      }
    }
    await officeTasks.update(task.id, {
      paused: null,
      note: 'Continued by the user',
      ...(budgetUsd !== undefined ? { budgetUsd } : {})
    })
    await resendLastStep(task)
  }

  /** D105: Start sends a backlog task to the Tech Lead with the same brief a new task gets. */
  const startBacklogTask = async (task: OfficeTask, note = 'Started by the user'): Promise<void> => {
    if (task.status !== 'backlog') {
      throw new Error(`Task ${task.id} is ${task.status}; only a backlog task can be started.`)
    }
    await service.ensureAllAdvisors()
    const started = await officeTasks.update(task.id, { status: 'planning', note })
    await sendBriefToPm(briefDeps, started)
  }

  let autoStartingBacklog = false
  /**
   * D145: when Auto-start backlog is on and nothing outside the backlog is unfinished, start the next backlog
   * task (priority then oldest created). One at a time — a second call sees open work after the first starts.
   */
  const maybeAutoStartBacklog = async (): Promise<void> => {
    if (autoStartingBacklog) return
    autoStartingBacklog = true
    try {
      const settings = readSettings()
      const enabled = settings.workflow.autoStartBacklog !== false
      const tasks = await officeTasks.list()
      const next = nextAutoStartBacklogTask(tasks, enabled)
      if (next === undefined) return
      await startBacklogTask(next, 'Auto-started from the backlog')
      addFlow(next.id, `Auto-started ${next.id} from the backlog`)
    } finally {
      autoStartingBacklog = false
    }
  }

  /** D105: the person read the changes (workflow.reviewBeforeLand); only a developer's worktree has changes to read. */
  const markReviewedTask = async (task: OfficeTask): Promise<void> => {
    const session =
      task.developerSession === undefined
        ? undefined
        : deps.store.get().sessions.find((candidate) => candidate.id === task.developerSession)
    if (session?.worktreeId === undefined) throw new Error('This task has no developer worktree to review.')
    await officeTasks.update(task.id, { reviewed: { at: io.now() }, note: 'Changes reviewed by the user' })
  }

  /**
   * D119: the session that owns the work for nudge/stuck: the task's ticket Tester, the developer of assigned/in-progress/
   * review work when the Tech Lead (or nobody) owns it, else the owner role's adviser (PM when nothing says otherwise).
   */
  const ownerSessionId = (task: OfficeTask): string | undefined => {
    if (task.ownerRole === 'tester') return task.testerSession
    if (task.ownerRole === 'techlead' || task.ownerRole === undefined) {
      if (task.developerSession !== undefined && DEVELOPER_OWNED_STATUSES.includes(task.status)) {
        return task.developerSession
      }
    }
    if (task.ownerRole !== undefined) return sessionsApi.findAdvisor(task.ownerRole)?.id
    return sessionsApi.findAdvisor('pm')?.id ?? sessionsApi.findAdvisor('techlead')?.id
  }

  /** D119: the PM owns a task while ownerRole is absent ("still with PM") or PM. Such a task is never auto-rerouted. */
  const isPmOwned = (task: OfficeTask): boolean => task.ownerRole === undefined || task.ownerRole === 'pm'

  /**
   * A nudge asks the current owner how far it is (developer, ownerRole adviser or ticket Tester, else PM). D123: the
   * PM's office_nudge may add one line to it.
   */
  const nudgeTask = async (task: OfficeTask, message?: string): Promise<void> => {
    await sendNudge(task, message)
    // D143: a nudge is not a step of the work: Retry (and the stuck ladder's resend) must still resend the real step.
    if (task.lastStep !== undefined) await officeTasks.update(task.id, { lastStep: task.lastStep })
  }

  const sendNudge = async (task: OfficeTask, message?: string): Promise<void> => {
    const target = ownerSessionId(task)
    if (target === undefined) throw new Error('There is no one to nudge for this task yet.')
    const extra = message === undefined || message.trim().length === 0 ? '' : `\n${message.trim()}`
    // The developer's own wording: it reports with office_report; an adviser continues or explains the block.
    if (target === task.developerSession) {
      await sendStep(
        task.id,
        target,
        'Nudge',
        `[Office] Status check on task ${task.id}: report where you are with office_report and continue.${extra}`
      )
      return
    }
    await sendStep(
      task.id,
      target,
      'Nudge',
      `[Office] Status check on task ${task.id} (${task.status}): continue it or tell me what blocks it.${extra}`
    )
  }

  /** Sends a stuck task back to PM so one owner is chosen again. */
  const rerouteTask = async (task: OfficeTask): Promise<void> => {
    if (task.status === 'done' || task.status === 'cancelled') {
      throw new Error(`Task ${task.id} is ${task.status}; there is nothing to reroute.`)
    }
    await officeTasks.update(task.id, {
      stuck: null,
      ownerRole: null,
      note: 'Reroute requested by the user'
    })
    const refreshed = await officeTasks.get(task.id)
    if (refreshed === undefined) throw new Error(`No task with id ${task.id}.`)
    await sendBriefToPm(briefDeps, refreshed)
  }

  return {
    resendLastStep,
    retryTask,
    continueTask,
    startBacklogTask,
    maybeAutoStartBacklog,
    markReviewedTask,
    ownerSessionId,
    isPmOwned,
    nudgeTask,
    sendNudge,
    rerouteTask
  }

}
