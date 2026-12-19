// D117: which Tester session may take over a task's testerSession. The ticket-bound Tester owns it; a shared
// Tester may only reclaim it when its name matches the ticket or the bound session is gone.

import type { OfficeCaller, OfficeTask, OfficeToolDeps } from '../officeContract'

/**
 * D117: whether this Tester may take over `task.testerSession` (ticket-name match, unbound, or dead bind).
 * Prevents a random shared Tester from stealing another ticket's work unless the bind is gone.
 */
export function testerMayClaim(caller: OfficeCaller, task: OfficeTask, deps: OfficeToolDeps): boolean {
  if (caller.role !== 'tester') return false
  // Unbound (or already ours): any Tester may claim / continue — Tech Lead request-test path starts unbound.
  if (task.testerSession === undefined || task.testerSession === caller.sessionId) return true
  if (deps.testerSessionExists?.(task.testerSession) === false) return true
  const name = (caller.sessionName ?? '').toLowerCase()
  if (name.length === 0) return false
  const ticket = task.ticketId?.trim().toLowerCase()
  if (ticket !== undefined && ticket.length > 0 && name.includes(ticket)) return true
  return name.includes(task.id.toLowerCase())
}

/**
 * D117: rebinds `testerSession` to the calling Tester when allowed, so hub answers and reports use the live session.
 *
 * @param {OfficeCaller} caller - the MCP caller
 * @param {OfficeTask} task - the task being reported on or resumed
 * @param {OfficeToolDeps} deps - task store and optional session existence check
 * @returns {Promise<OfficeTask>} - the task after any rebind
 * @throws {Error} - when another live Tester still owns the task and this caller may not claim it
 */
export async function ensureCallerOwnsTesterTask(
  caller: OfficeCaller,
  task: OfficeTask,
  deps: OfficeToolDeps
): Promise<OfficeTask> {
  if (caller.role !== 'tester') return task
  if (task.testerSession === caller.sessionId) return task
  if (!testerMayClaim(caller, task, deps)) {
    const bound = task.testerSession ?? 'none'
    throw new Error(
      `Task ${task.id} is bound to another Tester session (${bound}), not yours (${caller.sessionId}). ` +
        `Use the ticket Tester session (name includes ${task.ticketId?.trim() || task.id}), or call office_resume_task from that session to reclaim it.`
    )
  }
  const previous = task.testerSession
  // Rebind only — do not flip ownerRole/intent (a Tech Lead request-test must stay non–test-only).
  // First bind is silent (no task note); a rebound from another session is logged on the task.
  const updated = await deps.tasks.update(task.id, {
    testerSession: caller.sessionId,
    ...(previous !== undefined
      ? { note: `Tester session rebound from ${previous} to ${caller.sessionId}` }
      : {})
  })
  deps.log(
    'office_tester_claim',
    `${caller.sessionId} claimed ${task.id}${previous !== undefined ? ` from ${previous}` : ''}`,
    task.id
  )
  return updated
}
