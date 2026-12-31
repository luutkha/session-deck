// The Office MCP tools that hand work to a developer (D104, D105, D106, D119, D120): office_assign and
// office_assign_developer. Both run the same checks, so a refused task leaves no session behind.

import { errorMessage } from '../../../shared/guards'
import { OFFICE_ACCEPTANCE_MAX, OFFICE_CRITERION_MAX, OFFICE_DEVELOPER_AGENTS } from '../../../shared/officeTypes'
import type { McpTool } from '../../jarvis/mcpProtocol'
import { optionalText, schema, text } from '../../jarvis/toolArgs'
import type { OfficeCaller, OfficeTask, OfficeToolDeps } from '../officeContract'
import { acceptanceArg } from './args'
import { createDeveloperFromTarget, developerCreatedLine, resolveDeveloperTarget } from './developerTools'
import {
  assignmentPrompt,
  blockedBy,
  needsPlanApproval,
  requireTask,
  requireTaskStartable,
  taskIsOnHold
} from './taskHelpers'

/** The checks every assignment makes, so office_assign and office_assign_developer refuse exactly the same work. */
export async function requireAssignable(deps: OfficeToolDeps, task: OfficeTask): Promise<void> {
  // D105: the backlog and a pause both wait for the person, and a sub-task waits behind its parent.
  await requireTaskStartable(deps, task)
  // The hub may have been given either the task id or its title when the question was raised, so check both.
  if (await taskIsOnHold(deps, task)) {
    throw new Error(`Task ${task.id} is pending the real person's answer; resume it with office_resume_task before assigning it.`)
  }
  const blocked = blockedBy(task, await deps.tasks.list())
  if (blocked.length > 0) {
    throw new Error(`Task ${task.id} is blocked by ${blocked.join(', ')}: finish those first.`)
  }
  if (deps.approvePlan() && (await needsPlanApproval(deps, task))) {
    throw new Error(`Task ${task.id} waits for the person's approval of the plan: send it with office_submit_plan and wait.`)
  }
}

/** Marks the task assigned and sends the brief; shared by office_assign and office_assign_developer. */
export async function assignTaskToDeveloper(
  caller: OfficeCaller,
  deps: OfficeToolDeps,
  task: OfficeTask,
  developer: { readonly sessionId: string; readonly name: string },
  instructions: string | undefined,
  tool: 'office_assign' | 'office_assign_developer',
  acceptance?: readonly string[]
): Promise<OfficeTask> {
  // D120: each dispatch gets a number, so a report from an older dispatch can be told apart.
  const attempt = (task.attempt ?? 0) + 1
  const updated = await deps.tasks.update(task.id, {
    status: 'assigned',
    developerSession: developer.sessionId,
    attempt,
    queuedDeveloper: null,
    ...(acceptance !== undefined ? { acceptance } : {})
  })
  await deps.sendStep(
    task.id,
    developer.sessionId,
    `Assignment to ${developer.name}`,
    assignmentPrompt(updated, instructions, attempt)
  )
  deps.log(tool, `${caller.role} assigned ${task.id} to ${developer.name} (attempt ${attempt})`, task.id)
  return updated
}

export function assignTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_assign',
    description:
      'Assigns a task to a developer by name or session id and sends it the full brief: task id, title, description and your instructions, plus how to report back. The task must not be on hold for an answer from the real person, and neither may its parent; answer that with the Question hub first. A backlog task is the person\'s to start ("Task X is in the backlog; the person starts it.") and a paused task is theirs to continue (app restart, quota, budget), and so is a sub-task whose parent is paused: both are refused here. It must not be blocked by unfinished tasks, and with plan approval on the person must have approved its plan (and its parent\'s) first. Fails when the name matches no single developer.',
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task id to assign.' },
        developer: { type: 'string', description: 'Developer name or session id; must match exactly one developer.' },
        instructions: { type: 'string', description: 'What this developer should do first, in your words (optional).' }
      },
      ['task_id', 'developer']
    ),
    run: async (args) => {
      const taskId = text(args, 'task_id').trim()
      const nameOrId = text(args, 'developer').trim()
      const instructions = optionalText(args, 'instructions')?.trim()
      const developer = deps.findDeveloper(nameOrId)
      if (developer === undefined) throw new Error(`No single developer matches '${nameOrId}'.`)

      const task = await requireTask(deps, taskId)
      await requireAssignable(deps, task)
      await assignTaskToDeveloper(caller, deps, task, developer, instructions, 'office_assign')
      return `Assigned task ${task.id} to ${developer.name} (session ${developer.sessionId}).`
    }
  }
}

