// The Office MCP tools for asking (D102, D119, D120, D123): office_ask, the PM's office_handoff and its office_nudge.
// An ask waits for its adviser and never routes around the person; a handoff moves exactly one owner.

import { errorMessage } from '../../../shared/guards'
import type { OfficeAdvisorRole, OfficeRole } from '../../../shared/officeTypes'
import { OFFICE_TASK_SIZES } from '../../../shared/officeTypes'
import type { McpTool } from '../../jarvis/mcpProtocol'
import { clip, optionalText, schema, text } from '../../jarvis/toolArgs'
import type { OfficeCaller, OfficeTask, OfficeToolDeps } from '../officeContract'
import { advisorList, advisorRoleArg, advisorTitledList, allowedText, sizeArg } from './args'
import { currentAskWaitMs } from './askWait'
import {
  CONSULT_NOTE_MAX,
  LIST_TITLE_MAX,
  LOG_TEXT_MAX,
  NUDGE_MESSAGE_MAX,
  TEST_INTENT_BLOCKED_ADVISERS
} from './limits'
import { requireTask, requireTaskStartable, taskIsOnHold } from './taskHelpers'

/**
 * PM ownership transfer: wakes the target, records ownerRole, and sends a real brief (not Q&A).
 * Tester handoffs go to the ticket-bound Tester session (with a repo worktree when the task has a repo).
 */
export function handoffTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  const advisors = deps.advisorRoles()
  const titled = advisorTitledList(advisors, deps)
  return {
    name: 'office_handoff',
    description: `Hands a task to exactly one owner (${titled}). Use this instead of office_ask when you are transferring ownership: it records the owner, clears stuck state, and types a brief into that role's session. Prefer techlead for implementation and tester for testing-only work. One task starts with one owner. Optional "size" (S, M or L) records how big you judged the task and is named in the handoff text.`,
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task to hand off.' },
        role: { type: 'string', enum: [...advisors], description: 'The first owner role.' },
        expected: { type: 'string', description: 'The outcome this owner must produce.' },
        constraints: { type: 'string', description: 'Limits, ticket context, and what not to do (optional).' },
        size: {
          type: 'string',
          enum: [...OFFICE_TASK_SIZES],
          description: 'How big the task is: S, M or L (optional).'
        }
      },
      ['task_id', 'role', 'expected']
    ),
    run: async (args) => {
      if (caller.role !== 'pm') {
        throw new Error('Only the Project Manager may use office_handoff.')
      }
      const taskId = text(args, 'task_id').trim()
      const expected = text(args, 'expected').trim()
      const constraints = optionalText(args, 'constraints')?.trim() ?? ''
      const size = sizeArg(args)
      const ownerRole = advisorRoleArg(args, deps)
      if (ownerRole === 'pm') {
        throw new Error('You cannot hand a task to yourself; choose techlead, tester, ba, sa, dba or another adviser.')
      }
      const task = await requireTask(deps, taskId)
      if (task.status === 'done' || task.status === 'cancelled' || task.status === 'backlog') {
        throw new Error(`Task ${task.id} is ${task.status}; there is nothing to hand off.`)
      }
      await requireTaskStartable(deps, task)
      // D119: handing work to a new owner while the person's answers are open would route around their decision.
      if (await taskIsOnHold(deps, task)) {
        throw new Error(`Task ${task.id} is on hold until the real person answers; hand it off after the answers.`)
      }
      if (!deps.advisorRoles().includes(ownerRole)) {
        throw new Error(`${ownerRole} is not an adviser now; hand off to ${advisorList(deps.advisorRoles())}.`)
      }

      const toTester = ownerRole === 'tester'
      const target = toTester ? await deps.ensureTester(task) : await deps.ensureAdvisor(ownerRole)
      const refreshed = (await deps.tasks.get(task.id)) ?? task
      const nextIntent = toTester || refreshed.intent === 'test' ? 'test' : refreshed.intent
      const briefTask: OfficeTask = {
        ...refreshed,
        ownerRole,
        testerSession: toTester ? target.sessionId : refreshed.testerSession,
        ...(nextIntent !== undefined ? { intent: nextIntent } : {})
      }
      const brief = deps.handoffBrief(briefTask, ownerRole, expected, constraints)
      const label = `Handoff to ${deps.template(ownerRole).title}`

      const updated = await deps.tasks.update(task.id, {
        ownerRole,
        stuck: null,
        status: 'in-progress',
        ...(toTester ? { intent: 'test', testerSession: target.sessionId } : {}),
        ...(size !== undefined ? { size } : {}),
        note: `Handed to ${deps.template(ownerRole).title}${toTester ? ' for testing' : ''}: ${clip(expected, CONSULT_NOTE_MAX)}`
      })
      await deps.sendStep(updated.id, target.sessionId, label, brief)
      deps.log('office_handoff', `${caller.role} → ${ownerRole} for ${updated.id}`, updated.id)
      const sizeNote = size !== undefined ? ` Size: ${size}.` : ''
      return `Handed task ${updated.id} to ${deps.template(ownerRole).title} (session ${target.sessionId}).${sizeNote}`
    }
  }
}

