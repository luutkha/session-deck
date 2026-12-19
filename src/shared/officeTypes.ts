// Office mode (D101, D102): shared shapes. A software company of AI roles: PM, BA, Solution Architect, Tech Lead, DBA
// and user-defined advisers (advisers are mostly singleton; Tester may be ticket-bound), plus Developers (many, they do
// the tasks). Only types and constants live here: no Node, no DOM.
import type { OfficeRecoverySettings } from './officeRecovery'

/** The roles SessionDeck ships. PM routes incoming work; Tech Lead and Developer remain fixed. D103: tester. */
export const OFFICE_ROLES = ['pm', 'ba', 'sa', 'techlead', 'dba', 'tester', 'developer'] as const
export type BuiltinOfficeRole = (typeof OFFICE_ROLES)[number]

/** D102: a role the user added in the template editor. Always an adviser (never does tasks). */
export type CustomOfficeRole = `custom-${string}`
export type OfficeRole = BuiltinOfficeRole | CustomOfficeRole

/** The built-in roles that advise. Tester may have several ticket-bound sessions. */
export const ADVISOR_ROLES = ['pm', 'ba', 'sa', 'techlead', 'dba', 'tester'] as const
export type BuiltinAdvisorRole = (typeof ADVISOR_ROLES)[number]
/** Every adviser role: the built-in ones and the user's custom ones. */
export type OfficeAdvisorRole = BuiltinAdvisorRole | CustomOfficeRole

/** Built-in advisers the user may switch off in the workflow editor (PM and Tech Lead cannot be switched off). */
export const OPTIONAL_ADVISOR_ROLES = ['ba', 'sa', 'dba', 'tester'] as const
export type OptionalAdvisorRole = (typeof OPTIONAL_ADVISOR_ROLES)[number]

/** A custom role id: `custom-` then 1..40 lowercase letters, digits or dashes. */
export const CUSTOM_ROLE_RE = /^custom-[a-z0-9][a-z0-9-]{0,39}$/
export const CUSTOM_ROLES_MAX = 12

export function isCustomRole(value: unknown): value is CustomOfficeRole {
  return typeof value === 'string' && CUSTOM_ROLE_RE.test(value)
}

export function isBuiltinRole(value: unknown): value is BuiltinOfficeRole {
  return typeof value === 'string' && (OFFICE_ROLES as readonly string[]).includes(value)
}

export function isOfficeRole(value: unknown): value is OfficeRole {
  return isBuiltinRole(value) || isCustomRole(value)
}

export function isAdvisorRole(value: unknown): value is OfficeAdvisorRole {
  return isOfficeRole(value) && value !== 'developer'
}

/** A role's template: who it is, what it does, who it may ask. The user can edit these (template editor). */
export interface OfficeRoleTemplate {
  readonly role: OfficeRole
  /** Display name, e.g. "Solution Architect". */
  readonly title: string
  /** One line: what this role is responsible for. */
  readonly summary: string
  /** true: exactly one main session (advisers). false: many sessions (developers). */
  readonly singleton: boolean
  /** The system prompt the role's session starts with (written like a job description). */
  readonly systemPrompt: string
  /** Sub-folder name of this role's knowledge hub under the hub root. */
  readonly hubFolder: string
  /** Roles this role may ask when it has a question (developer asks techlead; techlead asks sa/dba/ba). */
  readonly mayAsk: readonly OfficeRole[]
  /**
   * D108: the agent an adviser's session runs on (default 'claude'). The Developer template ignores it: developers use
   * the Developer settings (D106).
   */
  readonly agent: OfficeDeveloperAgent
  /** D108: the adviser's model ('' = the Office model on Claude, the agent's own default otherwise). */
  readonly model: string
  /** D120: the adviser's effort ('' = default). Only Claude takes it (--effort). Absent = ''. */
  readonly effort?: OfficeEffort
}

/** A partial change to a built-in role's template ('' or absent = keep the default). */
export interface OfficeTemplateOverride {
  readonly title?: string
  readonly summary?: string
  readonly systemPrompt?: string
  readonly hubFolder?: string
  readonly mayAsk?: readonly OfficeRole[]
  /** D108 */
  readonly agent?: OfficeDeveloperAgent
  /** D108 */
  readonly model?: string
  /** D120 */
  readonly effort?: OfficeEffort
}

/** D102: a role the user added. An adviser: one main session, answers questions, never does tasks. */
export interface OfficeCustomRole {
  readonly id: CustomOfficeRole
  readonly title: string
  readonly summary: string
  readonly systemPrompt: string
  readonly hubFolder: string
  readonly mayAsk: readonly OfficeRole[]
  /** D108: absent = 'claude'. */
  readonly agent?: OfficeDeveloperAgent
  /** D108: absent or '' = the default model of its agent. */
  readonly model?: string
  /** D120 */
  readonly effort?: OfficeEffort
}

/** D102: one routing rule: a question mentioning any keyword goes to that adviser. */
export interface OfficeRoutingRule {
  readonly role: OfficeAdvisorRole
  readonly keywords: readonly string[]
}

