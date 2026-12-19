// Office mode (D101): the snapshot the Office screen renders (advisers, developers, tasks, questions, settings). Pure:
// the wiring passes the live store, runtime lookups and template titles in, so the shapes can be tested without Electron.
import type {
  OfficeAdvisorRole,
  OfficeDeveloperAgent,
  OfficeDeveloperConfig,
  OfficeErrorEntry,
  OfficeFlowWarning,
  OfficeKnowledgeEntry,
  OfficeQuestion,
  OfficeRemoteView,
  OfficeRepoView,
  OfficeSessionView,
  OfficeSettingsFile,
  OfficeSnapshot,
  OfficeTaskTemplate,
  OfficeTaskView
} from '../../shared/officeTypes'
import type { RuntimeState, Session, TimelineTurn } from '../../shared/types'
import type { OfficeTask, OfficeTaskStatus } from './officeContract'
import { budgetWarn, daySpend, localDayStart, spendByRole, taskSpend } from './officeBudget'
import { blockedBy } from './officeTasksRules'
import { isOpenOfficeTask, openQuestionsForTask } from './officeWiringLogic'
import { nextStuckCheckAt } from './officeAutoRecovery'

/** A task this status no longer needs a developer (nothing to show next to its session). */
const INACTIVE_TASK_STATUSES: readonly OfficeTaskStatus[] = ['done', 'cancelled']

/**
 * D120: what the Office screen shows next to the developer list. `max` 0 means no cap. `queued` is optional so a caller
 * that only knows running/max lets the snapshot count the tasks waiting on `queuedDeveloper`.
 */
export interface OfficeDeveloperSlotsInput {
  readonly running: number
  /** 0 = no cap (workflow.maxParallelDevelopers 0). */
  readonly max: number
  /** Absent = count the tasks with queuedDeveloper. */
  readonly queued?: number
}

