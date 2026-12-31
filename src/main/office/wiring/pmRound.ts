// Office mode (D123): the PM's 15-minute round — the idle Office sessions go first, then the PM gets one
// board summary (D143: the same board again skips the round). D145: the lifecycle cleanup runs on the tick.

import type { OfficeWiringContext } from './context'
import type { OfficeAdvisorRole } from '../../../shared/officeTypes'
import { errorMessage } from '../../../shared/guards'
import type { OfficeTask } from '../officeContract'
import { cleanableDevelopers } from '../officeRecovery'
import { adviserToRefresh, pmRoundNeeded, pmRoundSignature } from '../officeAutoRecovery'
import { recoveryOn } from '../../../shared/officeRecovery'
import { PM_ROUND_MS, idleOfficeSessionsToRemove, isOpenOfficeTask, officeTasksDueForLifecycleCleanup, pmRoundPrompt } from '../officeWiringLogic'
import { OFFICE_BOARD_LOG_ID } from './rules'

export interface CreatePmRoundDeps extends Pick<OfficeWiringContext, 'addActivity' | 'addFlow' | 'advisorRoles' | 'asksInFlight' | 'autoFailures' | 'backingOff' | 'cleanupDeveloperNow' | 'deps' | 'developerSessions' | 'forgetDeveloperOverride' | 'io' | 'officeTasks' | 'readSettings' | 'removeSessionForGood' | 'sendOfficeText' | 'sessionsApi' | 'summarizeFreshAdvisor'> {}

export interface CreatePmRoundCapability extends Pick<OfficeWiringContext, 'refreshLongAdviser' | 'removeIdleOfficeSessions' | 'lifecycleCleanupTask' | 'runLifecycleCleanup' | 'checkPmRound' | 'schedulePmRound' | 'stopPmRound' | 'startPmRound'> {}