/** D102: how the office works on a new task. */
export interface OfficeWorkflow {
  /**
   * D103: advisers the Tech Lead ALWAYS consults on a new task, in this order (default none). Every other active
   * adviser is consulted only when the Tech Lead decides the task needs it ("Tech Lead decides").
   */
  readonly intake: readonly OfficeAdvisorRole[]
  /** D103: a task a developer worked on needs a passing Tester report before it can be done (ignored while the Tester is off). */
  readonly testBeforeDone: boolean
  /** Built-in advisers switched off: no session, not asked. */
  readonly disabledRoles: readonly OptionalAdvisorRole[]
  /** Topic routing for the Tech Lead's questions, first match wins. */
  readonly routing: readonly OfficeRoutingRule[]
  /** An adviser that must review a task before the Tech Lead closes it; '' = none. */
  readonly reviewer: OfficeAdvisorRole | ''
  /**
   * D104: the person approves the Tech Lead's plan (office_submit_plan) before any developer is created or assigned
   * for the task. Default off; absent in older files = off.
   */
  readonly approvePlan: boolean
  /** D105: Merge into base needs the person to mark the changes reviewed first. Default off. */
  readonly reviewBeforeLand: boolean
  /**
   * D120: the app makes the obvious moves itself (developer done -> Tester -> reviewer; fail/changes -> developer; a
   * passing sub-task closes). Absent in older files = on.
   */
  readonly autoFlow?: boolean
  /** D120: what Land, Land all and auto-land do: a local merge, or push the branch and open a PR. Absent = 'merge'. */
  readonly landMode?: OfficeLandMode
  /** D120: land a task by itself once its test passed and its review approved (needs reviewBeforeLand off). Absent = off. */
  readonly autoLand?: boolean
  /** D120: most developers working at once (0 or absent = no cap); more work waits in a queue. */
  readonly maxParallelDevelopers?: number
  /**
   * D122: before a risky task lands by itself (auto-land, or a flow 'land' step), the person approves it in the Question
   * hub. Risky = assessRisk (officeRisk.ts). Absent = on.
   */
  readonly riskGate?: boolean
  /** D122: extra path patterns that make a change risky (globs like "db/migrations/**"), added to the built-in ones. */
  readonly riskPatterns?: readonly string[]
  /** D122: the reviewer works in the task's worktree and may run the repo's build/test commands. Absent = on. */
  readonly reviewerRunsCode?: boolean
  /** D122: the model and effort for the developer and Tester of a task the PM sized 'S' ('' = as usual). */
  readonly smallTaskModel?: string
  readonly smallTaskEffort?: OfficeEffort
  /**
   * D145: when nothing outside the backlog is unfinished, start the next backlog task (priority then oldest created).
   * Absent = on.
   */
  readonly autoStartBacklog?: boolean
}

/** D122: how big the PM judged a task: S skips the advisers and uses smallTaskModel, L consults the whole team. */
export type OfficeTaskSize = 'S' | 'M' | 'L'
export const OFFICE_TASK_SIZES: readonly OfficeTaskSize[] = ['S', 'M', 'L']

/** D122: what made a change risky (empty reasons = not risky). */
export interface OfficeTaskRisk {
  readonly risky: boolean
  /** Plain reasons ("touches db/migrations/001.sql", "612 lines changed", "third attempt"). */
  readonly reasons: readonly string[]
  readonly at: number
}

/** D122: a sub-task's declared files: paths or globs relative to the repo root (max OFFICE_SCOPE_MAX of 200 chars). */
export const OFFICE_SCOPE_MAX = 20
export const OFFICE_SCOPE_ITEM_MAX = 200

/** D122: how much one review finding matters; only 'blocking' sends the work back. */
export type OfficeReviewSeverity = 'blocking' | 'should' | 'minor'
export const OFFICE_REVIEW_SEVERITIES: readonly OfficeReviewSeverity[] = ['blocking', 'should', 'minor']

export interface OfficeReviewFinding {
  readonly path: string
  readonly severity: OfficeReviewSeverity
  readonly note: string
}

/** D122: Office's own numbers over finished tasks (officeMetrics.ts). */
export interface OfficeMetrics {
  readonly days: number
  readonly from: number
  readonly to: number
  /** User tasks done or cancelled in the window. */
  readonly tasksFinished: number
  readonly tasksDone: number
  /** Share (0..1) of tested tasks whose first Tester verdict was a pass; absent = no tested task. */
  readonly firstPassRate?: number
  /** Average extra dispatches per task (attempt - 1); absent = no data. */
  readonly avgRework?: number
  /** Average USD per done user task (developers + advisers); absent = no cost data. */
  readonly avgCostUsd?: number
  /** Average minutes from submit to done; absent = none done. */
  readonly avgMinutesToDone?: number
  /** Average minutes spent per kind of step, from the activity log ("develop", "test", "review", "approve", "land"). */
  readonly minutesPerStep: Readonly<Record<string, number>>
  /** Review findings by severity, and how many blocking ones were followed by a new attempt. */
  readonly findings: { readonly blocking: number; readonly should: number; readonly minor: number; readonly blockingActedOn: number }
  /** Tasks that needed the person (approvals + questions). */
  readonly personTouches: number
}

