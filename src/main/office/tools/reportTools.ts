// The Office MCP tool a worker reports with (D103, D119, D120): office_report. A developer, a Tester and an adviser
// that owns a task all report here, and each of them is answered in its own way.

import type { OfficeAdvisorRole } from '../../../shared/officeTypes'
import { isAdvisorRole } from '../../../shared/officeTypes'
import type { McpTool } from '../../jarvis/mcpProtocol'
import { clip, schema, text } from '../../jarvis/toolArgs'
import type { OfficeCaller, OfficeTask, OfficeTaskStatus, OfficeToolDeps } from '../officeContract'
import { attemptArg, reportStatusArg, requireCurrentAttempt } from './args'
import type { ReportStatus } from './limits'
import { CONSULT_NOTE_MAX, REPORT_STATUSES } from './limits'
import { requireTask, taskIsOnHold } from './taskHelpers'
import { ensureCallerOwnsTesterTask } from './testerClaim'

/**
 * D119: an adviser that owns a task through a handoff reports back to the PM. "done" records the deliverable and puts the
 * task back with the PM in planning, so one owner is chosen again; "blocked" marks it stuck for the PM.
 */
export async function adviserReport(
  deps: OfficeToolDeps,
  role: OfficeAdvisorRole,
  task: OfficeTask,
  status: ReportStatus,
  message: string
): Promise<string> {
  const title = deps.template(role).title
  const pm = deps.pmSession()
  if (status === 'done') {
    const updated = await deps.tasks.update(task.id, {
      ownerRole: 'pm',
      status: 'planning',
      stuck: null,
      note: message
    })
    if (pm !== undefined) {
      await deps.sendStep(
        task.id,
        pm,
        `${title} finished ${task.id}`,
        `[Office] ${title} finished its part of task ${task.id}: ${message}. Decide the next owner with office_handoff, or close it.`
      )
    }
    deps.log('office_report', `${role} done ${task.id}`, task.id)
    return pm === undefined
      ? `Task ${updated.id} is back with the PM in planning.`
      : `Task ${updated.id} is back with the PM in planning; the PM was told.`
  }
  if (status === 'blocked') {
    const updated = await deps.tasks.update(task.id, {
      status: 'in-progress',
      note: `BLOCKED: ${message}`,
      stuck: { role, message: clip(message, CONSULT_NOTE_MAX), at: Date.now(), count: (task.stuck?.count ?? 0) + 1 }
    })
    if (pm !== undefined) {
      await deps.sendStep(
        task.id,
        pm,
        `${title} is blocked on ${task.id}`,
        `[Office] ${title} is blocked on task ${task.id}: ${message}. Decide how to unblock it, choose another owner with office_handoff, or close it.`
      )
    }
    deps.log('office_report', `${role} blocked ${task.id}`, task.id)
    return pm === undefined
      ? `Task ${updated.id} is now in-progress and marked stuck.`
      : `Task ${updated.id} is now in-progress and marked stuck; the PM was told.`
  }
  // Any other progress: the adviser keeps the task and the PM hears where it stands.
  const updated = await deps.tasks.update(task.id, { status, note: message, stuck: null })
  if (pm !== undefined) {
    await deps.sendStep(
      task.id,
      pm,
      `${title} reported ${status}`,
      `[Office] ${title} reported on ${task.id}: ${status} - ${message}`
    )
  }
  deps.log('office_report', `${role} ${status} ${task.id}`, task.id)
  return pm === undefined
    ? `Task ${updated.id} is now ${updated.status}.`
    : `Task ${updated.id} is now ${updated.status}; the PM was told.`
}

