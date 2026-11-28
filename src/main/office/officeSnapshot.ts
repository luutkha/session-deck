// Office mode (D101): the snapshot the Office screen renders (advisers, developers, tasks, questions, settings). Pure:
// the wiring passes the live store, runtime lookups and template titles in, so the shapes can be tested without Electron.
import type {
  OfficeAdvisorRole,
  OfficeDeveloperConfig,
  OfficeErrorEntry,
  OfficeKnowledgeEntry,
  OfficeQuestion,
  OfficeRemoteView,
  OfficeRepoView,
  OfficeSessionView,
  OfficeSettingsFile,
  OfficeSnapshot,
  OfficeTaskView
} from '../../shared/officeTypes'
import type { RuntimeState, Session, TimelineTurn } from '../../shared/types'
import type { OfficeTask, OfficeTaskStatus } from './officeContract'
import { blockedBy } from './officeTasksRules'
import { openQuestionsForTask } from './officeWiringLogic'

/** A task this status no longer needs a developer (nothing to show next to its session). */
const INACTIVE_TASK_STATUSES: readonly OfficeTaskStatus[] = ['done', 'cancelled']

export interface OfficeSnapshotInput {
  readonly sessions: readonly Session[]
  readonly runtimeOf: (id: string) => RuntimeState | undefined
  readonly tasks: readonly OfficeTask[]
  readonly questions: readonly OfficeQuestion[]
  readonly settings: OfficeSettingsFile
  readonly resolvedHubRoot: string
  readonly resolvedQuestionHubPath: string
  readonly templateTitle: (role: OfficeAdvisorRole) => string
  /**
   * D102: the advisers the workflow has now, in view order. Only these are listed, so a session of a role the user
   * switched off disappears from the screen instead of looking active.
   */
  readonly advisorRoles: readonly OfficeAdvisorRole[]
  /** D102: the per-developer overrides, by session id (absent = the Developer settings). */
  readonly developerConfigs: ReadonlyMap<string, OfficeDeveloperConfig>
  /** D102 */
  readonly repos?: readonly OfficeRepoView[]
  readonly availableRepos?: readonly OfficeRepoView[]
  /** D103: knowledge builds, any order (the snapshot sorts newest first). */
  readonly knowledge?: readonly OfficeKnowledgeEntry[]
  /** D104: the Office failures the person has not dismissed yet, newest first. */
  readonly errors: readonly OfficeErrorEntry[]
  /** D104: the phone answers page as it is now. */
  readonly remote: OfficeRemoteView
  /** D104: how many lessons the project memory holds. */
  readonly lessonsCount: number
  /** D104: the timeline turns of a session (cost per task); [] when the session has none. */
  readonly turnsOf: (sessionId: string) => readonly TimelineTurn[]
  /** D104: "now" ends the lifetime of a task that is still active. */
  readonly now: number
}

/**
 * One state word for a session: closed wins (the card is in the Closed section), then asleep, then what the runtime
 * says while a process runs. 'idle' covers "running but the last turn finished" and a runtime with no hook yet.
 */
export function officeStateText(session: Session, runtime: RuntimeState | undefined): string {
  if (session.closedAt !== undefined) return 'closed'
  if (runtime?.sleeping === true) return 'sleeping'
  if (runtime?.run === 'running') {
    if (runtime.activity === 'working') return 'working'
    if (runtime.activity === 'needs-input') return 'needs input'
    return 'idle'
  }
  return 'stopped'
}

/** The first task still needing its developer, so the session card can show what it works on. */
export function activeTaskIdFor(tasks: readonly OfficeTask[], sessionId: string): string | undefined {
  return tasks.find((task) => task.developerSession === sessionId && !INACTIVE_TASK_STATUSES.includes(task.status))?.id
}

/** The adviser's one main session: an open one wins over a closed one when both exist (a stale duplicate). */
function advisorSession(sessions: readonly Session[], role: OfficeAdvisorRole): Session | undefined {
  const matches = sessions.filter((session) => session.officeRole === role)
  return matches.find((session) => session.closedAt === undefined) ?? matches[0]
}

function sessionView(session: Session, runtime: RuntimeState | undefined, taskId: string | undefined): OfficeSessionView {
  return {
    sessionId: session.id,
    name: session.name,
    state: officeStateText(session, runtime),
    ...(taskId !== undefined ? { taskId } : {})
  }
}

/** What one task's view needs that is not on the task itself. */
interface TaskViewContext {
  readonly tasks: readonly OfficeTask[]
  readonly questions: readonly OfficeQuestion[]
  readonly sessions: readonly Session[]
  readonly turnsOf: (sessionId: string) => readonly TimelineTurn[]
  readonly now: number
}

/**
 * D104: on hold with nothing left to answer means the person can only release it: no open question for the task
 * itself nor for any of its sub-tasks.
 */
function holdWithoutQuestions(task: OfficeTask, ctx: TaskViewContext): boolean {
  if (task.status !== 'pending-question') return false
  if (openQuestionsForTask(ctx.questions, task).length > 0) return false
  const children = ctx.tasks.filter((candidate) => candidate.parentId === task.id)
  return children.every((child) => openQuestionsForTask(ctx.questions, child).length === 0)
}

