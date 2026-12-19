// Office mode (D120): the developer slots and the queue — how many developers work at once, which queued
// work starts next and which scoped assignment waits for its overlapping files to clear (D122).

import type { OfficeWiringContext } from './context'
import { errorMessage } from '../../../shared/guards'
import { assignmentBrief } from '../officeTaskPrompt'
import { ACTIVE_TASK_STATUSES, scopeBlockersFor } from './rules'

export interface CreateQueueDeps extends Pick<OfficeWiringContext, 'addFlow' | 'createDeveloperWithSetup' | 'deps' | 'getKnownTasks' | 'markScopeWait' | 'officeTasks' | 'pendingScopeAssignments' | 'readSettings' | 'reportError' | 'sendStep' | 'sessionNameOf'> {}

export interface CreateQueueCapability extends Pick<OfficeWiringContext, 'maxDevelopers' | 'runningDevelopers' | 'developerSlotFree' | 'startReadyScopedAssignments' | 'drainDeveloperQueue'> {}

export function createQueue(ctx: CreateQueueDeps): CreateQueueCapability {

  const {
    addFlow,
    createDeveloperWithSetup,
    deps,
    getKnownTasks,
    markScopeWait,
    officeTasks,
    pendingScopeAssignments,
    readSettings,
    reportError,
    sendStep,
    sessionNameOf
  } = ctx

  // ---- D120: developer slots and the queue -------------------------------------------------------------------------
  const maxDevelopers = (): number => readSettings().workflow.maxParallelDevelopers ?? 0

  /** Developers with work in hand now; a finished or backlogged task does not hold a slot. */
  const runningDevelopers = (): number => {
    const busy = new Set(
      getKnownTasks()
        .filter(
          (task) =>
            ACTIVE_TASK_STATUSES.includes(task.status) &&
            task.developerSession !== undefined &&
            (task.scopeWait?.length ?? 0) === 0
        )
        .map((task) => task.developerSession)
    )
    return deps.store
      .get()
      .sessions.filter(
        (session) => session.officeRole === 'developer' && session.closedAt === undefined && busy.has(session.id)
      ).length
  }

  const developerSlotFree = (): boolean => {
    const max = maxDevelopers()
    return max === 0 || runningDevelopers() < max
  }

  /** D122: starts direct office_assign work whose blockers have finished, oldest task first. */
  const startReadyScopedAssignments = async (): Promise<void> => {
    for (;;) {
      if (!developerSlotFree()) return
      const tasks = await officeTasks.list()
      const waiting = tasks.flatMap((task) =>
        task.developerSession === undefined ||
        task.queuedDeveloper !== undefined ||
        task.scopeWait === undefined ||
        task.scopeWait.length === 0 ||
        !ACTIVE_TASK_STATUSES.includes(task.status)
          ? []
          : [{ task, sessionId: task.developerSession, wait: task.scopeWait }]
      )
      let started = false
      for (const candidate of waiting) {
        const blockers = scopeBlockersFor(candidate.task, tasks)
        if (blockers.length > 0) {
          await markScopeWait(candidate.task, blockers)
          continue
        }
        const pending = pendingScopeAssignments.get(candidate.task.id)
        pendingScopeAssignments.delete(candidate.task.id)
        try {
          const released = await officeTasks.update(candidate.task.id, { scopeWait: null })
          await sendStep(
            candidate.task.id,
            candidate.sessionId,
            pending?.label ?? `Assignment to ${sessionNameOf(candidate.sessionId)}`,
            pending?.text ?? assignmentBrief(released)
          )
          addFlow(candidate.task.id, `Started ${candidate.task.id} after its scope cleared`)
        } catch (error) {
          // Keep the wait and its exact instructions so the next periodic check can retry a failed send.
          if (pending !== undefined) pendingScopeAssignments.set(candidate.task.id, pending)
          try {
            await officeTasks.update(candidate.task.id, { scopeWait: candidate.wait })
          } catch (noteError) {
            deps.onError('office scope wait restore', noteError)
          }
          reportError('Office scope wait', error)
          return
        }
        started = true
        break
      }
      if (!started) return
    }
  }

  let draining = false
  /** Starts queued work, oldest first, while a slot is free; one developer at a time so a burst cannot overfill. */
  const drainDeveloperQueue = async (): Promise<void> => {
    if (draining) return
    draining = true
    try {
      for (;;) {
        await startReadyScopedAssignments()
        if (!developerSlotFree()) return
        const tasks = await officeTasks.list()
        const waiting = tasks
          .flatMap((task) => (task.queuedDeveloper === undefined ? [] : [{ task, queued: task.queuedDeveloper }]))
          .filter((entry) => ACTIVE_TASK_STATUSES.includes(entry.task.status))
          .sort((left, right) => left.queued.at - right.queued.at)
        let next: (typeof waiting)[number] | undefined
        for (const candidate of waiting) {
          const blockers = scopeBlockersFor(candidate.task, tasks)
          if (blockers.length > 0) {
            // D122: a queued task with no session does not block other, independent scopes.
            await markScopeWait(candidate.task, blockers)
            continue
          }
          next = candidate
          break
        }
        if (next === undefined) return
        try {
          // The same path office_assign_developer uses: a real developer with its repo/agent, then its brief.
          const created = await createDeveloperWithSetup(
            {
              name: next.queued.name,
              ...(next.queued.repoId !== undefined ? { repoId: next.queued.repoId } : {}),
              ...(next.queued.agent !== undefined ? { agent: next.queued.agent } : {})
            },
            next.task
          )
          const attempt = (next.task.attempt ?? 0) + 1
          const updated = await officeTasks.update(next.task.id, {
            status: 'assigned',
            developerSession: created.id,
            attempt,
            queuedDeveloper: null,
            scopeWait: null,
            note: `Started from the queue for ${created.name}`
          })
          await sendStep(next.task.id, created.id, `Assignment to ${created.name}`, assignmentBrief(updated))
          addFlow(next.task.id, `Started queued work with ${created.name} (attempt ${attempt})`)
        } catch (error) {
          // The queue mark stays, so the next periodic check tries again; the reason is in the banner.
          reportError('Office developer queue', error)
          try {
            await officeTasks.update(next.task.id, {
              note: `Could not start the queued developer: ${errorMessage(error)}`
            })
          } catch (noteError) {
            deps.onError('office developer queue note', noteError)
          }
          return
        }
      }
    } finally {
      draining = false
    }
  }

  return {
    maxDevelopers,
    runningDevelopers,
    developerSlotFree,
    startReadyScopedAssignments,
    drainDeveloperQueue
  }

}