/** D120 */
export type OfficeLandMode = 'merge' | 'pr'
export const OFFICE_LAND_MODES: readonly OfficeLandMode[] = ['merge', 'pr']

/** D120: Claude Code's --effort levels; '' = the agent's default (not passed). */
export type OfficeEffort = '' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export const OFFICE_EFFORTS: readonly OfficeEffort[] = ['', 'low', 'medium', 'high', 'xhigh', 'max']

/**
 * D120: how a repo builds and tests, set per office repo in Office setup. '' / [] = not set. setup runs once in a new
 * worktree (developer or Tester) after copyFiles (paths relative to the repo root, e.g. ".env") are copied in.
 */
export interface OfficeRepoCommands {
  readonly test: string
  readonly build: string
  readonly setup: string
  readonly copyFiles: readonly string[]
}

/** D106: the agents a developer can run on. D107: Cursor too. */
export type OfficeDeveloperAgent = 'claude' | 'opencode' | 'cursor'
export const OFFICE_DEVELOPER_AGENTS: readonly OfficeDeveloperAgent[] = ['claude', 'opencode', 'cursor']

/** D102: how developers run. The per-developer override has the same shape. */
export interface OfficeDeveloperConfig {
  /** Model ('' = the Office model for Claude / OpenCode's own default). D106: an OpenCode model is "provider/model". */
  readonly model: string
  /** Added under the Developer template's prompt. */
  readonly extraInstructions: string
  /**
   * D106: the agent new developers start with (absent = 'claude'). On a per-developer override it is informational:
   * a developer keeps the agent it was created with.
   */
  readonly agent?: OfficeDeveloperAgent
}

/** The editable office configuration the template helpers read. */
export interface OfficeConfig {
  /** Folder under which every role keeps its knowledge hub (`<hubRoot>/<hubFolder>/`). Empty = the default under userData. */
  readonly hubRoot: string
  /** The file the Question hub (questions for the real person) is kept in. Empty = the default under userData. */
  readonly questionHubPath: string
  /** Per built-in role template overrides (partial). */
  readonly templates: Readonly<Partial<Record<BuiltinOfficeRole, OfficeTemplateOverride>>>
  /** D102: the user's own adviser roles. */
  readonly customRoles?: readonly OfficeCustomRole[]
}

/** D104: 'withdrawn' = closed without an answer (the task was cancelled or the person released the hold). */
export type OfficeQuestionStatus = 'open' | 'answered' | 'withdrawn'

/** D102: how a question is answered. */
export type OfficeQuestionKind = 'single' | 'multi' | 'text' | 'confirm'
export const OFFICE_QUESTION_KINDS: readonly OfficeQuestionKind[] = ['single', 'multi', 'text', 'confirm']

export interface OfficeQuestionOption {
  /** Short id, unique inside the question (e.g. "a", "postgres"). */
  readonly id: string
  readonly label: string
  readonly description?: string
}

/** D102: the structured answer; `answer` on the question keeps the readable text of it. */
export interface OfficeAnswerData {
  /** Option ids picked ('single': one, 'multi': any, 'confirm': "yes" or "no", 'text': none). */
  readonly selected: readonly string[]
  /** Free text: the answer of a 'text' question, the "other" value, or a note. */
  readonly text: string
}

/** A question no role could answer: the related task is on hold until the real person answers every one for it. */
export interface OfficeQuestion {
  readonly id: string
  /** The office task id this blocks; the task stays on hold while any question for it is open. */
  readonly task: string
  /** Which role raised it. */
  readonly askedBy: OfficeRole
  readonly text: string
  /** What was already tried: which roles were asked and why they could not answer. */
  readonly context: string
  readonly status: OfficeQuestionStatus
  /** Readable answer text (built from answerData for structured answers). */
  readonly answer?: string
  readonly createdAt: number
  readonly answeredAt?: number
  /** D102: absent in old files = 'text'. */
  readonly kind?: OfficeQuestionKind
  /** D102: choices of a 'single' or 'multi' question. */
  readonly options?: readonly OfficeQuestionOption[]
  /** D102: the option id the asking role recommends. */
  readonly recommended?: string
  /** D102: 'single'/'multi' also accept a free "other" text. */
  readonly allowOther?: boolean
  /** D102: questions raised together share it (one card in the Question hub). */
  readonly batchId?: string
  readonly answerData?: OfficeAnswerData
  /**
   * D122: an 'approve' step of the person's flow: which task, step and attempt it was raised for (an answer for an
   * older step or attempt is recorded but moves nothing). Absent = not a flow approval.
   */
  readonly flow?: OfficeFlowApprovalRef
  /** D122: when an unanswered flow approval counts as a yes (ms epoch; absent = waits for the person). */
  readonly expiresAt?: number
}

/** D122 */
export interface OfficeFlowApprovalRef {
  readonly taskId: string
  readonly step: number
  readonly attempt: number
}

/** D102: one answer the person submits from the Question hub. */
export interface OfficeAnswerInput {
  readonly questionId: string
  readonly selected: readonly string[]
  readonly text: string
}