export function createPmRound(ctx: CreatePmRoundDeps): CreatePmRoundCapability {

  const {
    addActivity,
    addFlow,
    advisorRoles,
    asksInFlight,
    autoFailures,
    backingOff,
    cleanupDeveloperNow,
    deps,
    developerSessions,
    forgetDeveloperOverride,
    io,
    officeTasks,
    readSettings,
    removeSessionForGood,
    sendOfficeText,
    sessionsApi,
    summarizeFreshAdvisor
  } = ctx

  // ---- D123: the PM's 15-minute round and the idle Office sessions -------------------------------------------------
  let pmRoundTimer: ReturnType<typeof setTimeout> | null = null
  let pmRoundRunning = false
  /** D143: what the board looked like at the PM's last round; the same board again skips the round. */
  let lastPmRoundSignature: string | undefined

  /**
   * D143: one idle adviser with a long conversation (ADVISER_FRESH_AT_TURNS+) is summarized into its hub and started
   * fresh, so every later ask carries a short conversation. One per tick; a failed summary leaves it as it was.
   */
  const refreshLongAdviser = async (tasks: readonly OfficeTask[]): Promise<void> => {
    const advisers = advisorRoles().flatMap((role) => {
      const id = sessionsApi.findAdvisor(role)?.id
      if (id === undefined) return []
      const activityNow = deps.getRuntime(id)?.activity
      return [{ role, turns: deps.turnsOf(id).length, working: activityNow === 'working' || activityNow === 'needs-input' }]
    })
    const askingRoles = new Set<string>(asksInFlight.flatMap((ask) => [ask.to, ask.from]))
    const now = io.now()
    const candidates = advisers.filter((adviser) => !backingOff(`fresh:${adviser.role}`, now))
    const role = adviserToRefresh({ advisers: candidates, tasks, askingRoles })
    if (role === undefined) return
    const turns = advisers.find((adviser) => adviser.role === role)?.turns ?? 0
    try {
      await summarizeFreshAdvisor(role as OfficeAdvisorRole)
      addActivity({
        at: io.now(),
        taskId: OFFICE_BOARD_LOG_ID,
        actor: 'Office',
        kind: 'flow',
        text: `Auto recovery: ${role} had ${String(turns)} turns; summarized into its hub and started fresh`
      })
    } catch (error) {
      // A failed summary leaves the conversation as it was; it is not tried again (one turn each) for a while.
      autoFailures.set(`fresh:${role}`, now)
      deps.onError('office auto fresh adviser', error)
    }
  }

  /** D123: removes Office sessions idle 4h+ with nothing unfinished; one failure never stops the others. */
  const removeIdleOfficeSessions = async (tasks: readonly OfficeTask[]): Promise<void> => {
    const ids = idleOfficeSessionsToRemove({
      sessions: deps.store.get().sessions,
      tasks,
      cleanableDeveloperIds: cleanableDevelopers(tasks, developerSessions()),
      activeOf: (sessionId) => deps.getRuntime(sessionId)?.activity,
      now: io.now()
    })
    for (const sessionId of ids) {
      const session = deps.store.get().sessions.find((candidate) => candidate.id === sessionId)
      if (session === undefined || session.officeRole === undefined) continue
      try {
        if (session.officeRole === 'developer') await cleanupDeveloperNow(sessionId)
        else if (session.officeRole === 'tester') removeSessionForGood(sessionId)
        else deps.removeSession(sessionId)
        addActivity({
          at: io.now(),
          taskId: OFFICE_BOARD_LOG_ID,
          actor: 'Office',
          kind: 'flow',
          text: `Removed ${session.name}: no activity for 4h+`
        })
      } catch (error) {
        deps.onError('office idle remove', error)
      }
    }
  }

  /**
   * D145: remove a task's Office sessions and delete its worktree from disk when safe (never the repo folder).
   * Uncommitted / unsafe deletes fall back to forget-only so the TTL can try again later when the folder is clean.
   */
  const lifecycleCleanupTask = async (task: OfficeTask, reason: string): Promise<void> => {
    const sessions = deps.store.get().sessions
    const developer =
      task.developerSession === undefined
        ? undefined
        : sessions.find((candidate) => candidate.id === task.developerSession)
    const tester =
      task.testerSession === undefined
        ? undefined
        : sessions.find((candidate) => candidate.id === task.testerSession)
    const worktreeIds = new Set<string>()
    if (developer?.worktreeId !== undefined) worktreeIds.add(developer.worktreeId)
    if (tester?.worktreeId !== undefined) worktreeIds.add(tester.worktreeId)
    const diskNotes: string[] = []
    if (worktreeIds.size === 0) {
      if (developer !== undefined) deps.removeSession(developer.id)
      if (tester !== undefined && tester.id !== developer?.id) deps.removeSession(tester.id)
    } else {
      for (const worktreeId of worktreeIds) {
        const worktree = deps.store.get().worktrees?.find((candidate) => candidate.id === worktreeId)
        if (worktree?.main === true) {
          // Never touch the repository folder; only drop sessions that pointed at it.
          for (const session of sessions) {
            if (session.worktreeId === worktreeId) deps.removeSession(session.id)
          }
          diskNotes.push('repo folder kept')
          continue
        }
        if (deps.removeWorktreeFromDisk !== undefined) {
          try {
            const result = await deps.removeWorktreeFromDisk(worktreeId)
            diskNotes.push(
              result.folderDeleted
                ? `folder deleted${result.branchDeleted ? ', branch deleted' : ''}`
                : result.note !== undefined
                  ? result.note
                  : 'folder kept'
            )
          } catch (error) {
            // Uncommitted / refusal: forget the SessionDeck entry only; the next TTL pass retries disk delete.
            deps.removeWorktree(worktreeId)
            diskNotes.push(`folder kept (${errorMessage(error)})`)
          }
        } else {
          deps.removeWorktree(worktreeId)
          diskNotes.push('folder kept')
        }
      }
      // A tester/developer without a worktree may still remain after the trees above were removed.
      const remaining = deps.store.get().sessions
      if (developer !== undefined && remaining.some((session) => session.id === developer.id)) {
        deps.removeSession(developer.id)
      }
      if (
        tester !== undefined &&
        tester.id !== developer?.id &&
        remaining.some((session) => session.id === tester.id)
      ) {
        deps.removeSession(tester.id)
      }
    }
    const diskNote = diskNotes.length > 0 ? `; ${diskNotes.join('; ')}` : ''
    if (task.developerSession !== undefined) await forgetDeveloperOverride(task.developerSession)
    try {
      await officeTasks.update(task.id, {
        developerSession: '',
        testerSession: '',
        note: `Lifecycle cleanup (${reason})${diskNote}`
      })
    } catch (error) {
      deps.onError('office lifecycle cleanup note', error)
    }
    addFlow(task.id, `Lifecycle cleanup (${reason})${diskNote}`)
  }

  /** D145: TTL (3 days after done/cancelled) and merge-to-main/master cleanup; one failure never stops the others. */
  const runLifecycleCleanup = async (
    tasks: readonly OfficeTask[],
    mergedTaskIds: ReadonlySet<string> = new Set()
  ): Promise<void> => {
    const due = officeTasksDueForLifecycleCleanup(tasks, io.now(), mergedTaskIds)
    for (const task of due) {
      try {
        const reason = mergedTaskIds.has(task.id) ? 'merged into main/master' : 'done/cancelled for 3 days'
        await lifecycleCleanupTask(task, reason)
      } catch (error) {
        deps.onError('office lifecycle cleanup', error)
      }
    }
  }

  /**
   * D123: one PM round. Idle sessions go first (also with no work on the board), then the PM gets ONE board summary when
   * any task is open and it is not already working; a running turn is never interrupted (the next round tries again).
   */
  const checkPmRound = async (): Promise<void> => {
    const tasks = await officeTasks.list()
    await removeIdleOfficeSessions(tasks)
    // D145: done/cancelled past 3 days lose their sessions and worktree folder when safe.
    await runLifecycleCleanup(tasks)
    const recovery = readSettings().recovery
    if (recoveryOn(recovery, 'autoFreshAdvisers')) await refreshLongAdviser(tasks)
    const open = tasks.filter(isOpenOfficeTask)
    if (open.length === 0) return
    if (!advisorRoles().includes('pm')) return
    // D143: nothing the PM can act on changed since its last round = no PM turn (the watchdog still runs each minute).
    if (recoveryOn(recovery, 'quietPmRound') && !pmRoundNeeded(tasks, lastPmRoundSignature)) return
    const pm = sessionsApi.findAdvisor('pm')?.id
    if (pm === undefined) return
    if (deps.getRuntime(pm)?.activity === 'working') return
    try {
      await sendOfficeText('pm-round', pm, pmRoundPrompt(tasks, io.now()))
      lastPmRoundSignature = pmRoundSignature(tasks)
      addActivity({
        at: io.now(),
        taskId: OFFICE_BOARD_LOG_ID,
        actor: 'Office',
        kind: 'flow',
        text: `PM round: ${String(open.length)} open ${open.length === 1 ? 'task' : 'tasks'}`
      })
    } catch (error) {
      deps.onError('office pm round', error)
    }
  }

  const schedulePmRound = (): void => {
    pmRoundTimer = io.setTimeout(() => {
      pmRoundTimer = null
      void checkPmRound()
        .catch((error: unknown) => deps.onError('office pm round', error))
        .finally(() => {
          if (pmRoundRunning) schedulePmRound()
        })
    }, PM_ROUND_MS)
  }

  /** D123: no PM round (and no idle removal) runs after the Office stops. */
  const startPmRound = (): void => {
    if (!pmRoundRunning) {
      pmRoundRunning = true
      schedulePmRound()
    }
  }

  const stopPmRound = (): void => {
    pmRoundRunning = false
    if (pmRoundTimer !== null) {
      io.clearTimeout(pmRoundTimer)
      pmRoundTimer = null
    }
  }

  return {
    refreshLongAdviser,
    removeIdleOfficeSessions,
    lifecycleCleanupTask,
    runLifecycleCleanup,
    checkPmRound,
    schedulePmRound,
    stopPmRound,
    startPmRound
  }

}
