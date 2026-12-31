// The Office MCP tools for the developer sessions (D104, D105, D106, D119, D120): creating one, listing the repos
// and listing the developers. A developer gets its own worktree of one repo, and the person starts the backlog.

import type { OfficeDeveloperAgent } from '../../../shared/officeTypes'
import type { McpTool } from '../../jarvis/mcpProtocol'
import { clip, optionalText, schema, text } from '../../jarvis/toolArgs'
import type { OfficeCaller, OfficeTask, OfficeToolDeps } from '../officeContract'
import { developerAgentArg, repoIdsText } from './args'
import { LIST_TEXT_MAX } from './limits'
import { needsPlanApproval, requireTask, requireTaskStartable, taskRepos } from './taskHelpers'

export interface DeveloperCreation {
  readonly developer: { readonly sessionId: string; readonly name: string }
  /** The repo name (or id) the developer branches from, when it has one. */
  readonly repoLabel?: string
  /** True when the service gave it a new worktree of a repo (no existing worktree was named). */
  readonly newWorktree: boolean
}

/** D120: everything resolved before a developer exists, so a full-slot queue can keep the same name/repo/agent. */
export interface DeveloperTarget {
  /** The name the Tech Lead asked for (the queued developer keeps this). */
  readonly name: string
  /** The session name with the ticket and task suffix. */
  readonly developerName: string
  readonly task?: OfficeTask
  readonly worktreeId?: string
  readonly cwd?: string
  readonly repoId?: string
  readonly agent?: OfficeDeveloperAgent
}

/**
 * D119: the shared checks of office_create_developer and office_assign_developer (plan approval, backlog, pause, the
 * one-repo-per-developer rule), and the name suffix. Resolving it apart lets a full-slot queue record the same target.
 */
export async function resolveDeveloperTarget(
  deps: OfficeToolDeps,
  args: Readonly<Record<string, unknown>>
): Promise<DeveloperTarget> {
  const name = text(args, 'name').trim()
  const worktreeId = optionalText(args, 'worktree_id')?.trim()
  const cwd = optionalText(args, 'cwd')?.trim()
  const taskId = optionalText(args, 'task_id')?.trim()
  const agent = developerAgentArg(args)
  const approvePlan = deps.approvePlan()
  const repos = deps.repos()
  if (approvePlan && taskId === undefined) {
    throw new Error('"task_id" is required while the person approves plans: send the plan with office_submit_plan and wait.')
  }

  let repoId = optionalText(args, 'repo_id')?.trim()
  let task: OfficeTask | undefined
  if (repoId !== undefined && !repos.some((repo) => repo.id === repoId)) {
    throw new Error(`No repo with id ${repoId}; choose one of ${repoIdsText(repos)}.`)
  }
  if (taskId !== undefined) {
    task = await requireTask(deps, taskId)
    // D105: creating the developer is starting the work, so the person's backlog and pause hold here too.
    await requireTaskStartable(deps, task)
    if (approvePlan && (await needsPlanApproval(deps, task))) {
      throw new Error(`Task ${task.id} waits for the person's approval of the plan: send it with office_submit_plan and wait.`)
    }
    // D106: a task across several repos gets one developer per repo, so it must say which one this one works in.
    if (repoId !== undefined && task.repoIds !== undefined && !task.repoIds.includes(repoId)) {
      throw new Error(`Repo ${repoId} is not one of task ${task.id}'s repositories (${task.repoIds.join(', ')}).`)
    }
    if (repoId === undefined) {
      const wanted = taskRepos(task)
      if (wanted.length > 1) {
        throw new Error(
          `Task ${task.id} spans several repositories (${wanted.join(', ')}): pass repo_id to say which one this developer works in.`
        )
      }
      repoId = wanted[0]
    }
  }
  // One repo is not a choice: a developer must still be able to start without the Tech Lead naming it.
  if (repoId === undefined && repos.length === 1) repoId = repos[0].id

  const developerName =
    task === undefined
      ? name
      : task.ticketId?.trim().length
        ? `${name} · ${task.ticketId.trim()} · ${task.id}`
        : `${name} · ${task.id}`
  return {
    name,
    developerName,
    ...(task !== undefined ? { task } : {}),
    ...(worktreeId !== undefined ? { worktreeId } : {}),
    ...(cwd !== undefined ? { cwd } : {}),
    ...(repoId !== undefined ? { repoId } : {}),
    ...(agent !== undefined ? { agent } : {})
  }
}