export function assignDeveloperTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_assign_developer',
    description:
      'Creates a developer and assigns a task to it in ONE call. Give the task and a name; repo_id, instructions and agent are optional. It runs every check of office_create_developer (plan approval, backlog, pause, one developer per repo when the task spans several) and of office_assign (task and parent not on hold, not blocked by unfinished tasks, approved plan), so a refused task leaves no developer behind. If the developer was created but the assignment could not be sent, the answer says so with the developer\'s name; use office_assign to finish it. office_create_developer and office_assign still work separately.',
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task to assign.' },
        name: { type: 'string', description: 'Name for the developer, e.g. "Alice".' },
        repo_id: {
          type: 'string',
          description: 'Repo to branch a new worktree from (optional; defaults to the task\'s repo, else the only repo; required when the task spans several).'
        },
        instructions: { type: 'string', description: 'What this developer should do first, in your words (optional).' },
        agent: {
          type: 'string',
          enum: [...OFFICE_DEVELOPER_AGENTS],
          description: 'The agent the developer runs on (optional; defaults to the Developer settings).'
        },
        acceptance: {
          type: 'array',
          maxItems: OFFICE_ACCEPTANCE_MAX,
          description: `The acceptance criteria the Tester checks (optional; up to ${OFFICE_ACCEPTANCE_MAX}, ${OFFICE_CRITERION_MAX} characters each). Replaces the task's criteria when given.`,
          items: { type: 'string' }
        }
      },
      ['task_id', 'name']
    ),
    run: async (args) => {
      const taskId = text(args, 'task_id').trim()
      const instructions = optionalText(args, 'instructions')?.trim()
      const acceptance = acceptanceArg(args)
      const task = await requireTask(deps, taskId)
      // Validate the assignment before a developer exists: a refusal must not leave an idle session behind.
      await requireAssignable(deps, task)
      // D120: resolve everything the created session would use, so the queue records the same target.
      const target = await resolveDeveloperTarget(deps, args)
      if (deps.developerSlotFree?.() === false) {
        const queued = await deps.tasks.update(task.id, {
          status: 'assigned',
          queuedDeveloper: {
            name: target.name,
            ...(target.repoId !== undefined ? { repoId: target.repoId } : {}),
            ...(target.agent !== undefined ? { agent: target.agent } : {}),
            at: Date.now()
          },
          note: 'Queued: waiting for a free developer slot'
        })
        deps.log('office_assign_developer', `${caller.role} queued ${queued.id} for ${target.name}`, queued.id)
        return `Task ${queued.id} is queued for ${target.name}: all developer slots are busy. The app starts it when a developer frees up.`
      }
      const created = await createDeveloperFromTarget(caller, deps, target, 'office_assign_developer')
      try {
        const updated = await assignTaskToDeveloper(
          caller,
          deps,
          task,
          created.developer,
          instructions,
          'office_assign_developer',
          acceptance
        )
        return `${developerCreatedLine(created)} Assigned task ${updated.id} to ${created.developer.name}.`
      } catch (error) {
        return `Developer ${created.developer.name} (session ${created.developer.sessionId}) was created, but assigning task ${task.id} failed: ${errorMessage(error)}. Use office_assign with "${created.developer.name}" to finish it.`
      }
    }
  }
}
