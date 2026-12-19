// Office mode (D105): Claude's usage limit and the app restart — a task the limit stopped is paused and
// continued when the window resets; a task nobody works on any more is paused on the next start (D145).

import type { OfficeWiringContext } from './context'
import { activeTaskOfSession, tasksPausedForQuota, tasksPausedForRestart, tasksToPauseOnStart } from '../officeRecovery'
import type { SessionActivity } from '../officeRecovery'

export interface CreateQuotaDeps extends Pick<OfficeWiringContext, 'continueTask' | 'deps' | 'getKnownTasks' | 'io' | 'limitedSessions' | 'officeTasks' | 'reportError'> {}

export interface CreateQuotaCapability extends Pick<OfficeWiringContext, 'pauseForQuota' | 'continueQuotaTasks' | 'continueRestartTasks' | 'activityOf' | 'pauseLostTasks'> {}

export function createQuota(ctx: CreateQuotaDeps): CreateQuotaCapability {

  const {
    continueTask,
    deps,
    getKnownTasks,
    io,
    limitedSessions,
    officeTasks,
    reportError
  } = ctx

  /** The task a developer session works on now, paused because Claude's usage limit cut its turn. */
  const pauseForQuota = async (sessionId: string): Promise<void> => {
    const task = activeTaskOfSession(await officeTasks.list(), sessionId)
    if (task === undefined || task.paused !== undefined) return
    await officeTasks.update(task.id, {
      paused: { reason: 'quota', at: io.now() },
      note: "Paused: Claude's usage limit"
    })
  }

  /** D105: the 5-hour window reset: the tasks it stopped continue, in order; a failure is reported, never thrown. */
  const continueQuotaTasks = async (): Promise<void> => {
    limitedSessions.clear()
    for (const id of tasksPausedForQuota(await officeTasks.list())) {
      const task = await officeTasks.get(id)
      if (task === undefined) continue
      try {
        await continueTask(task)
      } catch (error) {
        reportError('Office quota continue', error)
      }
    }
  }

  /** D120: Continue all: restart-paused tasks resume in priority order, one at a time; a failure is reported once. */
  const continueRestartTasks = async (): Promise<void> => {
    for (const id of tasksPausedForRestart(await officeTasks.list())) {
      const task = await officeTasks.get(id)
      if (task === undefined) continue
      try {
        await continueTask(task)
      } catch (error) {
        reportError('Office restart continue', error)
      }
    }
  }

  /** What a session was doing when the app closed: a running turn is still working, a gone session is missing. */
  const activityOf = (sessionId: string): SessionActivity => {
    const session = deps.store.get().sessions.find((candidate) => candidate.id === sessionId)
    if (session === undefined) return 'missing'
    return deps.getRuntime(sessionId)?.activity === 'working' ? 'working' : 'idle'
  }


  const pauseLostTasks = async (): Promise<void> => {
    for (const id of tasksToPauseOnStart(getKnownTasks(), activityOf)) {
      try {
        await officeTasks.update(id, {
          paused: { reason: 'restart', at: io.now() },
          note: 'Paused: the app restarted'
        })
      } catch (error) {
        reportError('Office restart', error)
      }
    }
  }

  return {
    pauseForQuota,
    continueQuotaTasks,
    continueRestartTasks,
    activityOf,
    pauseLostTasks
  }

}