/**
 * D104: what the developer sessions spent on the task, from the timeline turns that started inside its lifetime. A
 * user task counts its sub-tasks' developers too (they do its work); advisers are shared and never counted.
 * Undefined = no developer session or no known cost, so the card shows nothing rather than $0.00.
 */
function taskCost(task: OfficeTask, ctx: TaskViewContext): number | undefined {
  const sessionIds = new Set<string>()
  if (task.developerSession !== undefined) sessionIds.add(task.developerSession)
  if (task.origin === 'user') {
    for (const child of ctx.tasks) {
      if (child.parentId === task.id && child.developerSession !== undefined) sessionIds.add(child.developerSession)
    }
  }
  if (sessionIds.size === 0) return undefined

  // A finished task's lifetime stops at its last change; an active one is still spending.
  const end = INACTIVE_TASK_STATUSES.includes(task.status) ? task.updatedAt : ctx.now
  let total = 0
  let known = false
  for (const sessionId of sessionIds) {
    for (const turn of ctx.turnsOf(sessionId)) {
      if (turn.costUsd === null || !Number.isFinite(turn.costUsd)) continue
      if (turn.startedAt < task.createdAt || turn.startedAt > end) continue
      total += turn.costUsd
      known = true
    }
  }
  return known ? total : undefined
}

function taskView(task: OfficeTask, ctx: TaskViewContext): OfficeTaskView {
  const blocked = blockedBy(task, ctx.tasks)
  const worktreeId =
    task.developerSession === undefined
      ? undefined
      : ctx.sessions.find((session) => session.id === task.developerSession)?.worktreeId
  const costUsd = taskCost(task, ctx)
  return {
    id: task.id,
    title: task.title,
    description: task.description,
    status: task.status,
    ...(task.developerSession !== undefined ? { developerSession: task.developerSession } : {}),
    notes: task.notes,
    updatedAt: task.updatedAt,
    origin: task.origin,
    ...(task.parentId !== undefined ? { parentId: task.parentId } : {}),
    ...(task.repoId !== undefined ? { repoId: task.repoId } : {}),
    ...(task.lastStep !== undefined
      ? { lastStep: { label: task.lastStep.label, sessionId: task.lastStep.sessionId, at: task.lastStep.at } }
      : {}),
    ...(task.report !== undefined ? { report: task.report } : {}),
    // D103: only list advisers when there are some, so an old task's view stays as small as before.
    ...(task.consulted !== undefined && task.consulted.length > 0 ? { consulted: task.consulted } : {}),
    ...(task.test !== undefined ? { test: task.test } : {}),
    // D104: the drawer's story, the dependencies, the plan and the landing, each only when the task has it.
    ...(task.events !== undefined && task.events.length > 0 ? { events: task.events } : {}),
    ...(task.dependsOn !== undefined && task.dependsOn.length > 0 ? { dependsOn: task.dependsOn } : {}),
    ...(blocked.length > 0 ? { blockedBy: blocked } : {}),
    ...(task.plan !== undefined ? { plan: task.plan } : {}),
    ...(task.landed !== undefined ? { landed: task.landed } : {}),
    ...(holdWithoutQuestions(task, ctx) ? { holdWithoutQuestions: true } : {}),
    ...(worktreeId !== undefined ? { worktreeId } : {}),
    ...(costUsd !== undefined ? { costUsd } : {})
  }
}

/** Open questions first (they block the person's attention), then answered; newest first inside each group. */
function questionOrder(question: OfficeQuestion): number {
  return question.status === 'open' ? 0 : 1
}

export function buildOfficeSnapshot(input: OfficeSnapshotInput): OfficeSnapshot {
  const developers = input.sessions.filter((session) => session.officeRole === 'developer')
  const taskContext: TaskViewContext = {
    tasks: input.tasks,
    questions: input.questions,
    sessions: input.sessions,
    turnsOf: input.turnsOf,
    now: input.now
  }

  return {
    advisors: input.advisorRoles.map((role) => {
      const session = advisorSession(input.sessions, role)
      return {
        role,
        title: input.templateTitle(role),
        ...(session !== undefined
          ? {
              session: sessionView(
                session,
                input.runtimeOf(session.id),
                activeTaskIdFor(input.tasks, session.id)
              )
            }
          : {})
      }
    }),
    developers: developers.map((session) => {
      const config = input.developerConfigs.get(session.id)
      return {
        ...sessionView(session, input.runtimeOf(session.id), activeTaskIdFor(input.tasks, session.id)),
        // D102: the card shows the overrides and the worktree its own branch lives in, when there are any.
        ...(config !== undefined ? { config } : {}),
        ...(session.worktreeId !== undefined ? { worktreeId: session.worktreeId } : {})
      }
    }),
    tasks: [...input.tasks]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((task) => taskView(task, taskContext)),
    questions: [...input.questions].sort(
      (a, b) => questionOrder(a) - questionOrder(b) || b.createdAt - a.createdAt
    ),
    settings: input.settings,
    resolvedHubRoot: input.resolvedHubRoot,
    resolvedQuestionHubPath: input.resolvedQuestionHubPath,
    repos: input.repos ?? [],
    availableRepos: input.availableRepos ?? [],
    knowledge: [...(input.knowledge ?? [])].sort((a, b) => b.startedAt - a.startedAt),
    errors: input.errors,
    remote: input.remote,
    lessonsCount: input.lessonsCount
  }
}