/**
 * D123: the PM's nudge: one status check to the task's current owner (the developer reports, an adviser continues or
 * names its blocker). Refuses a finished task; a task with nobody to nudge gets the wiring's own clear error.
 */
export function nudgeTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_nudge',
    description:
      'Sends the current owner of one task a status check (a nudge): a developer reports where it is, an adviser continues or names what blocks it. PM only. Use it on a task that has no progress or is stuck. "message" adds one line about what the owner should look at (optional).',
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task to nudge.' },
        message: { type: 'string', description: 'One line for the owner about what to look at (optional).' }
      },
      ['task_id']
    ),
    run: async (args) => {
      if (caller.role !== 'pm') throw new Error('Only the Project Manager may use office_nudge.')
      const taskId = text(args, 'task_id').trim()
      const rawMessage = optionalText(args, 'message')?.trim() ?? ''
      if (rawMessage.length > NUDGE_MESSAGE_MAX) {
        throw new Error(`"message" must be at most ${NUDGE_MESSAGE_MAX} characters.`)
      }
      const task = await requireTask(deps, taskId)
      if (task.status === 'done' || task.status === 'cancelled') {
        throw new Error(`Task ${task.id} is ${task.status}; there is nothing to nudge.`)
      }
      await deps.nudgeTask(task.id, rawMessage.length > 0 ? rawMessage : undefined)
      deps.log('office_nudge', `${caller.role} nudged the owner of ${task.id}`, task.id)
      const owner = task.ownerRole ?? 'pm'
      return `Nudged the owner (${owner}) of task ${task.id}: ${clip(task.title, LIST_TITLE_MAX)}`
    }
  }
}

/**
 * D119: the adviser never answered (timed out, still busy, or cut by the usage limit). A retry or a reroute cannot
 * change that, so the asker is told and continues without it.
 */
export function adviserWasBusy(message: string): boolean {
  const detail = message.toLowerCase()
  return detail.includes('did not finish') || detail.includes('busy') || detail.includes('usage limit')
}

/** D119: one retry on the same adviser for a transient failure; a busy adviser is not retried. */
export async function askWithRetry(
  deps: OfficeToolDeps,
  role: OfficeAdvisorRole,
  from: OfficeRole,
  question: string,
  opts: { readonly taskId?: string } | undefined
): Promise<string> {
  try {
    return await deps.askRole(role, from, question, opts)
  } catch (firstError) {
    if (adviserWasBusy(errorMessage(firstError))) throw firstError
    return deps.askRole(role, from, question, opts)
  }
}

/** The answer arrived in time, or the wait ran out; the late answer keeps running in the background. */
export function settleWithin<T>(
  promise: Promise<T>,
  ms: number
): Promise<{ readonly timedOut: false; readonly value: T } | { readonly timedOut: true }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve({ timedOut: true }), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve({ timedOut: false, value })
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

/** D120: the task keeps the failure for the person, exactly like an in-time failure. */
export async function recordAskStuck(
  deps: OfficeToolDeps,
  task: OfficeTask | undefined,
  role: OfficeAdvisorRole,
  error: unknown
): Promise<void> {
  if (task === undefined) return
  const nextCount = (task.stuck?.count ?? 0) + 1
  const detail = clip(errorMessage(error), CONSULT_NOTE_MAX)
  const escalation =
    nextCount >= 2
      ? ` Auto-escalation armed after ${String(nextCount)} failures: use task action "reroute" to send it back to PM.`
      : ''
  await deps.tasks.update(task.id, {
    stuck: { role, message: detail, at: Date.now(), count: nextCount },
    note: `Adviser ${deps.template(role).title} did not respond: ${detail}.${escalation}`.trim()
  })
}

/** The person's task view only needs the fact and a hint of the question; the store adds the role once. */
export async function recordConsulted(
  deps: OfficeToolDeps,
  task: OfficeTask | undefined,
  role: OfficeAdvisorRole,
  question: string
): Promise<void> {
  if (task === undefined) return
  await deps.tasks.update(task.id, {
    consulted: role,
    stuck: null,
    note: `Consulted ${deps.template(role).title}: ${clip(question, CONSULT_NOTE_MAX)}`
  })
}