/** D105: 'backlog' = saved for later; nobody works on it until the person presses Start (it then goes to planning). */
export type OfficeTaskStatus =
  | 'backlog'
  | 'planning'
  | 'assigned'
  | 'in-progress'
  | 'pending-question'
  | 'review'
  | 'done'
  | 'cancelled'

/** D102: a task the user submitted, or a sub-task the Tech Lead made. */
export type OfficeTaskOrigin = 'user' | 'techlead'

/** D102: the last prompt sent for a task, so the person can send it again (Retry). */
export interface OfficeTaskStep {
  readonly sessionId: string
  /** What the step was, e.g. "Brief to the Tech Lead", "Assignment to Ada". */
  readonly label: string
  readonly prompt: string
  readonly at: number
}

/** D102: the completion report of a task the user submitted (the markdown is kept in reports/<taskId>.md). */
export interface OfficeTaskReport {
  /** First lines of the report, for the inbox. */
  readonly summary: string
  readonly at: number
  readonly read: boolean
}

/**
 * D102: retry, nudge, cancel. D104: reopen (a cancelled task goes back to planning and the Tech Lead is told), release
 * (end a hold: open questions are withdrawn and the Tech Lead decides without them), approve-plan (the person approves
 * the waiting plan), land (merge the developer's worktree branch into its base).
 */
export type OfficeTaskAction =
  | 'retry'
  | 'nudge'
  | 'reroute'
  | 'cancel'
  | 'reopen'
  | 'release'
  | 'approve-plan'
  | 'land'
  /** D105: a paused task (restart, quota, budget) resends its last step; a budget pause also raises its cap. */
  | 'continue'
  /** D105: a backlog task goes to the Tech Lead (the same brief as a new task). */
  | 'start'
  /** D105: the person read the changes (reviewBeforeLand). */
  | 'mark-reviewed'
export const OFFICE_TASK_ACTIONS: readonly OfficeTaskAction[] = [
  'retry',
  'nudge',
  'reroute',
  'cancel',
  'reopen',
  'release',
  'approve-plan',
  'land',
  'continue',
  'start',
  'mark-reviewed'
]

/** D105: why nobody works on an active task right now. */
export type OfficeTaskPauseReason = 'restart' | 'quota' | 'budget'

export interface OfficeTaskPaused {
  readonly reason: OfficeTaskPauseReason
  readonly at: number
  /** D120: a budget pause from the task's own cap or the day's cap (kept in tasks.json, so a restart keeps it). */
  readonly scope?: 'task' | 'day'
}

/** D120: one acceptance criterion the Tester checked (index into the task's `acceptance`). */
export interface OfficeCriterionResult {
  readonly index: number
  readonly pass: boolean
  readonly note: string
}

/** D120: a command the Tester ran and its exit code. */
export interface OfficeCommandRun {
  readonly command: string
  readonly exitCode: number
  /** D122: the last lines the command printed (max OFFICE_COMMAND_OUTPUT_MAX), the proof a pass rests on. */
  readonly output?: string
}

/** D122 */
export const OFFICE_COMMAND_OUTPUT_MAX = 2000

/** D120: the reviewer's verdict on the developer's diff (office_review_report). */
export interface OfficeReviewResult {
  readonly verdict: 'approve' | 'changes'
  readonly summary: string
  readonly at: number
  readonly by: OfficeAdvisorRole
  readonly files?: readonly { readonly path: string; readonly verdict: 'ok' | 'change'; readonly note: string }[]
  /** D122: findings with a severity; with findings, only a 'blocking' one makes the verdict 'changes'. */
  readonly findings?: readonly OfficeReviewFinding[]
}

/** D120: the pull request Office opened for a task (landMode 'pr'), polled with gh. */
export interface OfficeTaskPr {
  readonly url: string
  readonly number: number
  readonly state: 'open' | 'merged' | 'closed'
  /** Rolled-up CI checks: 'none' = the repo has no checks. */
  readonly checks: 'pending' | 'pass' | 'fail' | 'none'
  /** Names of the failing checks (checks 'fail'). */
  readonly failing?: readonly string[]
  readonly checkedAt: number
}

/** D120: a developer Office will create when a slot frees up (workflow.maxParallelDevelopers). */
export interface OfficeQueuedDeveloper {
  readonly name: string
  readonly repoId?: string
  readonly agent?: OfficeDeveloperAgent
  readonly at: number
}

/** D120: one line of a task's activity log (tool calls, prompts, answers, the app's own moves, turns with cost). */
export interface OfficeActivityEntry {
  readonly at: number
  readonly taskId: string
  /** Who acted: a role title, a developer name, or "Office" for the app's own moves. */
  readonly actor: string
  readonly kind: 'tool' | 'prompt' | 'answer' | 'flow' | 'turn'
  readonly text: string
  /** kind 'turn': what that turn cost, USD. */
  readonly costUsd?: number
}

/** A task handoff to an adviser timed out or failed and needs reroute/escalation. */
export interface OfficeTaskStuck {
  readonly role: OfficeAdvisorRole
  readonly message: string
  readonly at: number
  /** Number of consecutive adviser failures tracked for this task. */
  readonly count: number
}