export interface OfficeSnapshotInput {
  readonly sessions: readonly Session[]
  readonly runtimeOf: (id: string) => RuntimeState | undefined
  readonly tasks: readonly OfficeTask[]
  readonly questions: readonly OfficeQuestion[]
  readonly settings: OfficeSettingsFile
  readonly resolvedHubRoot: string
  readonly resolvedQuestionHubPath: string
  readonly templateTitle: (role: OfficeAdvisorRole) => string
  /** D108: the agent a role's template asks for (the session shows the one it actually runs on). */
  readonly advisorAgent: (role: OfficeAdvisorRole) => OfficeDeveloperAgent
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
  /** D105: saved task templates (the New task form's "From template"). */
  readonly templates?: readonly OfficeTaskTemplate[]
  /** D105: the developers Clean up may close now (no active task, nothing left to land). */
  readonly cleanableDeveloperIds?: readonly string[]
  /** D104: the timeline turns of a session (cost per task); [] when the session has none. */
  readonly turnsOf: (sessionId: string) => readonly TimelineTurn[]
  /** D104: "now" ends the lifetime of a task that is still active. */
  readonly now: number
  /**
   * D120: the day cap in force today (settings or the person's raised override). 0 or absent = no cap, and the snapshot
   * then leaves `todayCapUsd` out.
   */
  readonly dayCapUsd?: number
  /** D120: the developer slots in force; absent omits `developerSlots` from the snapshot. */
  readonly developerSlots?: OfficeDeveloperSlotsInput
  /** D122: what is wrong with the saved flow (load warnings, then steps naming a switched-off adviser). */
  readonly flowWarnings?: readonly OfficeFlowWarning[]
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
  readonly settings: OfficeSettingsFile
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
 * D105: the effective spend cap of a task: its own (or the settings' per-task cap), and for a sub-task its parent's,
 * since one user task's cap covers its sub-tasks too. Absent when no cap is set (0 = off).
 */
function budgetCap(task: OfficeTask, ctx: TaskViewContext): number | undefined {
  const owner = task.parentId === undefined ? task : ctx.tasks.find((candidate) => candidate.id === task.parentId)
  if (owner === undefined) return undefined
  const cap = owner.budgetUsd ?? ctx.settings.budget.perTaskUsd
  return cap > 0 ? cap : undefined
}

function taskView(task: OfficeTask, ctx: TaskViewContext): OfficeTaskView {
  const blocked = blockedBy(task, ctx.tasks)
  const worktreeId =
    task.developerSession === undefined
      ? undefined
      : ctx.sessions.find((session) => session.id === task.developerSession)?.worktreeId
  // D105: one cost rule for the card, the budget check and Jarvis (officeBudget.taskSpend).
  const developerCost = taskSpend(task, ctx.tasks, ctx.turnsOf, ctx.now)
  // D122: what the advisers spent on this task is part of its cost (the Tester and developer are already in taskSpend).
  const adviserCost = task.adviserCostUsd ?? 0
  const costUsd =
    developerCost === undefined ? (adviserCost > 0 ? adviserCost : undefined) : developerCost + adviserCost
  const capUsd = budgetCap(task, ctx)
  // D143: a stuck task that the watchdog still works on says when it tries next (paused or on hold: it does not).
  const watched = task.paused === undefined && task.status !== 'pending-question' && isOpenOfficeTask(task)
  const autoCheckAt =
    task.stuck === undefined || !watched
      ? undefined
      : nextStuckCheckAt({ lastAt: task.lastStep?.at ?? task.updatedAt, markAt: task.stuck.at, stage: task.stuck.count })
  return {
    id: task.id,
    title: task.title,
    description: task.description,
    status: task.status,
    ...(task.developerSession !== undefined ? { developerSession: task.developerSession } : {}),
    ...(task.testerSession !== undefined ? { testerSession: task.testerSession } : {}),
    ...(task.ticketId !== undefined ? { ticketId: task.ticketId } : {}),
    ...(task.intent !== undefined ? { intent: task.intent } : {}),
    // D119: the branch, tag or commit a test-only task tests.
    ...(task.testRef !== undefined ? { testRef: task.testRef } : {}),
    ...(task.ownerRole !== undefined ? { ownerRole: task.ownerRole } : {}),
    notes: task.notes,
    // D145: the renderer sorts the backlog by createdAt (FIFO).
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    origin: task.origin,
    ...(task.parentId !== undefined ? { parentId: task.parentId } : {}),
    ...(task.repoId !== undefined ? { repoId: task.repoId } : {}),
    // D106: a task that spans several repos (repoId above is the first one).
    ...(task.repoIds !== undefined && task.repoIds.length > 1 ? { repoIds: task.repoIds } : {}),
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
    // D119: done and still on its own branch (nothing landed): the card offers Merge until it lands.
    ...(task.status === 'done' && worktreeId !== undefined && task.landed === undefined ? { needsMerge: true } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
    // D105: the pause, the priority, the imported issue, the review mark, the cap and the stale test.
    ...(task.paused !== undefined ? { paused: task.paused } : {}),
    ...(task.stuck !== undefined ? { stuck: task.stuck } : {}),
    ...(autoCheckAt !== undefined ? { autoCheckAt } : {}),
    ...(task.priority !== undefined ? { priority: task.priority } : {}),
    ...(task.issue !== undefined ? { issue: task.issue } : {}),
    ...(task.reviewed !== undefined ? { reviewed: task.reviewed } : {}),
    ...(task.budgetUsd !== undefined ? { budgetUsd: task.budgetUsd } : {}),
    ...(capUsd !== undefined ? { budgetCapUsd: capUsd } : {}),
    ...(task.testStale === true ? { testStale: true } : {}),
    // D120: the Tester's criteria, the reviewer's verdict, the PR, the dispatch counter, a queued developer and the
    // brief file, each only when the task has it.
    ...(task.acceptance !== undefined && task.acceptance.length > 0 ? { acceptance: task.acceptance } : {}),
    ...(task.review !== undefined ? { review: task.review } : {}),
    ...(task.pr !== undefined ? { pr: task.pr } : {}),
    ...(task.attempt !== undefined ? { attempt: task.attempt } : {}),
    ...(task.queuedDeveloper !== undefined ? { queuedDeveloper: task.queuedDeveloper } : {}),
    ...(task.briefPath !== undefined ? { briefPath: task.briefPath } : {}),
    // D121: the route of the person's flow and the step in progress.
    ...(task.flowRouteId !== undefined ? { flowRouteId: task.flowRouteId } : {}),
    ...(task.flowStep !== undefined ? { flowStep: task.flowStep } : {}),
    // D122: the route copied at submit, the plan version, the size, the scope, the risk and the sync mark.
    ...(task.flowRoute !== undefined ? { flowRoute: task.flowRoute } : {}),
    ...(task.flowVersion !== undefined ? { flowVersion: task.flowVersion } : {}),
    ...(task.size !== undefined ? { size: task.size } : {}),
    ...(task.scope !== undefined && task.scope.length > 0 ? { scope: task.scope } : {}),
    ...(task.scopeWait !== undefined && task.scopeWait.length > 0 ? { scopeWait: task.scopeWait } : {}),
    ...(task.risk !== undefined ? { risk: task.risk } : {}),
    ...(task.syncBase !== undefined ? { syncBase: task.syncBase } : {}),
    ...(task.adviserCostUsd !== undefined ? { adviserCostUsd: task.adviserCostUsd } : {}),
    // D120: the 80% warning; a task already over its cap is a budget breach, not a warning (budgetWarn says so).
    ...(budgetWarn(costUsd ?? 0, capUsd) ? { budgetWarn: true } : {})
  }
}

/** Open questions first (they block the person's attention), then answered; newest first inside each group. */
function questionOrder(question: OfficeQuestion): number {
  return question.status === 'open' ? 0 : 1
}

/**
 * D106/D108: the agent a session runs on; Office sessions use Claude, OpenCode or Cursor (a leftover reads as Claude).
 */
function sessionAgent(session: Session): OfficeDeveloperAgent {
  return session.agent === 'opencode' || session.agent === 'cursor' ? session.agent : 'claude'
}

export function buildOfficeSnapshot(input: OfficeSnapshotInput): OfficeSnapshot {
  const developers = input.sessions.filter((session) => session.officeRole === 'developer')
  const cleanable = new Set(input.cleanableDeveloperIds ?? [])
  const taskContext: TaskViewContext = {
    tasks: input.tasks,
    questions: input.questions,
    sessions: input.sessions,
    settings: input.settings,
    turnsOf: input.turnsOf,
    now: input.now
  }

  return {
    advisors: input.advisorRoles.map((role) => {
      const session = advisorSession(input.sessions, role)
      return {
        role,
        title: input.templateTitle(role),
        // D108: what the template asks for; the session below says what actually runs.
        agent: input.advisorAgent(role),
        ...(session !== undefined
          ? {
              session: {
                ...sessionView(session, input.runtimeOf(session.id), activeTaskIdFor(input.tasks, session.id)),
                agent: sessionAgent(session)
              },
              // D119: the screen suggests a fresh conversation once this count grows; no session means nothing to count.
              turns: input.turnsOf(session.id).length
            }
          : {})
      }
    }),
    developers: developers.map((session) => {
      const config = input.developerConfigs.get(session.id)
      return {
        ...sessionView(session, input.runtimeOf(session.id), activeTaskIdFor(input.tasks, session.id)),
        // D106: the agent it was created with (absent = Claude).
        agent: sessionAgent(session),
        // D102: the card shows the overrides and the worktree its own branch lives in, when there are any.
        ...(config !== undefined ? { config } : {}),
        ...(session.worktreeId !== undefined ? { worktreeId: session.worktreeId } : {}),
        // D105: nothing left to do: the card offers Clean up.
        ...(cleanable.has(session.id) ? { cleanable: true } : {})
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
    lessonsCount: input.lessonsCount,
    templates: input.templates ?? [],
    // D105: what the developers spent today (the local day), the same rule the budget check uses.
    todayCostUsd: daySpend(input.tasks, input.turnsOf, localDayStart(input.now), input.now),
    // D144: today's spend of the open Office sessions by role (advisers included), largest first.
    todaySpendByRole: spendByRole(input.sessions, input.turnsOf, localDayStart(input.now), input.now),
    // D120: the day cap in force (0/absent = no cap) and the developer slots, only when the caller knows them.
    ...(input.dayCapUsd !== undefined && input.dayCapUsd > 0 ? { todayCapUsd: input.dayCapUsd } : {}),
    ...(input.developerSlots !== undefined
      ? {
          developerSlots: {
            running: input.developerSlots.running,
            max: input.developerSlots.max,
            // D120: a caller that knows only running/max gets the count from the tasks waiting for a slot.
            queued:
              input.developerSlots.queued ??
              input.tasks.filter((task) => task.queuedDeveloper !== undefined).length
          }
        }
      : {}),
    // D122: what is wrong with the saved flow (empty or absent = none), so the screen can show a banner.
    ...(input.flowWarnings !== undefined && input.flowWarnings.length > 0
      ? { flowWarnings: input.flowWarnings }
      : {})
  }
}