export function reportTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_report',
    description: `Reports progress on the task assigned to you. status is one of ${REPORT_STATUSES.join(', ')}. "done" is recorded as "review" because only the Tech Lead (or a test-only pass) closes a task; "blocked" is recorded as "in-progress" with a "BLOCKED: " note and a stuck mark — it does NOT put the task in Waiting for you or the Question hub. If the real person must decide, call office_raise_question after (or instead of) blocked; never ask them in your session. The message is added to the task notes and sent to the Tech Lead (or PM for Tester-owned work). The developer or ticket-bound Tester for the task may report. Fails while the task or its parent is on hold for the real person's answers. A task paused for its budget still takes the report, and the answer tells you to stop and wait. An adviser that owns a task through a handoff may report too: "done" records the deliverable and gives the task back to the PM in planning, "blocked" marks it stuck, and the PM is told both times.`,
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task id you were assigned.' },
        status: { type: 'string', enum: [...REPORT_STATUSES], description: 'Your progress on the task.' },
        message: { type: 'string', description: 'What you changed, what you tested, and what is still missing or blocking you.' },
        attempt: {
          type: 'integer',
          minimum: 1,
          description: 'The dispatch attempt named in your assignment (optional; a newer assignment makes this report stale).'
        }
      },
      ['task_id', 'status', 'message']
    ),
    run: async (args) => {
      const taskId = text(args, 'task_id').trim()
      const status = reportStatusArg(args)
      const message = text(args, 'message').trim()
      const attempt = attemptArg(args)
      let task = await requireTask(deps, taskId)
      if (caller.role === 'tester') {
        task = await ensureCallerOwnsTesterTask(caller, task, deps)
      }
      requireCurrentAttempt(task, attempt)
      const isDeveloper = task.developerSession === caller.sessionId
      const isTester = task.testerSession === caller.sessionId && caller.role === 'tester'
      // D119: an adviser may own the task after a handoff; it reports back to the PM, never as a developer or Tester.
      const adviserRole = isAdvisorRole(caller.role) ? caller.role : undefined
      const isAdviserOwner =
        !isDeveloper && !isTester && adviserRole !== undefined && task.ownerRole === adviserRole
      if (!isDeveloper && !isTester && !isAdviserOwner) {
        throw new Error(`Task ${task.id} is not assigned to you (session ${caller.sessionId}).`)
      }
      // The assignee must stop, not keep changing the code while the person decides.
      if (await taskIsOnHold(deps, task)) {
        throw new Error(`Task ${task.id} is on hold until the real person answers; wait for the Tech Lead.`)
      }
      if (isAdviserOwner && adviserRole !== undefined) {
        return adviserReport(deps, adviserRole, task, status, message)
      }

      // blocked still keeps the assignee working; done waits for review.
      const nextStatus: OfficeTaskStatus = status === 'done' ? 'review' : status === 'blocked' ? 'in-progress' : status
      const note = status === 'blocked' ? `BLOCKED: ${message}` : message
      const updated = await deps.tasks.update(task.id, {
        status: nextStatus,
        note,
        ...(status === 'blocked'
          ? {
              stuck: {
                role: isTester ? 'tester' : (task.ownerRole ?? 'techlead'),
                message: clip(message, CONSULT_NOTE_MAX),
                at: Date.now(),
                count: (task.stuck?.count ?? 0) + 1
              }
            }
          : { stuck: null })
      })

      deps.log('office_report', `${caller.sessionId} ${status} ${task.id}`, task.id)
      const notifySession = isTester ? deps.pmSession() ?? deps.techLeadSession() : deps.techLeadSession()
      const who =
        deps.listDevelopers().find((candidate) => candidate.sessionId === caller.sessionId)?.name ??
        (isTester ? deps.template('tester').title : caller.sessionId)
      // D120: the app's flow may send a developer's done straight to the Tester; when it did, the Tech Lead is not woken.
      let flowText = ''
      let flowHandled = false
      if (isDeveloper && status === 'done' && deps.flowEvent !== undefined) {
        try {
          const outcome = await deps.flowEvent({ kind: 'developer-done', taskId: task.id, by: who, message })
          if (outcome.handled) {
            flowHandled = true
            flowText = outcome.text
          }
        } catch {
          // A broken flow must not lose the report; fall back to telling the Tech Lead.
        }
      }
      if (!flowHandled && notifySession !== undefined) {
        await deps.sendStep(
          task.id,
          notifySession,
          `${who} reported ${status}`,
          `[Office] ${who} reported on ${task.id}: ${status} - ${message}`
        )
      }
      if (flowHandled) {
        return `Task ${task.id} is now ${updated.status}.${flowText.length > 0 ? ` ${flowText}` : ''}`
      }
      // D105: the report still counts (it is the evidence of what was spent), but a budget pause means no more work.
      const pausedNote =
        task.paused?.reason === 'budget' ? ' The task is paused: the budget was reached; stop and wait.' : ''
      const blockedHubHint =
        status === 'blocked'
          ? ' IMPORTANT: office_report blocked does NOT reach the Question hub. Ask ba/techlead with office_ask first; only if they cannot unblock you (or it is truly person-only), call office_raise_question. Never ask the real person in your session.'
          : ''
      return notifySession === undefined
        ? `Task ${task.id} is now ${updated.status}.${pausedNote}${blockedHubHint}`
        : `Task ${task.id} is now ${updated.status}; the office was told.${pausedNote}${blockedHubHint}`
    }
  }
}