/** D105: 0 = none, 1 = low, 2 = normal, 3 = high. */
export type OfficeTaskPriority = 0 | 1 | 2 | 3

/** D105: the GitHub issue a task was imported from. */
export interface OfficeTaskIssue {
  readonly number: number
  readonly url: string
}

/** D105: a saved task the person can start again (New task > From template). */
export interface OfficeTaskTemplate {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly repoId?: string
  readonly priority?: OfficeTaskPriority
}

/** D105: what the New task form sends besides title, description and repo. */
export interface OfficeSubmitOptions {
  /** Save it in the backlog instead of sending it to PM now. */
  readonly backlog?: boolean
  readonly priority?: OfficeTaskPriority
  /** Route hint for PM/Tech Lead. "test" short-circuits to testing-first flow. */
  readonly intent?: OfficeTaskIntent
  /** D106: every office repo the task is about (the repoId argument, if given, is the first). */
  readonly repoIds?: readonly string[]
  /**
   * Optional external ticket id (for example SHGHL-1234). Developer/Tester sessions for this task include this suffix.
   */
  readonly ticketId?: string
  /** D119: for a test-only task, the branch, tag or commit to test (absent = the repo's current branch). */
  readonly testRef?: string
  /** D120: acceptance criteria, one per line item (max OFFICE_ACCEPTANCE_MAX of OFFICE_CRITERION_MAX characters). */
  readonly acceptance?: readonly string[]
}

/** D120 */
export const OFFICE_ACCEPTANCE_MAX = 20
export const OFFICE_CRITERION_MAX = 300

/** D105: release notes built from the completion reports. */
export interface OfficeReleaseNotes {
  readonly markdown: string
  /** Where they were saved (office/release-notes/<date>.md). */
  readonly path: string
  readonly taskCount: number
}

/** D104: one line of a task's timeline (created, every status change, every note), oldest first. */
export interface OfficeTaskEvent {
  readonly at: number
  readonly text: string
}

/** D104: the Tech Lead's plan waiting for (or given) the person's approval. */
export type OfficeTaskPlanStatus = 'waiting' | 'approved' | 'changes-requested'

export interface OfficeTaskPlan {
  /** Markdown: the approach, the sub-tasks, the files, the advisers' notes. */
  readonly text: string
  readonly at: number
  readonly status: OfficeTaskPlanStatus
  /** What the person asked to change (status 'changes-requested'). */
  readonly feedback?: string
}

/** D104: the developer's branch was merged into its base from the task card. */
export interface OfficeTaskLanded {
  readonly at: number
  /** The merge result in plain words ("Merged office-ada into main."). */
  readonly message: string
}

/** D103: the Tester's latest verdict on a task (office_test_report). */
export interface OfficeTestResult {
  readonly verdict: 'pass' | 'fail'
  readonly summary: string
  readonly at: number
  /** D120: one result per acceptance criterion (a pass needs every criterion passing). */
  readonly criteria?: readonly OfficeCriterionResult[]
  /** D120: the commands run and their exit codes. */
  readonly commands?: readonly OfficeCommandRun[]
}

/** D103: Jarvis building the knowledge hubs from one folder. */
export type OfficeKnowledgeStatus = 'building' | 'ready'

export interface OfficeKnowledgeEntry {
  /** The scanned folder (absolute). */
  readonly folder: string
  readonly status: OfficeKnowledgeStatus
  readonly startedAt: number
  readonly finishedAt?: number
  /** What Jarvis says it wrote (one short paragraph). */
  readonly summary?: string
}