export function askTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  const advisors = deps.advisorRoles()
  const titled = advisorTitledList(advisors, deps)
  return {
    name: 'office_ask',
    description: `Asks one of the office advisers (${titled}) a question. It waits up to 60 seconds for the answer and returns it when it comes. If the adviser is still working after that, carry on: the answer is typed into your session later as "[Office] Answer from <title> ...". Use it when you need a decision or information from another role before you can continue. Your role's template lists which roles you may ask; asking yourself or a role outside that list fails. The answer is prefixed with the adviser's title. Consult only the advisers a task needs, not all of them; pass task_id so the task records who was consulted and the person can see why. The asked role can read the task with office_get_task.`,
    inputSchema: schema(
      {
        role: { type: 'string', enum: [...advisors], description: 'The adviser role to ask.' },
        question: { type: 'string', description: 'The question, with the context the adviser needs to answer it.' },
        task_id: {
          type: 'string',
          description:
            'The task this question is for (optional for most roles; required when role is tester). The task records who was consulted; for tester it also selects the ticket-bound Tester · <ticket> session.'
        }
      },
      ['role', 'question']
    ),
    run: async (args) => {
      const role = advisorRoleArg(args, deps)
      const question = text(args, 'question').trim()
      const taskId = optionalText(args, 'task_id')?.trim()
      const allowed = deps.template(caller.role).mayAsk
      if (role === caller.role) {
        throw new Error(`You cannot ask yourself (${caller.role}); ask ${allowedText(allowed)} instead.`)
      }
      if (!allowed.includes(role)) {
        throw new Error(`${caller.role} may not ask ${role}; ask ${allowedText(allowed)} instead.`)
      }

      // Read the task before asking: a successful answer should not be lost to a lookup done afterwards.
      const task = taskId === undefined ? undefined : await deps.tasks.get(taskId)
      if (
        task?.intent === 'test' &&
        TEST_INTENT_BLOCKED_ADVISERS.includes(role) &&
        caller.role !== 'tester' &&
        caller.role !== 'techlead'
      ) {
        throw new Error(
          `Task ${task.id} is test-only: ask tester or techlead first, and ask ${role} only for a concrete blocker.`
        )
      }
      if (role === 'tester' && (taskId === undefined || taskId.length === 0)) {
        throw new Error('Asking the Tester requires task_id so the ticket-bound Tester session is used.')
      }
      const askOpts = taskId !== undefined ? { taskId } : undefined
      // D119: the adviser can read the task itself with office_get_task, so the ask carries the id it names.
      const askedQuestion = taskId !== undefined ? `Task ${taskId}: ${question}` : question
      deps.log('office_ask', `${caller.role} asks ${role}: ${clip(question, LOG_TEXT_MAX)}`, taskId)
      const title = deps.template(role).title
      const attempt = askWithRetry(deps, role, caller.role, askedQuestion, askOpts)

      let answer: string
      try {
        const settled = await settleWithin(attempt, currentAskWaitMs())
        if (settled.timedOut) {
          // D120: the asker carries on; the answer is typed into its session when it comes.
          const taskSuffix = task === undefined ? '' : ` (task ${task.id})`
          void attempt.then(
            async (lateAnswer) => {
              try {
                await deps.sendPrompt(
                  caller.sessionId,
                  `[Office] Answer from ${title}${taskSuffix}: ${lateAnswer.trim()}`
                )
              } catch {
                // The session may be gone; the task note still records the answer.
              }
              await recordConsulted(deps, task, role, question).catch(() => undefined)
            },
            async (lateError) => {
              const detail = clip(errorMessage(lateError), CONSULT_NOTE_MAX)
              try {
                await deps.sendPrompt(
                  caller.sessionId,
                  `[Office] ${title} could not answer: ${detail}. Continue without it or ask another role.`
                )
              } catch {
                // The session may be gone; the stuck mark still records the failure.
              }
              await recordAskStuck(deps, task, role, lateError).catch(() => undefined)
            }
          )
          return `${title} is still working on it; carry on. Its answer will be typed into your session as "[Office] Answer from ${title} ...".`
        }
        answer = settled.value
      } catch (error) {
        // D119: an adviser that never answered is told, not rerouted; the asker asks another role itself.
        if (adviserWasBusy(errorMessage(error))) {
          deps.log('office_ask', `${role} busy for ${caller.role}`, taskId)
          return `${title} is busy and did not answer within the wait. Continue without it, ask another role, or try again later.`
        }
        await recordAskStuck(deps, task, role, error)
        throw new Error(`${errorMessage(error)} Ask another role with office_ask, or tell the PM.`)
      }
      await recordConsulted(deps, task, role, question)
      return `${title} answers: ${answer.trim()}`
    }
  }
}