/** Creates the session for a resolved target; both developer tools share this last step. */
export async function createDeveloperFromTarget(
  caller: OfficeCaller,
  deps: OfficeToolDeps,
  target: DeveloperTarget,
  tool: 'office_create_developer' | 'office_assign_developer'
): Promise<DeveloperCreation> {
  const repos = deps.repos()
  const developer = await deps.createDeveloper({
    name: target.developerName,
    ...(target.worktreeId !== undefined ? { worktreeId: target.worktreeId } : {}),
    ...(target.repoId !== undefined ? { repoId: target.repoId } : {}),
    ...(target.cwd !== undefined ? { cwd: target.cwd } : {}),
    ...(target.agent !== undefined ? { agent: target.agent } : {}),
    ...(target.task !== undefined ? { taskId: target.task.id } : {})
  })
  deps.log(tool, `${caller.role} created ${developer.name} (${developer.sessionId})`, target.task?.id)
  const repo = target.repoId === undefined ? undefined : repos.find((candidate) => candidate.id === target.repoId)
  return {
    developer,
    ...(target.repoId !== undefined ? { repoLabel: repo?.name ?? target.repoId } : {}),
    newWorktree: target.repoId !== undefined && target.worktreeId === undefined
  }
}

/**
 * D119: the shared body of office_create_developer and office_assign_developer. Both run the same checks (plan approval,
 * backlog, pause, the one-repo-per-developer rule), the same name suffix and the same worktree notice.
 */
export async function createDeveloperForCaller(
  caller: OfficeCaller,
  deps: OfficeToolDeps,
  args: Readonly<Record<string, unknown>>,
  tool: 'office_create_developer' | 'office_assign_developer'
): Promise<DeveloperCreation> {
  return createDeveloperFromTarget(caller, deps, await resolveDeveloperTarget(deps, args), tool)
}

/** The creation result line, with the new-worktree notice when the developer got one. */
export function developerCreatedLine(created: DeveloperCreation): string {
  const worktree =
    created.newWorktree && created.repoLabel !== undefined
      ? ` It has a new worktree of ${created.repoLabel} and its own branch.`
      : ''
  return `Developer ${created.developer.name} created (session ${created.developer.sessionId}).${worktree}`
}

export function createDeveloperTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_create_developer',
    description:
      'Creates a developer session (a Claude Code or OpenCode session that implements tasks). Give a repo id (or a task id whose repo is known) and it gets its own NEW worktree of that repo on its own branch; give a worktree id to run it in an existing worktree instead (that wins), or a cwd for its folder. When the task spans several repos (repo_ids), repo_id is required and must be one of them: one developer works in one repo. With plan approval on, name the task with task_id and it must have the person\'s approved plan first (office_submit_plan). A task_id that is in the backlog, paused (app restart, quota, budget) or a sub-task of a paused task is refused: the person starts and continues those. Returns the session id; use office_assign to give it a task, or office_assign_developer to create and assign in one call.',
    inputSchema: schema(
      {
        name: { type: 'string', description: 'Name for the developer, e.g. "Alice".' },
        repo_id: {
          type: 'string',
          description: 'Repo to branch a new worktree from (optional; defaults to the task\'s repo, else the only repo; required when the task spans several).'
        },
        task_id: {
          type: 'string',
          description: 'The task it will work on, when its repo should be used; required while plan approval is on (optional otherwise).'
        },
        worktree_id: { type: 'string', description: 'Existing worktree the developer works in (optional; wins over repo_id).' },
        cwd: { type: 'string', description: 'Folder the developer starts in (optional).' }
      },
      ['name']
    ),
    run: async (args) => {
      // D120: a new session must wait for a free slot; queued work is started by the app.
      if (deps.developerSlotFree?.() === false) {
        throw new Error(
          'All developer slots are busy. Use office_assign_developer to queue the work; the app starts it when a developer frees up.'
        )
      }
      return developerCreatedLine(await createDeveloperForCaller(caller, deps, args, 'office_create_developer'))
    }
  }
}

export function listReposTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_list_repos',
    description:
      'Lists the office repos in one line each: id, name and path. Use the id as repo_id in office_create_task and office_create_developer; a developer with a repo gets its own new worktree of it.',
    inputSchema: schema({}),
    run: async () => {
      const repos = deps.repos()
      deps.log('office_list_repos', `${caller.role} listed ${repos.length} repos`)
      if (repos.length === 0) return 'No repos.'
      return repos.map((repo) => `- ${repo.id}: ${repo.name}, ${repo.path}`).join('\n')
    }
  }
}

export function listDevelopersTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_list_developers',
    description:
      'Lists the developer sessions with their name, runtime state and current task id (or "no task"). Use it to see who is idle before you assign work.',
    inputSchema: schema({}),
    run: async () => {
      const developers = deps.listDevelopers()
      deps.log('office_list_developers', `${caller.role} listed ${developers.length} developers`)
      if (developers.length === 0) return 'No developers.'
      return developers
        .map((developer) => {
          const state = developer.state.trim().length > 0 ? developer.state.trim() : 'unknown'
          return `- ${clip(developer.name, LIST_TEXT_MAX)}: ${state}, ${developer.taskId === undefined ? 'no task' : `task ${developer.taskId}`}`
        })
        .join('\n')
    }
  }
}