/** What the window shows of a task. */
export interface OfficeTaskView {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly status: OfficeTaskStatus
  readonly developerSession?: string
  readonly testerSession?: string
  readonly ticketId?: string
  readonly intent?: OfficeTaskIntent
  /** D119: the branch, tag or commit a test-only task tests. */
  readonly testRef?: string
  /** D119: done, with a developer worktree, and not merged yet ("Needs merge"). */
  readonly needsMerge?: boolean
  /** Current adviser owner after PM handoff (absent = still with PM / unowned). */
  readonly ownerRole?: OfficeAdvisorRole
  readonly notes: readonly string[]
  /** D145: the board sorts the backlog oldest-created first (FIFO). */
  readonly createdAt: number
  readonly updatedAt: number
  /** D102 */
  readonly origin: OfficeTaskOrigin
  readonly parentId?: string
  readonly repoId?: string
  /** The last step (absent = nothing to retry). */
  readonly lastStep?: { readonly label: string; readonly sessionId: string; readonly at: number }
  readonly report?: OfficeTaskReport
  /** D103: the advisers the Tech Lead consulted for this task (office_ask with task_id), in order, no repeats. */
  readonly consulted?: readonly OfficeAdvisorRole[]
  /** D103: the Tester's latest verdict. */
  readonly test?: OfficeTestResult
  /** D104: the task's timeline, oldest first (capped). */
  readonly events?: readonly OfficeTaskEvent[]
  /** D104: ids of tasks that must be done before this one can be assigned. */
  readonly dependsOn?: readonly string[]
  /** D104: the dependencies not done yet (ids); absent or empty = ready. */
  readonly blockedBy?: readonly string[]
  /** D104: the plan the person approves (workflow.approvePlan). */
  readonly plan?: OfficeTaskPlan
  /** D104: merged into the base branch. */
  readonly landed?: OfficeTaskLanded
  /**
   * D104: what the developer sessions spent on this task (and its sub-tasks, for a user task) in USD, from the
   * timeline's turns inside the task's lifetime. Advisers are shared and not counted. Absent = unknown.
   */
  readonly costUsd?: number
  /** D104: the developer's worktree (for View changes / Land), when the task has a developer in a worktree. */
  readonly worktreeId?: string
  /** D104: on hold but no open question is left for it (the person can only Release it). */
  readonly holdWithoutQuestions?: boolean
  /** D105: paused (app restart, quota limit, budget reached); Continue resumes it. */
  readonly paused?: OfficeTaskPaused
  /** D105 */
  readonly priority?: OfficeTaskPriority
  /** D105 */
  readonly issue?: OfficeTaskIssue
  /** D105: the person marked the changes reviewed. */
  readonly reviewed?: { readonly at: number }
  /** D105: this task's own cap in USD (absent = the settings' per-task budget). */
  readonly budgetUsd?: number
  /** D105: the effective cap shown on the card (absent = no cap). */
  readonly budgetCapUsd?: number
  /** D105: another branch landed in the same repo after the Tester passed this one: test again. */
  readonly testStale?: boolean
  /** Adviser handoff timed out/failed; task needs reroute/escalation. */
  readonly stuck?: OfficeTaskStuck
  /** D143: when the stuck watchdog takes its next automatic step (absent = no step left, or not stuck). */
  readonly autoCheckAt?: number
  /** D106: every repo of a task that spans several (repoId is the first). Absent = only repoId (or none). */
  readonly repoIds?: readonly string[]
  /** D120 */
  readonly acceptance?: readonly string[]
  /** D120 */
  readonly review?: OfficeReviewResult
  /** D120 */
  readonly pr?: OfficeTaskPr
  /** D120: how many times work was dispatched to a developer/Tester (a report naming an older attempt is refused). */
  readonly attempt?: number
  /** D120: waiting for a free developer slot. */
  readonly queuedDeveloper?: OfficeQueuedDeveloper
  /** D120: the newest brief file written for it (long briefs), for the drawer's "Open brief". */
  readonly briefPath?: string
  /** D120: spend reached 80% of its cap. */
  readonly budgetWarn?: boolean
  /** D121: the route of the person's flow this task follows (absent = the built-in flow). */
  readonly flowRouteId?: string
  /** D121: index into that route's steps of the step in progress. */
  readonly flowStep?: number
  /** D122: the route as it was when the task was submitted (recompiling the flow never changes a running task). */
  readonly flowRoute?: OfficeFlowRoute
  /** D122: the plan version the route came from. */
  readonly flowVersion?: number
  /** D122: the PM's size. */
  readonly size?: OfficeTaskSize
  /** D122: a sub-task's declared files (paths or globs). */
  readonly scope?: readonly string[]
  /** D122: waiting for these running tasks whose scope overlaps (ids). */
  readonly scopeWait?: readonly string[]
  /** D122: the latest risk check (before landing). */
  readonly risk?: OfficeTaskRisk
  /** D122: the base branch moved while it was being worked on; the developer was asked to merge it in. */
  readonly syncBase?: { readonly at: number; readonly base: string }
  /** D122: what the advisers spent on asks about this task, USD (included in costUsd). */
  readonly adviserCostUsd?: number
}

export interface OfficeSessionView {
  readonly sessionId: string
  readonly name: string
  readonly state: string
  readonly taskId?: string
  /** D102, developers: the per-developer override (absent = the Developer settings). */
  readonly config?: OfficeDeveloperConfig
  /** D102, developers: the worktree it works in. */
  readonly worktreeId?: string
  /** D105, developers: no active task and nothing left to land: Clean up may close it. */
  readonly cleanable?: boolean
  /** D106, developers: the agent it runs on. */
  readonly agent?: OfficeDeveloperAgent
}

/** Route hint for user-submitted work. */
export type OfficeTaskIntent = 'build' | 'test'

/** The user-editable Office settings, kept in <userData>/office/config.json ('' = the default). */
export interface OfficeSettingsFile {
  readonly hubRoot: string
  readonly questionHubPath: string
  /** Claude model for Office sessions ('' = Claude's default). */
  readonly model: string
  /** D102: developer sessions (Claude only). */
  readonly developer: OfficeDeveloperConfig
  /** D102: overrides of the built-in templates. */
  readonly templates: Readonly<Partial<Record<BuiltinOfficeRole, OfficeTemplateOverride>>>
  /** D102: the user's own adviser roles. */
  readonly customRoles: readonly OfficeCustomRole[]
  readonly workflow: OfficeWorkflow
  /** D102: the repositories the office works on (ids from Code mode's repo list). */
  readonly repoIds: readonly string[]
  /** D102: play a sound when a completion report arrives (questions always play one). */
  readonly reportSound: boolean
  /** D104: answer Question hub questions from a phone on the same network (off by default). */
  readonly remoteAnswers: OfficeRemoteAnswersSettings
  /** D105: spend caps (0 = no cap). */
  readonly budget: OfficeBudgetSettings
  /** D105: close a developer (session, worktree record; folder and branch stay) once it is cleanable. Default on. */
  readonly cleanupDevelopers: boolean
  /** D106: the Tech Lead's workflow prompt with {{PLACEHOLDERS}} ('' = the built-in one, DEFAULT_WORKFLOW_PROMPT). */
  readonly workflowPrompt: string
  /** D120: build/test/setup per office repo id (absent repo = nothing set). Absent in older files = {}. */
  readonly repoCommands?: Readonly<Record<string, OfficeRepoCommands>>
  /**
   * D120: the person's Jira guide (how to read and comment tickets: their CLI, MCP or steps), max OFFICE_JIRA_GUIDE_MAX.
   * '' or absent = Jira is off: no Jira import, no "post the Jira QA comment?" question.
   */
  readonly jiraGuide?: string
  /**
   * D120: tasks paused by an app restart continue by themselves once Office is up. D143: superseded by
   * `recovery.autoContinueAfterRestart` (absent = on); this old field is kept so older files still read.
   */
  readonly autoContinueAfterRestart?: boolean
  /** D143: the Auto recovery switches (absent or a missing key = on). */
  readonly recovery?: OfficeRecoverySettings
  /** D121: the person's own flow (absent = the built-in flow). */
  readonly flowPlan?: OfficeFlowPlan
}

/**
 * D121: one step of a flow the person wrote. advise = an adviser is consulted before development (the Tech Lead's
 * brief lists them in order); develop = developers build it; test = the Tester; review = the named adviser reviews the
 * diff; approve = the person approves in the Question hub before the next step; land = merge or PR; report = the Tech
 * Lead writes the completion report and closes. The app runs the steps after develop in order (officeFlow.ts).
 */
export type OfficeFlowStepKind = 'advise' | 'develop' | 'test' | 'review' | 'approve' | 'land' | 'report'
export const OFFICE_FLOW_STEP_KINDS: readonly OfficeFlowStepKind[] = [
  'advise',
  'develop',
  'test',
  'review',
  'approve',
  'land',
  'report'
]

export interface OfficeFlowStep {
  readonly kind: OfficeFlowStepKind
  /** advise and review: the adviser role (required for them, absent otherwise). */
  readonly role?: OfficeAdvisorRole
  /** land: merge or PR (absent = workflow.landMode). */
  readonly landMode?: OfficeLandMode
  /** What this step should pay attention to, in the person's words (max OFFICE_FLOW_NOTE_MAX). */
  readonly note?: string
  /** D122, approve: 'risky' (absent = 'risky') asks only when the change is risky; 'always' asks every time. */
  readonly when?: 'always' | 'risky'
  /** D122, approve: minutes after which an unanswered approval counts as a yes (1..10080; absent = waits). */
  readonly timeoutMinutes?: number
  /** D122, develop and test: the model ('' or absent = as usual) and effort for that session. */
  readonly model?: string
  readonly effort?: OfficeEffort
}

/** D121: the steps for one kind of task. A task takes the first route whose match fits; none = the default route. */
export interface OfficeFlowRoute {
  /** Short id, unique in the plan: lowercase letters, digits, dashes (max 40). */
  readonly id: string
  /** What the person calls it ("Bug fix", "Feature"). */
  readonly name: string
  readonly match: {
    /** Fits only tasks of this intent (absent = any). */
    readonly intent?: OfficeTaskIntent
    /** Fits when the title or description contains any of these words (case-insensitive; absent/empty = any). */
    readonly keywords?: readonly string[]
  }
  /** In order. Exactly one 'develop' for a build route; a test route has no 'develop' (the Tester owns it, D112). */
  readonly steps: readonly OfficeFlowStep[]
}

/** D121: the person's flow: their words and what Compile made of them (absent in settings = the built-in flow). */
export interface OfficeFlowPlan {
  /** The plain-words flow the person wrote (max OFFICE_FLOW_PROMPT_MAX). */
  readonly prompt: string
  /** Tried in order (max OFFICE_FLOW_ROUTES_MAX). */
  readonly routes: readonly OfficeFlowRoute[]
  /** The route a task takes when none matches ('' = the built-in flow for those tasks). */
  readonly defaultRouteId: string
  readonly compiledAt: number
  /** D122: bumped each time a changed plan is saved (absent in older files = 1). */
  readonly version?: number
}

/** D122: what is wrong with the saved flow, in plain words (a dropped route, a step naming an adviser who is off). */
export interface OfficeFlowWarning {
  readonly routeId?: string
  readonly text: string
}

export const OFFICE_FLOW_PROMPT_MAX = 4000
export const OFFICE_FLOW_ROUTES_MAX = 12
export const OFFICE_FLOW_STEPS_MAX = 16
export const OFFICE_FLOW_NOTE_MAX = 300

/** D120 */
export const OFFICE_JIRA_GUIDE_MAX = 4000
/** D120: one Jira import, ticket ids like ABC-123. */
export const OFFICE_JIRA_IMPORT_MAX = 50
export const OFFICE_JIRA_TICKET_RE = /^[A-Z][A-Z0-9]{0,19}-[1-9][0-9]{0,8}$/
/** D120: the share of a budget cap at which the person is warned. */
export const OFFICE_BUDGET_WARN_RATIO = 0.8

/** D106: the file Export writes and Import reads: the adviser templates and the flow, never paths, repos or budgets. */
export interface OfficeConfigExport {
  readonly kind: 'sessiondeck-office-config'
  readonly version: 1
  readonly exportedAt: number
  readonly templates: OfficeSettingsFile['templates']
  readonly customRoles: OfficeSettingsFile['customRoles']
  readonly workflow: OfficeWorkflow
  readonly workflowPrompt: string
  readonly developer: OfficeDeveloperConfig
  /** D121: the person's own flow (absent = the built-in flow; older files have none). */
  readonly flowPlan?: OfficeFlowPlan
}

/** D106: what Import shows before anything changes. */
export interface OfficeConfigImportPreview {
  readonly path: string
  readonly config: OfficeConfigExport
  /** One plain line per change ("Business Analyst prompt changed", "Workflow prompt replaced", ...); empty = same. */
  readonly changes: readonly string[]
}

/** D105: USD caps on the developers' spend. 0 = off. */
export interface OfficeBudgetSettings {
  /** Default cap per user task (its sub-tasks included). */
  readonly perTaskUsd: number
  /** Cap on all developer spend in one local day. */
  readonly perDayUsd: number
}

/** D104: the phone page. A token in the link guards it; the port is fixed so a bookmark keeps working. */
export interface OfficeRemoteAnswersSettings {
  readonly enabled: boolean
  /** 1024..65535. */
  readonly port: number
}

export const OFFICE_REMOTE_DEFAULT_PORT = 47821

/** D104: what the Office screen shows of the phone page. */
export interface OfficeRemoteView {
  readonly enabled: boolean
  /** One link per local network address, token included; empty while off or not started. */
  readonly urls: readonly string[]
  /** Why it is not running (port taken, ...). */
  readonly error?: string
}

/** D104: an Office failure the person must see (an adviser that did not start, the MCP server, a lost notice). */
export interface OfficeErrorEntry {
  readonly id: string
  readonly at: number
  /** Where it happened, in plain words ("Start team", "Office MCP server"). */
  readonly where: string
  readonly message: string
}

export interface OfficeRepoView {
  readonly id: string
  readonly name: string
  readonly path: string
}

/** Everything the Office screen shows (main builds it, pushes it on every change). */
export interface OfficeSnapshot {
  readonly advisors: readonly {
    readonly role: OfficeAdvisorRole
    readonly title: string
    readonly session?: OfficeSessionView
    /** D108: the agent its template asks for (the session shows the one it actually runs on). */
    readonly agent?: OfficeDeveloperAgent
    /** D119: turns in its current conversation (timeline), so the screen can suggest a fresh one. */
    readonly turns?: number
  }[]
  readonly developers: readonly OfficeSessionView[]
  readonly tasks: readonly OfficeTaskView[]
  readonly questions: readonly OfficeQuestion[]
  readonly settings: OfficeSettingsFile
  readonly resolvedHubRoot: string
  readonly resolvedQuestionHubPath: string
  /** D102: the office's repos (settings.repoIds that still exist). */
  readonly repos: readonly OfficeRepoView[]
  /** D102: every repo SessionDeck knows (Code mode), to pick from. */
  readonly availableRepos: readonly OfficeRepoView[]
  /** D103: knowledge builds, newest first (one entry per folder). */
  readonly knowledge: readonly OfficeKnowledgeEntry[]
  /** D104: recent Office failures, newest first (max 20), until the person dismisses them. */
  readonly errors: readonly OfficeErrorEntry[]
  /** D104: the phone page. */
  readonly remote: OfficeRemoteView
  /** D104: how many lessons the project memory holds (Tech Lead hub). */
  readonly lessonsCount: number
  /** D105: saved task templates. */
  readonly templates: readonly OfficeTaskTemplate[]
  /** D105: developer spend today (local day), USD. */
  readonly todayCostUsd: number
  /** D144: today's spend of the open Office sessions by role, largest first (roles with no cost left out). */
  readonly todaySpendByRole?: readonly { readonly role: string; readonly costUsd: number }[]
  /** D120: the day cap in force today (settings or the raised override; absent = no cap). */
  readonly todayCapUsd?: number
  /** D122: problems with the saved flow (empty or absent = none). */
  readonly flowWarnings?: readonly OfficeFlowWarning[]
  /** D120: developers working now / the cap (0 = no cap), and tasks waiting for a slot. */
  readonly developerSlots?: { readonly running: number; readonly max: number; readonly queued: number }
}
