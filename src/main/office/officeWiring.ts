// Office mode (D101, D102): the one place where the Office pieces meet the real app. It owns the Office files under
// <userData>/office (settings, tasks, questions, hubs, developers.json, reports, the advisers' workspace), builds the
// knowledge/question hubs, the task store, the service, the shared MCP host and the Office tools, and pushes a snapshot
// to the window on every change. All IO/timers/ids come in through deps + OfficeWiringIo, so tests run on fakes and
// never touch Electron.
import { basename, dirname, isAbsolute } from 'node:path'
import { execFile, execFileSync } from 'node:child_process'
import type {
  OfficeActivityEntry,
  OfficeAdvisorRole,
  OfficeAnswerInput,
  OfficeConfigImportPreview,
  OfficeDeveloperAgent,
  OfficeDeveloperConfig,
  OfficeErrorEntry,
  OfficeEffort,
  OfficeFlowPlan,
  OfficeFlowRoute,
  OfficeLandMode,
  OfficeQuestion,
  OfficeReleaseNotes,
  OfficeRemoteView,
  OfficeRepoView,
  OfficeRole,
  OfficeSettingsFile,
  OfficeSnapshot,
  OfficeSubmitOptions,
  OfficeTaskAction,
  OfficeTaskIntent,
  OfficeTaskPriority,
  OfficeTaskRisk,
  OfficeTaskSize,
  OfficeTaskStatus,
  OfficeTaskStuck,
  OfficeTaskTemplate,
  OfficeWorkflow
} from '../../shared/officeTypes'
import { activeAdvisorRoles, routeByWorkflow } from '../../shared/officeWorkflow'
import { OFFICE_EFFORTS, isAdvisorRole, isCustomRole, isOfficeRole } from '../../shared/officeTypes'
import {
  asFlowPlan,
  currentStepIndex,
  describeRoute,
  describeStep,
  flowCompilePrompt,
  flowWarnings,
  nextPlanVersion,
  parseFlowAnswer,
  pickRoute
} from '../../shared/officeFlowPlan'
import { assessRisk } from '../../shared/officeRisk'
import { scopesOverlap } from '../../shared/officeScope'
import type { MergeResult, RuntimeState, Session, TimelineTurn } from '../../shared/types'
import { IPC } from '../../shared/ipc'
import { errorMessage, isRecord } from '../../shared/guards'
import { renderPrompt, resolveTemplate } from '../../shared/officeTemplates'
import { assertNonEmptyString, MAX_PATH_LENGTH } from '../app/ipcValidation'
import type { LaunchExtras } from '../app/startOptions'
import type { SessionController } from '../app/sessionController'
import type { SessionStore } from '../store/SessionStore'
import { flowLoadWarnings, validateOfficeSettings } from './officeConfigFile'
import { applyConfigImport, buildConfigExport, describeConfigChanges, parseConfigImport } from './officeConfigTransfer'
import type {
  OfficeCaller,
  OfficeCreateDeveloperInput,
  OfficeDeveloperInfo,
  OfficeFlowEvent,
  OfficeFlowOutcome,
  OfficeJarvisApi,
  OfficeKnowledgeApi,
  OfficeSessionInfo,
  OfficeTask,
  OfficeTaskStore,
  OfficeToolDeps,
  OfficeSessionsApi
} from './officeContract'
import { createKnowledgeHub } from './knowledgeHub'
import { buildKnowledgeInstruction, createKnowledgeStore, KNOWLEDGE_FOLDER_MAX, type KnowledgeTarget } from './officeKnowledge'
import { officeFileId, type OfficeRoleBrief } from './officeLaunch'
import { createOfficeMcpHost, type OfficeLaunchOptions } from './officeMcpHost'
import { createActivityLog, withTurns } from './officeActivity'
import { decideFlow, parentReadyForReport } from './officeFlow'
import { createOfficeService } from './officeService'
import { activeTaskIdFor, buildOfficeSnapshot, officeStateText } from './officeSnapshot'
import { budgetWarn, daySpend, localDayStart, taskSpend, type AdviserWindow, type BudgetBreach } from './officeBudget'
import { openTaskPr as openPullRequest, prBody, readPrStatus } from './officePr'
import type { GitRun } from './officePr'
import type { GhRun } from '../git/pullRequest'
import { GH_ISSUE_LIST_ARGS, parseGhIssues, planIssueImport } from './officeIssues'
import {
  activeTaskOfSession,
  cleanableDevelopers,
  tasksPausedForQuota,
  tasksPausedForRestart,
  tasksToPauseOnStart,
  testsStaleAfterLanding,
  type SessionActivity
} from './officeRecovery'
import { buildReleaseNotes, type ReleaseNoteTask } from './officeReleaseNotes'
import { backupBroken } from './safeFile'
import {
  askReportBrief,
  assignmentBrief,
  backToDeveloperBrief,
  buildPmTaskPrompt,
  buildTechLeadTaskPrompt,
  jiraPostBrief,
  reviewBrief,
  riskApprovalText,
  syncBaseBrief,
  testerBrief,
  type OfficeTaskAdviser,
  type OfficeTaskAdviserHint,
  type OfficeTaskPromptContext
} from './officeTaskPrompt'
import { lessonsForBrief, similarTasks, similarTasksSection } from './officeSimilar'
import { OFFICE_FLOW_PROMPT_MAX } from '../../shared/officeTypes'
import { prepareWorktree, setupNote, type RepoSetupIo } from './officeRepoSetup'
import { createOfficeTasks } from './officeTasks'
import { createOfficeTools } from './officeTools'
import { computeMetrics } from './officeMetrics'
import { createOfficeRemote, newRemoteToken, type OfficeRemote } from './officeRemote'
import { createQuestionHub } from './questionHub'
import {
  apiRetryDecision,
  apiRetryPrompt,
  API_RETRY_DELAYS_MS,
  HANG_CONTINUE_PROMPT,
  HANG_ESC_SETTLE_MS,
  HANG_QUIET_MS,
  isHung,
  nextAgentErrorState,
  nextStuckAction,
  quotaPauseDue,
  STAGE_LEFT,
  STUCK_NUDGE_MS,
  STUCK_SLOW_CHECKS_MAX,
  adviserToRefresh,
  dayBudgetPauseDue,
  questionReminderBody,
  questionReminderStage,
  stalledWaits,
  stalledWaitText,
  type OpencodeQuotaSeen,
  AUTO_RETRY_BACKOFF_MS,
  pmRoundNeeded,
  pmRoundSignature,
  type AgentErrorState
} from './officeAutoRecovery'
import { recoveryOn } from '../../shared/officeRecovery'
import {
  appendLessons,
  asAcceptance,
  asAnswerInputs,
  asDeveloperAgent,
  asJiraTicketIds,
  asReleaseDays,
  asSubmitOptions,
  asTaskAction,
  asTaskPriority,
  answeredQuestionsForTask,
  assertPromptTyped,
  briefNeedsFile,
  briefPointerText,
  buildAnswersMessage,
  createDefaultIo,
  createOfficeSettingsStore,
  expectsJiraConfirm,
  findDeveloper,
  guessOfficeTaskIntent,
  idleOfficeSessionsToRemove,
  isBareOfficeTesterName,
  isJiraGoQuestion,
  isOpenOfficeTask,
  isQueuedSend,
  isTesterSessionForTask,
  isTrustRefusal,
  isUnreadableAnswer,
  LESSONS_FILE,
  LESSONS_MAX,
  isDefaultIntegrationBranch,
  nextAutoStartBacklogTask,
  officeTasksDueForLifecycleCleanup,
  officeTesterSessionName,
  officeTesterTaskSessionName,
  OFFICE_TRUST_SEND_RETRIES,
  OFFICE_TRUST_SEND_RETRY_MS,
  openQuestionsForTask,
  parseDevelopersFile,
  parseLessons,
  parseTaskTemplates,
  plainError,
  pmRoundPrompt,
  PM_ROUND_MS,
  questionsNotice,
  questionsForTask,
  reportSummary,
  resolvedHubRoot,
  resolvedQuestionPath,
  serializeDevelopersFile,
  serializeTaskTemplates,
  TEMPLATES_MAX,
  testerTestRefLine,
  validateDeveloperConfig,
  type OfficeWiringIo
} from './officeWiringLogic'

export { findDeveloper } from './officeWiringLogic'
export type { OfficeWiringIo } from './officeWiringLogic'

/** A session change pushes its snapshot at most this often; a busy launch storm must not flood the renderer. */
const SNAPSHOT_THROTTLE_MS = 300
/** One model answer must arrive well before this; the Jarvis wait tool then gives up with its own message. */
const ASK_TIMEOUT_SECONDS = 300
/** Mirrors officeConfigFile's repo cap: a 51st repo would be dropped by the next parse, so keep the newest 50 here. */
const OFFICE_REPOS_MAX = 50
/** D104: the banner shows the recent failures; older ones are noise once the person may have read them. */
const ERRORS_MAX = 20
/** D123: a board-wide move (a PM round, an idle removal) belongs to no task; this is the activity file it goes to. */
const OFFICE_BOARD_LOG_ID = 'office'
/** D104: a token shorter than this is hand-edited or broken, so it is replaced like a missing one. */
const REMOTE_TOKEN_MIN = 32
/** A task in one of these states is owned by its developer, so a nudge goes to the person doing the work. */
const DEVELOPER_OWNED_STATUSES: readonly OfficeTaskStatus[] = ['assigned', 'in-progress', 'review']
/** D122: a task in one of these is still being worked on, so a moved base must be merged into its branch. */
const SYNC_BASE_STATUSES: readonly OfficeTaskStatus[] = ['assigned', 'in-progress', 'review']
/** D120: a task still being worked on (a queued developer waits for one of these to finish). */
const ACTIVE_TASK_STATUSES: readonly OfficeTaskStatus[] = [
  'planning',
  'assigned',
  'in-progress',
  'pending-question',
  'review'
]
/** D120: a review diff is meant to be read by a model; past this it is cut so the file cannot grow without end. */
const REVIEW_DIFF_MAX = 2 * 1024 * 1024
/** D107: the git calls at a Cursor launch are tiny; a hung git must not hold the session's start. */
const CURSOR_GIT_TIMEOUT_MS = 10_000

/** Two knowledge builds are for the same folder when the paths differ only in case or a trailing separator. */
function sameFolder(a: string, b: string): boolean {
  const key = (path: string): string => path.trim().replace(/[\\/]+$/, '').toLowerCase()
  return key(a) === key(b)
}

function taskRepos(task: OfficeTask): readonly string[] {
  return task.repoIds ?? (task.repoId === undefined ? [] : [task.repoId])
}

/** D122: tasks in several repos collide when they share one; two repo-less tasks share the Office workspace. */
function sameTaskRepo(first: OfficeTask, second: OfficeTask): boolean {
  const left = taskRepos(first)
  const right = taskRepos(second)
  if (left.length === 0 || right.length === 0) return left.length === right.length
  return left.some((id) => right.includes(id))
}

/**
 * D122: the running tasks that must finish before this scoped task may start. Only the new task needs a declared
 * scope; on the other side an absent scope means unknown files and therefore overlaps everything (officeScope).
 */
export function scopeBlockersFor(task: OfficeTask, tasks: readonly OfficeTask[]): readonly OfficeTask[] {
  if (task.scope === undefined || task.scope.length === 0) return []
  return tasks.filter(
    (other) =>
      other.id !== task.id &&
      other.status !== 'done' &&
      other.status !== 'cancelled' &&
      other.status !== 'backlog' &&
      other.developerSession !== undefined &&
      other.landed === undefined &&
      // A task that is itself waiting is not working yet: two waiting tasks must not block each other forever.
      (other.scopeWait?.length ?? 0) === 0 &&
      sameTaskRepo(task, other) &&
      scopesOverlap(task.scope, other.scope)
  )
}

function scopeWaitNote(blockers: readonly OfficeTask[]): string {
  return `Waits for ${blockers.map((task) => task.title).join(', ')}: their files overlap.`
}

/** D122: the model and effort one new developer or Tester session gets (absent = its usual launch options). */
export interface OfficeSessionOverride {
  readonly model?: string
  readonly effort?: OfficeEffort
}

/**
 * D122: the launch override for a session created for `task`. A route's develop/test step wins over the size rule: its
 * model/effort is used when the step names it; otherwise a task (or its parent) the PM sized 'S' takes the workflow's
 * small-task model/effort. M and L change nothing.
 */
export function sessionOverrideFor(
  task: { readonly size?: OfficeTaskSize },
  parent: { readonly size?: OfficeTaskSize } | undefined,
  route: OfficeFlowRoute | undefined,
  workflow: Pick<OfficeWorkflow, 'smallTaskModel' | 'smallTaskEffort'>,
  role: 'developer' | 'tester',
  agent: OfficeDeveloperAgent = 'claude'
): OfficeSessionOverride {
  const step = route?.steps.find((candidate) => candidate.kind === (role === 'developer' ? 'develop' : 'test'))
  const small = (task.size ?? parent?.size) === 'S'
  // D122: a step that names a model (even '') makes that choice; only a step without one falls back to the size rule.
  const model =
    step?.model !== undefined
      ? step.model.trim()
      : small && agent === 'claude'
        ? (workflow.smallTaskModel?.trim() ?? '')
        : ''
  const effort = step?.effort !== undefined ? step.effort : small ? workflow.smallTaskEffort : undefined
  return {
    ...(model.length > 0 ? { model } : {}),
    ...(effort !== undefined ? { effort } : {})
  }
}

/** D122: how many times, and how far apart, an ask re-reads an adviser whose first turn had not started yet. */
const ASK_START_RETRIES = 6
const ASK_START_RETRY_MS = 5_000

/** D105: how often the Office checks the spend against its caps (the person sees a pause within half a minute). */
const BUDGET_CHECK_MS = 30_000
/** D122: the answer text an unanswered flow approval leaves when its timeout counts as a yes. */
const EXPIRED_APPROVAL_ANSWER = 'No answer within the timeout: Office went on.'
/** D120: how often an open pull request's checks and state are read. */
const PR_POLL_MS = 120_000
/** D120: a push or PR open that hangs must not hold its task; the Changes panel uses the same limit. */
const PR_GIT_TIMEOUT_MS = 60_000
/** How often the stuck watchdog looks for idle owners. */
const STUCK_WATCH_MS = 60_000

/** D105: the release notes folder's date, in local time, so it reads like the notes themselves. */
function localDate(at: number): string {
  const date = new Date(at)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** D107: a Cursor launch is synchronous, so its one git call is too; a failure (no git, no repo) reads as null. */
function runGitSync(cwd: string, args: readonly string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: CURSOR_GIT_TIMEOUT_MS,
      windowsHide: true
    })
  } catch {
    return null
  }
}

/** D109: the state overview lists every status, in the order the board shows them. */
const TASK_STATUSES: readonly OfficeTaskStatus[] = [
  'backlog',
  'planning',
  'assigned',
  'in-progress',
  'pending-question',
  'review',
  'done',
  'cancelled'
]

/** D109: Jarvis returns the release notes; a whole month of reports would bury the rest of its answer. */
const RELEASE_NOTES_TEXT_MAX = 6000

/** D109: settings sections Jarvis merges one level deep instead of replacing whole. */
const SETTINGS_SECTIONS = ['workflow', 'developer', 'budget', 'remoteAnswers'] as const

/** D109: the role fields setRole takes, with the snake_case spellings models tend to write. */
const ROLE_FIELDS: Readonly<Record<string, string>> = {
  title: 'title',
  summary: 'summary',
  systemPrompt: 'systemPrompt',
  system_prompt: 'systemPrompt',
  hubFolder: 'hubFolder',
  hub_folder: 'hubFolder',
  mayAsk: 'mayAsk',
  may_ask: 'mayAsk',
  agent: 'agent',
  model: 'model'
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function onOff(value: boolean): string {
  return value ? 'on' : 'off'
}

/**
 * D109: one settings patch merged into the current file: a top-level key replaces its value, the workflow, developer,
 * budget and remote answers merge one level (a field left out keeps its value), and templates merge per role (null
 * deletes that role's override). The result is only a candidate: saveSettings validates it like the Setup screen does.
 */
function mergeSettingsPatch(
  current: OfficeSettingsFile,
  patch: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...current }
  for (const [key, value] of Object.entries(patch)) {
    if (!isRecord(value)) {
      next[key] = value
      continue
    }
    if ((SETTINGS_SECTIONS as readonly string[]).includes(key)) {
      if (key === 'workflow') next.workflow = { ...current.workflow, ...value }
      else if (key === 'developer') next.developer = { ...current.developer, ...value }
      else if (key === 'budget') next.budget = { ...current.budget, ...value }
      else next.remoteAnswers = { ...current.remoteAnswers, ...value }
      continue
    }
    if (key === 'templates') {
      const templates: Record<string, unknown> = { ...current.templates }
      for (const [role, override] of Object.entries(value)) {
        if (override === null) delete templates[role]
        else templates[role] = override
      }
      next.templates = templates
      continue
    }
    next[key] = value
  }
  return next
}

/** D109: the role field names setRole accepts, refusing a typo instead of silently ignoring it. */
function asRoleFields(fields: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(fields)) {
    const name = ROLE_FIELDS[key]
    if (name === undefined) {
      throw new Error(
        `Unknown role field "${key}": use title, summary, systemPrompt, hubFolder, mayAsk, agent or model.`
      )
    }
    out[name] = value
  }
  return out
}

export interface OfficeWiringDeps {
  readonly userDataDir: string
  readonly store: SessionStore
  readonly controller: Pick<
    SessionController,
    'createSession' | 'reopenSession' | 'wakeSession' | 'resumeInBackground' | 'restartSession' | 'sleepSession'
  >
  readonly getRuntime: (id: string) => RuntimeState | undefined
  readonly runJarvisTool: (name: string, args: Readonly<Record<string, unknown>>) => Promise<string>
  readonly broadcast: (channel: string, ...args: unknown[]) => void
  readonly notify: (title: string, body: string) => void
  /** D102: plays the user's sound for an Office event (questions; reports when enabled). */
  readonly playSound: (event: 'office-question' | 'office-report') => void
  /** D102: adds a git repo to SessionDeck (Code mode's list); an already added repo is returned as is. */
  readonly addRepo: (folder: string) => Promise<{ readonly id: string; readonly name: string; readonly path: string }>
  /** D102: a new branch + worktree of the repo with no session (a developer is started there). */
  readonly createWorktree: (repoId: string, name: string) => Promise<{ readonly worktreeId: string; readonly path: string }>
  /** D103: gives Jarvis an instruction (opens/wakes it; queued behind a running turn). */
  readonly askJarvis: (message: string) => Promise<void>
  /** D104: merges the developer's worktree branch into its base (Code mode's own merge, conflicts undone). */
  readonly mergeWorktree: (worktreeId: string) => Promise<MergeResult>
  /** D105: closes a clean developer's worktree sessions and forgets the worktree; the folder and branch stay. */
  readonly removeWorktree: (worktreeId: string) => void
  /**
   * D145: removes a worktree from SessionDeck and deletes its folder/branch when safe (same guards as D60).
   * Absent = forget-only (tests that do not cover disk delete).
   */
  readonly removeWorktreeFromDisk?: (worktreeId: string) => Promise<{
    readonly folderDeleted: boolean
    readonly branchDeleted: boolean
    readonly note?: string
  }>
  /** D105: closes a clean developer that works without a worktree. */
  readonly closeSession: (id: string) => void
  /** D105: forgets an adviser's session (a fresh conversation starts from the same hub and project memory). */
  readonly removeSession: (id: string) => void
  /** D105: runs the GitHub CLI and resolves with its stdout (rejects when gh fails or is not installed). */
  readonly runGh: (cwd: string, args: readonly string[]) => Promise<string>
  /** D104: the timeline turns of a session, for the cost a task's developers spent on it. */
  readonly turnsOf: (sessionId: string) => readonly TimelineTurn[]
  /**
   * D107: a Cursor developer's launch files are git-ignored synchronously while it starts; absent = the real git. Tests
   * pass a fake so no process runs and every branch is reachable.
   */
  readonly runGit?: (cwd: string, args: readonly string[]) => string | null
  /**
   * D106: the file dialogs Export/Import ask for; absent = Electron's own (created lazily with the IPC handlers, so
   * importing this module never needs Electron). Tests pass fakes.
   */
  readonly dialogs?: {
    readonly chooseSaveFile: (defaultName: string) => Promise<string | null>
    readonly chooseOpenFile: () => Promise<string | null>
  }
  /**
   * D120: opens a task's PR page or brief file. Absent = Electron's own shell (created lazily with the IPC handlers, so
   * importing this module never needs Electron). Tests pass a fake.
   */
  readonly shell?: {
    readonly openExternal: (url: string) => Promise<void>
    readonly openPath: (path: string) => Promise<string>
  }
  /** D143: when a session last printed anything (the hang check); absent = unknown, never hung. */
  readonly lastOutputAt?: (sessionId: string) => number | undefined
  /** D143: epoch ms when Claude's current 5-hour window resets (the usage poll), or null when unknown. */
  readonly claudeResetAt?: () => number | null
  /** D144: OpenCode Go's windows as the usage poll last read them, or null when the app does not poll them. */
  readonly opencodeQuota?: () => OpencodeQuotaSeen | null
  /** D144: the settings a brand-new office starts with (no config.json and no tasks yet); absent = the defaults. */
  readonly newOfficeSettings?: () => OfficeSettingsFile
  readonly onError: (where: string, error: unknown) => void
  readonly appVersion: string
}

export interface OfficeWiring {
  start(): Promise<void>
  launchExtrasFor(session: Session): LaunchExtras
  registerIpc(): void
  snapshot(): Promise<OfficeSnapshot>
  /** The real person sends a task to the Office team (IPC.officeSubmitTask); stored in 'planning', handed to the Tech Lead. */
  submitTask(input: OfficeSubmitTaskInput): Promise<OfficeSnapshot>
  /** D105: a Claude turn was cut off by the usage limit: its task is paused (and an adviser ask says why it failed). */
  onUsageLimit(sessionId: string): void
  /** D105: the 5-hour window reset: every task paused for quota continues, in order. */
  onQuotaReset(): void
  /** D143: a session's turn ended on a temporary failure (overloaded API, 5xx, timeout): the watchdog retries it. */
  onAgentError(sessionId: string, reason: string): void
  /** D103: what Jarvis's office_build_knowledge / office_knowledge_done tools call. */
  readonly knowledge: OfficeKnowledgeApi
  /** D105: what Jarvis's office_submit_task / office_list_tasks / office_task_action / office_*_question tools call. */
  readonly jarvis: OfficeJarvisApi
  stop(): Promise<void>
}

export interface OfficeSubmitTaskInput {
  readonly title: string
  readonly description: string
  /** D102: the office repo the task is about (an id from settings.repoIds). */
  readonly repoId?: string
  /** D106: every office repo the task spans, the repoId above first (the IPC options carry them). */
  readonly repoIds?: readonly string[]
  /** Optional external ticket id (for example SHGHL-1234). */
  readonly ticketId?: string
  /** Optional routing intent for PM/Tech Lead. */
  readonly intent?: 'build' | 'test'
  /** D119: for a test-only task, the branch, tag or commit to test. */
  readonly testRef?: string
  /** D120: the acceptance criteria the Tester checks (passed on to the Tech Lead's brief). */
  readonly acceptance?: readonly string[]
  /** D105: the New task form's extras (backlog, priority, test ref). */
  readonly options?: OfficeSubmitOptions
  /** D121: the route of the person's flow for this task (absent = none picked, the built-in flow). */
  readonly flowRouteId?: string
  /** D122: the route object copied onto the task, and the plan version it came from. */
  readonly flowRoute?: OfficeFlowRoute
  readonly flowVersion?: number
}

/** What handing a task to PM needs; injected so the body is testable without Electron or a real store. */
export interface OfficeSubmitTaskDeps extends OfficeBriefDeps {
  /** Starts (or revives) every adviser; the service reports its own failures, so this only has to resolve. */
  readonly ensureAdvisors: () => Promise<unknown>
  readonly tasks: Pick<OfficeTaskStore, 'create' | 'update'>
}

/** D105: the brief + send + failure note, shared by a new task and a backlog task the person starts. */
export interface OfficeBriefDeps {
  readonly tasks: Pick<OfficeTaskStore, 'update'>
  /** The PM session id, if one exists after advisers were ensured. */
  readonly findPm: () => string | undefined
  /** The brief for a stored task, built from the workflow (handoff targets, reviewer, repo). */
  readonly brief: (task: OfficeTask) => string
  /** D102: sends a step and records it as the task's last step (Retry sends it again). */
  readonly sendStep: (taskId: string, sessionId: string, label: string, text: string) => Promise<void>
}

/**
 * Sends a stored task's brief to PM and records it as the task's last step.
 *
 * A failed send is not hidden: the task keeps a note saying so and the caller (or the person) gets an error, because a
 * task the Tech Lead never saw must not look delivered.
 */
export async function sendBriefToPm(deps: OfficeBriefDeps, task: OfficeTask): Promise<void> {
  const pm = deps.findPm()
  if (pm === undefined) throw new Error('The PM session could not be started.')
  await deps.tasks.update(task.id, { note: 'Sent to PM' })
  try {
    await deps.sendStep(task.id, pm, 'Brief to PM', deps.brief(task))
  } catch (error) {
    await deps.tasks.update(task.id, { note: `Could not reach PM: ${errorMessage(error)}` })
    throw new Error(`Could not send the task to PM: ${errorMessage(error)}`)
  }
}

/**
 * Stores the person's task and hands it to PM.
 *
 * It stays 'planning' (the Tech Lead splits it itself; 'assigned' would mean a developer already owns it) and gets a
 * note so the task log shows where it went.
 */
export async function submitTaskToPm(
  deps: OfficeSubmitTaskDeps,
  input: OfficeSubmitTaskInput
): Promise<OfficeTask> {
  await deps.ensureAdvisors()
  // D106: a task may span several repos; repoId is always the first one (the store keeps the same order).
  const repoIds = input.repoIds ?? (input.repoId !== undefined ? [input.repoId] : [])
  const first = repoIds[0]
  const task = await deps.tasks.create({
    title: input.title,
    description: input.description,
    origin: 'user',
    ...(input.ticketId !== undefined ? { ticketId: input.ticketId } : {}),
    ...(input.intent !== undefined ? { intent: input.intent } : {}),
    ...(input.testRef !== undefined ? { testRef: input.testRef } : {}),
    ...(input.acceptance !== undefined ? { acceptance: input.acceptance } : {}),
    ...(first !== undefined ? { repoId: first } : {}),
    ...(repoIds.length > 1 ? { repoIds } : {}),
    ...(input.flowRouteId !== undefined ? { flowRouteId: input.flowRouteId } : {}),
    ...(input.flowRoute !== undefined ? { flowRoute: input.flowRoute } : {}),
    ...(input.flowVersion !== undefined ? { flowVersion: input.flowVersion } : {})
  })
  await sendBriefToPm(deps, task)
  return task
}

/** Backward-compatible alias kept for tests/importers that still reference the old symbol. */
export const sendBriefToTechLead = sendBriefToPm
/** Backward-compatible alias kept for tests/importers that still reference the old symbol. */
export const submitTaskToTechLead = submitTaskToPm

/** What saving and reading a completion report needs; injected so the file rule is tested without Electron. */
export interface OfficeReportDeps {
  readonly reportsDir: string
  readonly join: (...parts: string[]) => string
  readonly readFile: (path: string) => Promise<string | null>
  readonly writeFile: (path: string, text: string) => Promise<void>
  readonly mkdir: (path: string) => Promise<void>
  readonly tasks: Pick<OfficeTaskStore, 'get' | 'update'>
  readonly now: () => number
  /** Kept for callers; D145 no longer desktop-notifies on a completion report (Question hub only). */
  readonly notify: (title: string, body: string) => void
  /** Kept for callers; D145 no longer plays office-report on save. */
  readonly reportSound: () => boolean
  /** Kept for callers; D145 no longer plays office-report on save. */
  readonly playSound: (event: 'office-report') => void
  /** D119: a test-only PASS with a ticket raises the Jira confirm next. */
  readonly expectsJiraConfirm?: (task: OfficeTask) => boolean
}

/**
 * D102: writes the completion report to reports/<task id>.md and marks it unread on the task (the inbox dot).
 * D145: does not sound or desktop-notify — only the Question hub notifies the person. The summary is what the inbox
 * shows without reading the file; a report that is only headings falls back to the task title so the row is never blank.
 */
export async function saveTaskReport(deps: OfficeReportDeps, taskId: string, markdown: string): Promise<void> {
  const task = await deps.tasks.get(taskId)
  if (task === undefined) throw new Error(`No task with id ${taskId}.`)
  const text = markdown.trim()
  if (text.length === 0) throw new Error('A report needs its text.')
  await deps.mkdir(deps.reportsDir)
  await deps.writeFile(deps.join(deps.reportsDir, `${officeFileId(taskId)}.md`), `${text}\n`)
  await deps.tasks.update(taskId, {
    report: { summary: reportSummary(text) || task.title, at: deps.now(), read: false },
    note: 'Report ready'
  })
}

/** D102: the report's markdown, and the inbox dot goes away. A task without a report says so instead of failing. */
export async function readTaskReport(
  deps: Pick<OfficeReportDeps, 'reportsDir' | 'join' | 'readFile' | 'tasks'>,
  taskId: string
): Promise<string> {
  const text = await deps.readFile(deps.join(deps.reportsDir, `${officeFileId(taskId)}.md`))
  if (text === null) return 'No report for this task.'
  const task = await deps.tasks.get(taskId)
  if (task?.report !== undefined && !task.report.read) {
    await deps.tasks.update(taskId, { report: { ...task.report, read: true } })
  }
  return text
}

export function createOfficeWiring(deps: OfficeWiringDeps, overrides: Partial<OfficeWiringIo> = {}): OfficeWiring {
  const io: OfficeWiringIo = { ...createDefaultIo(deps.appVersion), ...overrides }
  const officeDir = io.join(deps.userDataDir, 'office')
  const tasksPath = io.join(officeDir, 'tasks.json')
  const questionsPath = io.join(officeDir, 'questions.json')
  const developersPath = io.join(officeDir, 'developers.json')
  const knowledgePath = io.join(officeDir, 'knowledge.json')
  const templatesPath = io.join(officeDir, 'templates.json')
  const reportsDir = io.join(officeDir, 'reports')
  const briefsDir = io.join(officeDir, 'briefs')
  const reviewsDir = io.join(officeDir, 'reviews')
  const activityDir = io.join(officeDir, 'activity')
  const releaseNotesDir = io.join(officeDir, 'release-notes')
  const defaultHubRoot = io.join(officeDir, 'hubs')
  const workspaceDir = io.join(officeDir, 'workspace')
  /** D104: the phone page's token, kept so a bookmarked link stays valid across restarts. */
  const remotePath = io.join(officeDir, 'remote.json')
  /** D120: the day-cap override the person gave with Continue, so a restart keeps today's raise. */
  const budgetStatePath = io.join(officeDir, 'budget-state.json')

  /**
   * D122: the model/effort chosen when a developer or Tester was created; an existing session keeps its own. Kept in
   * session-overrides.json so a session resumed after an app restart starts on the same model.
   */
  const sessionOverridesPath = io.join(officeDir, 'session-overrides.json')
  const sessionOverrides = ((): Map<string, OfficeSessionOverride> => {
    const loaded = new Map<string, OfficeSessionOverride>()
    try {
      const text = io.readFileSync(sessionOverridesPath)
      const parsed: unknown = text === null ? null : JSON.parse(text)
      if (!isRecord(parsed)) return loaded
      for (const [id, value] of Object.entries(parsed)) {
        if (!isRecord(value)) continue
        const model = typeof value.model === 'string' && value.model.trim().length > 0 ? value.model.trim() : undefined
        const effort =
          value.effort !== '' && (OFFICE_EFFORTS as readonly unknown[]).includes(value.effort)
            ? (value.effort as OfficeEffort)
            : undefined
        if (model === undefined && effort === undefined) continue
        loaded.set(id, { ...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}) })
      }
    } catch {
      // A broken file only loses the remembered choices: those sessions start on their usual model.
    }
    return loaded
  })()
  const rememberSessionOverride = (sessionId: string, override: OfficeSessionOverride): void => {
    sessionOverrides.set(sessionId, override)
    try {
      io.mkdirSync(officeDir)
      io.writeFileSync(sessionOverridesPath, `${JSON.stringify(Object.fromEntries(sessionOverrides), null, 2)}\n`)
    } catch (error) {
      deps.onError('office session overrides', error)
    }
  }
  /** D122: the override of the session being created now (its id does not exist until createSession returns). */
  let pendingLaunchOverride: { readonly name: string; readonly override: OfficeSessionOverride } | undefined

  const settingsStore = createOfficeSettingsStore({
    officeDir,
    configPath: io.join(officeDir, 'config.json'),
    readFileSync: io.readFileSync,
    writeFile: io.writeFile,
    mkdir: io.mkdir,
    onError: (error) => deps.onError('office settings', error)
  })
  const readSettings = (): OfficeSettingsFile => settingsStore.read()

  // ---- D120: per-task activity log (tool calls, prompts, answers, the app's moves) ---------------------------------
  const activity = createActivityLog({
    dir: activityDir,
    join: io.join,
    mkdir: io.mkdir,
    // The wiring's io reads a missing file as null; the activity log expects undefined.
    readFile: async (path) => (await io.readFile(path)) ?? undefined,
    appendFile: async (path, text) => {
      const existing = await io.readFile(path)
      await io.writeFile(path, `${existing ?? ''}${text}`)
    },
    writeFile: io.writeFile,
    // No task is pruned inside the wiring today; an empty file is the safe equivalent if one ever is.
    remove: (path) => io.writeFile(path, '')
  })

  /** A log line is never worth failing a tool call: a write that fails only reaches the banner. */
  const addActivity = (entry: OfficeActivityEntry): void => {
    void activity.append(entry).catch((error: unknown) => deps.onError('office activity', error))
  }

  /** D120: an app move in the task's story ("Office sent it to the Tester"). */
  const addFlow = (taskId: string, text: string): void => {
    addActivity({ at: io.now(), taskId, actor: 'Office', kind: 'flow', text })
  }

  const template = (role: OfficeRole): ReturnType<typeof resolveTemplate> => {
    const settings = readSettings()
    return resolveTemplate(role, {
      hubRoot: settings.hubRoot,
      questionHubPath: settings.questionHubPath,
      templates: settings.templates,
      customRoles: settings.customRoles
    })
  }

  /** D109: a role's title for Import's change lines (an id the settings no longer know reads as itself). */
  const titleOf = (role: string): string => (isOfficeRole(role) ? template(role).title : role)

  /** D102: the workflow decides which advisers exist; every Office surface lists exactly these, in this order. */
  const advisorRoles = (): readonly OfficeAdvisorRole[] => activeAdvisorRoles(readSettings())

  // ---- repos ------------------------------------------------------------------------------------------------------
  /** Every repo SessionDeck knows (Code mode's list), as the person sees it in the repo pickers. */
  const availableRepos = (): readonly OfficeRepoView[] =>
    (deps.store.get().repos ?? []).map((repo) => ({ id: repo.id, name: repo.name, path: repo.path }))

  /** The office repos: settings.repoIds that still exist, in the settings order (a repo removed from Code drops out). */
  const officeRepos = (): readonly OfficeRepoView[] => {
    const repos = availableRepos()
    return readSettings().repoIds.flatMap((id) => {
      const repo = repos.find((candidate) => candidate.id === id)
      return repo === undefined ? [] : [repo]
    })
  }

  /** D109: a repo by id or case-insensitive name; Jarvis cannot be expected to remember opaque ids. */
  const findOfficeRepo = (reference: string): OfficeRepoView | undefined => {
    const wanted = reference.trim()
    return officeRepos().find(
      (candidate) => candidate.id === wanted || candidate.name.trim().toLowerCase() === wanted.toLowerCase()
    )
  }

  const requireOfficeRepo = (reference: string): OfficeRepoView => {
    const repo = findOfficeRepo(reference)
    if (repo === undefined) throw new Error('That repository is not one of the office repos.')
    return repo
  }

  // ---- D102: per-developer settings (<userData>/office/developers.json) --------------------------------------------
  /** Parsed on every use: a Developer settings save applies to the next launch, not to the next app start. */
  const readDeveloperConfigs = (): ReadonlyMap<string, OfficeDeveloperConfig> => {
    try {
      const text = io.readFileSync(developersPath)
      return text === null ? new Map() : parseDevelopersFile(JSON.parse(text))
    } catch (error) {
      deps.onError('office developers', error)
      return new Map()
    }
  }

  /** Writes are chained, so two quick saves cannot interleave their file writes. */
  let developerWrites: Promise<void> = Promise.resolve()
  const writeDeveloperConfigs = (developers: ReadonlyMap<string, OfficeDeveloperConfig>): Promise<void> => {
    const text = serializeDevelopersFile(developers)
    const run = developerWrites.then(async () => {
      await io.mkdir(officeDir)
      await io.writeFile(developersPath, text)
    })
    developerWrites = run.catch(() => undefined)
    return run
  }

  // ---- D105: saved task templates (<userData>/office/templates.json) ------------------------------------------------
  /** Parsed on every use, like the settings: a template saved now is on the next snapshot. A broken file is empty. */
  const readTemplates = (): readonly OfficeTaskTemplate[] => {
    try {
      const text = io.readFileSync(templatesPath)
      return text === null ? [] : parseTaskTemplates(JSON.parse(text))
    } catch (error) {
      deps.onError('office templates', error)
      return []
    }
  }

  /** Writes are chained, so two quick saves cannot interleave their file writes. */
  let templateWrites: Promise<void> = Promise.resolve()
  const writeTemplates = (templates: readonly OfficeTaskTemplate[]): Promise<void> => {
    const text = serializeTaskTemplates(templates)
    const run = templateWrites.then(async () => {
      await io.mkdir(officeDir)
      await io.writeFile(templatesPath, text)
      // Templates live outside the task store, so nothing else would tell the window about the change.
      pushNow()
    })
    templateWrites = run.catch(() => undefined)
    return run
  }

  /**
   * D106-D108: the Office agent a stored session runs on. A stored value outside the Office agents (or none at all)
   * reads as Claude, so a session saved before D106 still starts as it did.
   */
  const officeAgentOf = (session: { readonly agent?: Session['agent'] }): OfficeDeveloperAgent =>
    session.agent === 'opencode' || session.agent === 'cursor' ? session.agent : 'claude'

  /**
   * D102: how one session starts. A developer gets its own model and extra instructions (its own override, then the
   * Developer settings, then the Office model); an adviser gets its template's model (D108) and may read the office
   * repos. D120: an adviser's template effort rides along too (only Claude takes it). D122: a developer or Tester
   * created for a task may get its route's or its size's model/effort instead.
   */
  const launchOptionsFor = (
    session: { readonly id: string; readonly role: OfficeRole }
  ): OfficeLaunchOptions & { readonly effort: OfficeEffort } => {
    const settings = readSettings()
    const stored = deps.store.get().sessions.find((candidate) => candidate.id === session.id)
    const agent = stored === undefined ? 'claude' : officeAgentOf(stored)
    // D122: the choice made when this session was created; a session that already existed keeps its launch options.
    const creating =
      pendingLaunchOverride !== undefined && stored?.name === pendingLaunchOverride.name
        ? pendingLaunchOverride.override
        : undefined
    const override = creating ?? sessionOverrides.get(session.id)
    if (session.role === 'developer') {
      const own = readDeveloperConfigs().get(session.id)
      // D107: a model name belongs to one agent. The Developer settings' model applies only to developers on that
      // settings' agent, and the Office (Claude) model only to Claude developers; others use their agent's default.
      const defaultAgent = settings.developer.agent ?? 'claude'
      const sharedModel = agent === defaultAgent ? settings.developer.model : ''
      const usual = own?.model || sharedModel || (agent === 'claude' ? settings.model : '')
      return {
        model: override?.model ?? usual,
        extraInstructions: own?.extraInstructions || settings.developer.extraInstructions,
        addDirs: [],
        effort: override?.effort ?? ''
      }
    }
    // D108: the adviser's own model wins; '' means the Office model on Claude and its agent's own default otherwise.
    return {
      model: override?.model ?? (template(session.role).model || (agent === 'claude' ? settings.model : '')),
      extraInstructions: '',
      addDirs: officeRepos().map((repo) => repo.path),
      effort: override?.effort ?? template(session.role).effort ?? ''
    }
  }

  /** The template fields the host's tool guide needs; the role's title and summary are the user's own words. */
  const templateFor = (role: OfficeRole): OfficeRoleBrief => {
    const roleTemplate = template(role)
    return { title: roleTemplate.title, summary: roleTemplate.summary }
  }

  const knowledgeHub = createKnowledgeHub({
    defaultRoot: defaultHubRoot,
    getConfig: () => ({ hubRoot: readSettings().hubRoot }),
    fs: {
      mkdir: (path) => io.mkdir(path),
      readFile: (path) => io.readFile(path),
      writeFile: (path, data) => io.writeFile(path, data),
      readdir: (path) => io.readdir(path)
    },
    join: io.join,
    resolve: io.resolve,
    sep: io.sep,
    onError: (message) => deps.onError('office knowledge hub', message)
  })

  const mkdirFor = (filePath: string): Promise<void> => io.mkdir(dirname(filePath))

  // ---- snapshots and change pushes -------------------------------------------------------------------------------
  let asked = false
  let unsubscribe: (() => void) | null = null
  let pushTimer: ReturnType<typeof setTimeout> | null = null
  /** D104: the Office failures the banner shows, newest first, until the person dismisses them. */
  let errors: readonly OfficeErrorEntry[] = []

  /** The open developers as the cleanup rule sees them (its own settings decide how live they are). */
  const developerSessions = (): readonly { readonly sessionId: string; readonly worktreeId?: string }[] =>
    deps.store
      .get()
      .sessions.filter((session) => session.officeRole === 'developer' && session.closedAt === undefined)
      .map((session) => ({
        sessionId: session.id,
        ...(session.worktreeId !== undefined ? { worktreeId: session.worktreeId } : {})
      }))

  /** One failure reaches the log (onError) and the person's banner, and the screen updates at once. */
  function reportError(where: string, error: unknown): void {
    deps.onError(where, error)
    errors = [{ id: io.newId(), at: io.now(), where, message: errorMessage(error) }, ...errors].slice(0, ERRORS_MAX)
    pushNow()
  }

  /**
   * D122: what is wrong with the saved flow: the warnings from reading config.json leniently (a route that was dropped)
   * followed by one per step naming a switched-off adviser, with the role titles the person sees.
   */
  function flowWarningsFor(settings: OfficeSettingsFile): ReturnType<typeof flowWarnings> {
    let load: ReturnType<typeof flowLoadWarnings> = []
    try {
      const text = io.readFileSync(io.join(officeDir, 'config.json'))
      if (text !== null) load = flowLoadWarnings(JSON.parse(text) as unknown, io.now())
    } catch (error) {
      deps.onError('office flow warnings', error)
    }
    if (settings.flowPlan === undefined) return load
    const titles: Record<string, string> = {}
    const named = [
      ...advisorRoles(),
      ...settings.flowPlan.routes.flatMap((route) =>
        route.steps.flatMap((step) => (step.role === undefined ? [] : [step.role]))
      )
    ]
    for (const role of named) titles[role] = template(role).title
    return [...load, ...flowWarnings(settings.flowPlan, advisorRoles(), titles)]
  }

  async function buildSnapshot(): Promise<OfficeSnapshot> {
    const settings = readSettings()
    const tasks = await officeTasks.list()
    const questions = await questionHub.list()
    const knowledge = await knowledgeStore.list()
    knownTasks = tasks
    return buildOfficeSnapshot({
      sessions: deps.store.get().sessions,
      runtimeOf: deps.getRuntime,
      tasks,
      questions,
      knowledge,
      settings,
      resolvedHubRoot: resolvedHubRoot(settings, defaultHubRoot),
      resolvedQuestionHubPath: resolvedQuestionPath(settings, questionsPath),
      templateTitle: (role) => template(role).title,
      advisorAgent: (role) => template(role).agent,
      advisorRoles: advisorRoles(),
      developerConfigs: readDeveloperConfigs(),
      repos: officeRepos(),
      availableRepos: availableRepos(),
      errors,
      remote: remoteView(),
      lessonsCount: readLessons().length,
      templates: readTemplates(),
      cleanableDeveloperIds: cleanableDevelopers(tasks, developerSessions()),
      turnsOf: deps.turnsOf,
      now: io.now(),
      // D120: the day cap in force today (settings, or the raise Continue gave).
      dayCapUsd: dayCapInForce(),
      // D120: how many developers work now, the cap and how many tasks wait for a slot.
      developerSlots: {
        running: runningDevelopers(),
        max: maxDevelopers(),
        queued: tasks.filter((task) => task.queuedDeveloper !== undefined).length
      },
      // D122: a dropped route or a step naming a switched-off adviser is shown, never silently lost.
      flowWarnings: flowWarningsFor(settings)
    })
  }

  function pushNow(): void {
    // Before the window has asked for the first snapshot nobody is listening; a push would only build JSON for nobody.
    if (!asked) return
    void buildSnapshot()
      .then((snapshot) => deps.broadcast(IPC.evOfficeChanged, snapshot))
      .catch((error: unknown) => deps.onError('office snapshot push', error))
  }

  function schedulePush(): void {
    if (!asked || pushTimer !== null) return
    pushTimer = io.setTimeout(() => {
      pushTimer = null
      pushNow()
    }, SNAPSHOT_THROTTLE_MS)
  }

  // ---- tasks, questions, sessions --------------------------------------------------------------------------------
  let knownTasks: readonly OfficeTask[] = []
  let knownOpenQuestionIds = new Set<string>()

  /** D110: done/cancelled task sessions are parked (sleep), never removed automatically. */
  const sleepTaskSessions = (task: OfficeTask): void => {
    for (const sessionId of [task.developerSession, task.testerSession]) {
      if (sessionId === undefined) continue
      const session = deps.store.get().sessions.find((candidate) => candidate.id === sessionId)
      if (session === undefined) continue
      const runtime = deps.getRuntime(sessionId)
      if (session.closedAt === undefined && runtime?.sleeping !== true) deps.controller.sleepSession(sessionId)
    }
  }

  /**
   * D120: a finished task keeps no brief files: `<officeDir>/briefs/<task file id>-*.md` go and briefPath is cleared.
   * Only the briefs folder is touched, so a hand-edited path elsewhere is never deleted.
   */
  const deleteTaskBriefs = async (task: OfficeTask): Promise<void> => {
    const prefix = `${officeFileId(task.id)}-`
    let names: readonly string[]
    try {
      names = await io.readdir(briefsDir)
    } catch (error) {
      deps.onError('office brief cleanup', error)
      names = []
    }
    for (const name of names) {
      if (!name.startsWith(prefix) || !name.endsWith('.md')) continue
      try {
        await io.removeFile(io.join(briefsDir, name))
      } catch (error) {
        deps.onError('office brief cleanup', error)
      }
    }
    if (task.briefPath !== undefined) {
      try {
        await officeTasks.update(task.id, { briefPath: null })
      } catch (error) {
        deps.onError('office brief cleanup', error)
      }
    }
  }

  const officeTasks = createOfficeTasks({
    getPath: () => tasksPath,
    readFile: (path) => io.readFile(path),
    writeFile: (path, data) => io.writeFile(path, data),
    mkdirFor,
    now: io.now,
    newId: io.newId,
    // D105: a file the office cannot use is copied aside, and the person sees why in the banner.
    backup: (path) => backupBroken(path, io.now()),
    onError: (message) => reportError('Office files', message),
    onChange: (tasks) => {
      const before = new Map(knownTasks.map((task) => [task.id, task]))
      // D120: a finished task frees a developer slot; drain only after knownTasks sees the new status.
      let freedSlot = false
      // D122: a land releases scope waits too, even when the landed task stays open for its report.
      let landed = false
      for (const task of tasks) {
        const prev = before.get(task.id)
        const isTerminal = task.status === 'done' || task.status === 'cancelled'
        const wasTerminal = prev?.status === 'done' || prev?.status === 'cancelled'
        if (isTerminal && !wasTerminal) {
          sleepTaskSessions(task)
          // D120: a finished task's long-brief files are deleted and its briefPath cleared (one place every close passes).
          void deleteTaskBriefs(task).catch((error: unknown) =>
            deps.onError('office brief cleanup', error)
          )
          freedSlot = true
        }
        if (prev?.landed === undefined && task.landed !== undefined) landed = true
        // D119: done work that still sits in a developer worktree needs a merge; say it once, at the transition.
        if (task.status === 'done' && prev?.status !== 'done' && task.landed === undefined) {
          const session = deps.store
            .get()
            .sessions.find((candidate) => candidate.id === task.developerSession)
          if (session?.worktreeId !== undefined) deps.notify('Office: merge needed', task.title)
        }
      }
      knownTasks = tasks
      pushNow()
      if (freedSlot || landed) {
        void drainDeveloperQueue().catch((error: unknown) => deps.onError('office developer queue', error))
      }
      // D145: when the board has no open work, start the next backlog task (one at a time).
      void maybeAutoStartBacklog().catch((error: unknown) => deps.onError('office auto-start backlog', error))
    }
  })

  /** D103: the record of the knowledge builds, one file; every change is pushed to the window like a task change. */
  const knowledgeStore = createKnowledgeStore({
    getPath: () => knowledgePath,
    readFile: (path) => io.readFile(path),
    writeFile: (path, data) => io.writeFile(path, data),
    mkdirFor,
    now: io.now,
    // D105: the same safe-file rule as the task store.
    backup: (path) => backupBroken(path, io.now()),
    onError: (message) => reportError('Office files', message),
    onChange: () => pushNow()
  })

  const questionHub = createQuestionHub({
    getPath: () => resolvedQuestionPath(readSettings(), questionsPath),
    readFile: (path) => io.readFile(path),
    writeFile: (path, data) => io.writeFile(path, data),
    mkdirFor,
    now: io.now,
    newId: io.newId,
    backup: (path) => backupBroken(path, io.now()),
    onError: (message) => reportError('Office files', message),
    onChange: (questions) => {
      // D102: a raise cannot be wrapped (the tools own that call), so a question id we did not see open is the new one.
      // ONE notice and one sound per change, even when the Tech Lead raised a whole batch: a card is one event.
      const open = questions.filter((question) => question.status === 'open')
      const fresh = open.filter((question) => !knownOpenQuestionIds.has(question.id))
      // D119: the Jira-go confirm of a test-only PASS is the one notice for that PASS ("Test passed: one answer needed").
      const freshJira: OfficeQuestion[] = []
      const freshOther = fresh.filter((question) => {
        const task = knownTasks.find((candidate) => candidate.id === question.task)
        if (task !== undefined && isJiraGoQuestion(question, task)) {
          freshJira.push(question)
          return false
        }
        return true
      })
      if (freshOther.length > 0) {
        const notice = questionsNotice(freshOther)
        deps.notify(notice.title, notice.body)
        deps.playSound('office-question')
      }
      for (const question of freshJira) {
        deps.notify('Test passed: one answer needed', question.text)
        deps.playSound('office-question')
      }
      knownOpenQuestionIds = new Set(open.map((question) => question.id))
      pushNow()
    }
  })

  /** D122: a developer created from the queue has no task id in its name; keep its task until its session starts. */
  const pendingCreateTasks = new Map<string, OfficeTask>()

  /** D122: the task a new developer or Tester session is created for (its name carries the task or the queue recorded it). */
  const taskForNewSession = (role: OfficeRole, name: string): OfficeTask | undefined => {
    const key = name.trim()
    const queued = pendingCreateTasks.get(key)
    if (queued !== undefined) {
      pendingCreateTasks.delete(key)
      return queued
    }
    if (role === 'tester') return knownTasks.find((task) => isTesterSessionForTask(name, task))
    if (role !== 'developer') return undefined
    return knownTasks.find((task) => key.endsWith(`· ${task.id}`))
  }

  /** D122: the model/effort a new session for this task should start with (undefined when its usual ones apply). */
  const overrideForNewSession = (
    role: OfficeRole,
    name: string,
    agent: OfficeDeveloperAgent
  ): OfficeSessionOverride | undefined => {
    if (role !== 'developer' && role !== 'tester') return undefined
    const task = taskForNewSession(role, name)
    if (task === undefined) return undefined
    const parent = task.parentId === undefined ? undefined : knownTasks.find((candidate) => candidate.id === task.parentId)
    return sessionOverrideFor(task, parent, flowRouteFor(task, knownTasks), readSettings().workflow, role, agent)
  }

  const sessionsApi: OfficeSessionsApi = {
    findAdvisor(role: OfficeAdvisorRole) {
      const matches = deps.store.get().sessions.filter((session) => session.officeRole === role)
      const found = matches.find((session) => session.closedAt === undefined) ?? matches[0]
      return found === undefined
        ? undefined
        : {
            id: found.id,
            name: found.name,
            state: officeStateText(found, deps.getRuntime(found.id)),
            agent: officeAgentOf(found)
          }
    },
    createSession(input) {
      // D118: never launch a bare "Tester" — only "Tester · <ticket|taskId>".
      if (input.role === 'tester' && isBareOfficeTesterName(input.name)) {
        throw new Error(
          `Office refuses a bare Tester session name "${input.name}"; use ${officeTesterSessionName('<ticket>')}.`
        )
      }
      // D107: the small-task model is a Claude model name, so only a Claude session takes it.
      const newAgent =
        input.agent ?? (input.role === 'developer' ? readSettings().developer.agent ?? 'claude' : template(input.role).agent)
      const newOverride = overrideForNewSession(input.role, input.name, newAgent ?? 'claude')
      const previousLaunchOverride = pendingLaunchOverride
      pendingLaunchOverride =
        newOverride === undefined ? undefined : { name: input.name, override: newOverride }
      let created: Session
      try {
        created = deps.controller.createSession({
          cwd: input.cwd,
          name: input.name,
          // D106: a developer runs on the agent it was asked for, else the Developer settings' agent; D108: an adviser
          // runs on the agent its template asks for.
          agent:
            input.agent ??
            (input.role === 'developer' ? readSettings().developer.agent ?? 'claude' : template(input.role).agent),
          officeRole: input.role,
          ...(input.worktreeId !== undefined ? { worktreeId: input.worktreeId } : {})
        })
      } finally {
        pendingLaunchOverride = previousLaunchOverride
      }
      // D122: remember the choice for this session (a later wake/resume keeps the model it was created with).
      if (newOverride !== undefined) rememberSessionOverride(created.id, newOverride)
      return {
        id: created.id,
        name: created.name,
        state: officeStateText(created, deps.getRuntime(created.id)),
        agent: officeAgentOf(created)
      }
    },
    revive(id) {
      const session = deps.store.get().sessions.find((candidate) => candidate.id === id)
      if (session === undefined) return
      const runtime = deps.getRuntime(id)
      if (session.closedAt !== undefined) deps.controller.reopenSession(id)
      else if (runtime?.sleeping === true) deps.controller.wakeSession(id)
      else if (runtime === undefined || runtime.run !== 'running') deps.controller.resumeInBackground(id)
    },
    remove(id) {
      deps.removeSession(id)
    },
    developers() {
      return deps.store
        .get()
        .sessions.filter((session) => session.officeRole === 'developer' && session.closedAt === undefined)
        .map((session) => {
          const taskId = activeTaskIdFor(knownTasks, session.id)
          return {
            sessionId: session.id,
            name: session.name,
            state: officeStateText(session, deps.getRuntime(session.id)),
            ...(taskId !== undefined ? { taskId } : {})
          }
        })
    }
  }

  /** send_prompt's refusal names the session itself; an id the store no longer knows must still read sensibly. */
  const sessionNameOf = (sessionId: string): string =>
    deps.store.get().sessions.find((session) => session.id === sessionId)?.name ?? sessionId

  /**
   * D120: one Office tool call in its task's activity. The caller is known here (the host passes it per call), so a
   * developer reads by its name and an adviser by its title; without either the tool name still says who acted.
   */
  const logTool = (caller: OfficeCaller, tool: string, detail: string, taskId?: string): void => {
    if (taskId === undefined || taskId.trim().length === 0) return
    const actor = caller.role === 'developer' ? sessionNameOf(caller.sessionId) : template(caller.role).title
    addActivity({ at: io.now(), taskId, actor, kind: 'tool', text: `${tool}: ${detail}` })
  }

  /**
   * D101: a freshly launched Office session may still show Claude's folder-trust menu when the first brief lands.
   * Auto-trust answers it; retry like Jarvis schedules so handoff does not fail the race.
   */
  const sendPromptResistingTrust = async (sessionId: string, text: string): Promise<string> => {
    let result = await deps.runJarvisTool('send_prompt', { session: sessionId, text, when: 'auto' })
    for (let attempt = 0; attempt < OFFICE_TRUST_SEND_RETRIES && isTrustRefusal(result); attempt += 1) {
      // D101 auto-trust answers Down+Enter on its own; wait for that (and for the menu to leave rawOutput).
      await new Promise<void>((resolve) => setTimeout(resolve, OFFICE_TRUST_SEND_RETRY_MS))
      result = await deps.runJarvisTool('send_prompt', { session: sessionId, text, when: 'auto' })
    }
    return result
  }

  /**
   * D119: send_prompt refuses a prompt over 4000 characters, so a long brief is written under briefs/ and the session
   * gets the file's path plus the brief's first line. Returns send_prompt's own result text.
   */
  const sendOfficeText = async (
    fileKey: string,
    sessionId: string,
    text: string,
    briefTaskId?: string
  ): Promise<string> => {
    let payload = text
    if (briefNeedsFile(text)) {
      const path = io.join(briefsDir, `${officeFileId(fileKey)}-${io.now()}.md`)
      await io.mkdir(briefsDir)
      await io.writeFile(path, text.endsWith('\n') ? text : `${text}\n`)
      // D120: the drawer's "Open brief" needs the newest file a task's long prompt was written to.
      if (briefTaskId !== undefined) await officeTasks.update(briefTaskId, { briefPath: path })
      payload = briefPointerText(path, text)
    }
    const result = await sendPromptResistingTrust(sessionId, payload)
    assertPromptTyped(sessionNameOf(sessionId), result)
    return result
  }

  /**
   * D120: a setup note that has no task yet waits for the first prompt of that session (office_assign_developer
   * creates the developer before it knows which task the brief belongs to).
   */
  const pendingSetupNotes = new Map<string, string>()

  /** D122: an assignment held for overlapping files keeps its instructions until the scope clears. */
  const pendingScopeAssignments = new Map<
    string,
    { readonly sessionId: string; readonly label: string; readonly text: string }
  >()

  const markScopeWait = async (task: OfficeTask, blockers: readonly OfficeTask[]): Promise<void> => {
    const ids = blockers.map((blocker) => blocker.id)
    const current = task.scopeWait ?? []
    if (current.length === ids.length && current.every((id, index) => id === ids[index])) return
    const note = scopeWaitNote(blockers)
    await officeTasks.update(task.id, { scopeWait: ids, note })
    addFlow(task.id, note)
  }

  /** D102: the one path for "send a prompt for a task"; what it typed becomes the task's last step (Retry). */
  const sendStep = async (taskId: string, sessionId: string, label: string, text: string): Promise<void> => {
    if (label.startsWith('Assignment to ')) {
      const task = await officeTasks.get(taskId)
      if (task?.scope !== undefined && task.scope.length > 0) {
        const blockers = scopeBlockersFor(task, await officeTasks.list())
        if (blockers.length > 0) {
          // D122: office_assign has already recorded its session here. Keep it idle and resume this exact brief later.
          pendingScopeAssignments.set(taskId, { sessionId, label, text })
          await markScopeWait(task, blockers)
          return
        }
      }
      pendingScopeAssignments.delete(taskId)
      if (task !== undefined && (task.scopeWait?.length ?? 0) > 0) {
        await officeTasks.update(taskId, { scopeWait: null })
      }
    }
    // D120: a worktree setup finished before this first prompt: record it on the task before the work starts.
    const pendingSetup = pendingSetupNotes.get(sessionId)
    if (pendingSetup !== undefined) {
      pendingSetupNotes.delete(sessionId)
      try {
        await officeTasks.update(taskId, { note: pendingSetup })
        addActivity({ at: io.now(), taskId, actor: 'Office', kind: 'flow', text: pendingSetup })
      } catch (error) {
        deps.onError('office worktree setup note', error)
      }
    }
    await sendOfficeText(taskId, sessionId, text, taskId)
    // D119: even when only the pointer was typed, the FULL brief is the step Retry must resend (through a file again).
    await officeTasks.update(taskId, { lastStep: { sessionId, label, prompt: text, at: io.now() } })
    // D120: the task's activity shows every prompt the office typed, and into which session.
    addActivity({
      at: io.now(),
      taskId,
      actor: 'Office',
      kind: 'prompt',
      text: `${label} → ${sessionNameOf(sessionId)}`
    })
  }

  /** Where an adviser session starts; non-Claude advisers get their own workspace folder for local tool/rule files. */
  const officeAdvisorCwd = (role?: OfficeAdvisorRole): string => {
    if (role === undefined) return workspaceDir
    const roleTemplate = template(role)
    if (roleTemplate.agent === 'claude') return workspaceDir
    const folder = io.join(workspaceDir, roleTemplate.hubFolder)
    try {
      io.mkdirSync(folder)
    } catch (error) {
      deps.onError('office adviser folder', error)
    }
    return folder
  }

  const service = createOfficeService({
    getConfig: () => {
      const settings = readSettings()
      return {
        hubRoot: settings.hubRoot,
        questionHubPath: settings.questionHubPath,
        templates: settings.templates,
        customRoles: settings.customRoles
      }
    },
    template,
    ensureHub: (role) => knowledgeHub.ensure(template(role).hubFolder),
    sessions: sessionsApi,
    // D108: a non-Claude adviser (Cursor's .cursor/mcp.json, OpenCode's instructions) keeps its files in its own folder
    // under the workspace, so that folder must exist before its session starts. Developers without a repo keep the root.
    advisorCwd: officeAdvisorCwd,
    advisorRoles,
    createWorktree: deps.createWorktree,
    // D102: the folder of the worktree a developer was started in (Code mode's own record).
    worktreePath: (worktreeId) => deps.store.get().worktrees?.find((worktree) => worktree.id === worktreeId)?.path,
    onError: (message) => reportError('Start team', message)
  })

  // ---- D102: completion reports -----------------------------------------------------------------------------------
  const reportDeps: OfficeReportDeps = {
    reportsDir,
    join: io.join,
    readFile: io.readFile,
    writeFile: io.writeFile,
    mkdir: io.mkdir,
    tasks: officeTasks,
    now: io.now,
    notify: deps.notify,
    reportSound: () => readSettings().reportSound,
    playSound: deps.playSound,
    // D119: a test-only PASS with a ticket is followed by the Jira confirm; the person gets that one notice instead.
    expectsJiraConfirm: (task) => expectsJiraConfirm(task)
  }

  const saveReport = (taskId: string, markdown: string): Promise<void> => saveTaskReport(reportDeps, taskId, markdown)

  const readReport = (taskId: string): Promise<string> => readTaskReport(reportDeps, taskId)

  // ---- D104: the project memory (lessons of finished tasks) --------------------------------------------------------
  /** The memory file sits in the Tech Lead's hub; the hub folder is created when the first lesson is written. */
  const lessonsPath = async (): Promise<string> =>
    io.join(await knowledgeHub.ensure(template('techlead').hubFolder), LESSONS_FILE)

  /** A sync read: the brief and the snapshot both need it whole, and the file stays small (newest 200 lines). */
  const readLessons = (): readonly string[] => {
    try {
      return parseLessons(
        io.readFileSync(io.join(knowledgeHub.hubPath(template('techlead').hubFolder), LESSONS_FILE))
      )
    } catch (error) {
      deps.onError('office project memory', error)
      return []
    }
  }

  /** Writes are chained, so two tasks closed at once cannot lose each other's lessons. */
  let lessonWrites: Promise<void> = Promise.resolve()

  const saveLessons = (taskId: string, lessons: readonly string[]): Promise<void> => {
    const run = lessonWrites.then(async () => {
      const task = await officeTasks.get(taskId)
      // The tag names the repo the task worked on, so a lesson reads as "about this project" or "general".
      const repoName =
        task?.repoId === undefined ? undefined : availableRepos().find((repo) => repo.id === task.repoId)?.name
      const date = new Date(io.now()).toISOString().slice(0, 10)
      const lines = lessons.map((lesson) => `${date} [${repoName ?? 'general'}] ${lesson}`)
      const path = await lessonsPath()
      const text = appendLessons(await io.readFile(path), lines, LESSONS_MAX)
      await io.mkdir(dirname(path))
      await io.writeFile(path, text)
    })
    lessonWrites = run.then(() => undefined, () => undefined)
    return run
  }

  // ---- D104: the phone answers page --------------------------------------------------------------------------------
  let remote: OfficeRemote | null = null
  /** The port the page listens on; 0 = not running (view().enabled stays the truth after a failed start). */
  let remotePort = 0

  /** The link's token: read from office/remote.json, made and kept there when it is missing or broken. */
  const readRemoteToken = (): string => {
    let text: string | null = null
    try {
      text = io.readFileSync(remotePath)
    } catch (error) {
      deps.onError('office phone token', error)
    }
    if (text !== null) {
      try {
        const parsed: unknown = JSON.parse(text)
        if (isRecord(parsed) && typeof parsed.token === 'string' && parsed.token.trim().length >= REMOTE_TOKEN_MIN) {
          return parsed.token.trim()
        }
      } catch {
        // Broken JSON is treated like a missing token: the new one below keeps the page working.
      }
    }
    const token = newRemoteToken(io.randomBytes)
    try {
      io.mkdirSync(officeDir)
      io.writeFileSync(remotePath, `${JSON.stringify({ token }, null, 2)}\n`)
    } catch (error) {
      // The page still works for this run; the next start makes a token again.
      deps.onError('office phone token', error)
    }
    return token
  }

  const officeRemote = (): OfficeRemote => {
    if (remote === null) {
      remote = createOfficeRemote({
        listOpen: async () => (await questionHub.list()).filter((question) => question.status === 'open'),
        answer: applyAnswers,
        taskTitle: (taskId) => knownTasks.find((task) => task.id === taskId)?.title,
        token: readRemoteToken(),
        addresses: io.lanAddresses,
        createServer: io.createRemoteServer,
        onError: (message) => reportError('Phone answers', message)
      })
    }
    return remote
  }

  const remoteView = (): OfficeRemoteView => (remote === null ? { enabled: false, urls: [] } : remote.view())

  /** The page follows the settings: start on its port, restart for a new port, stop when it is switched off. */
  const reconcileRemote = async (): Promise<void> => {
    const wanted = readSettings().remoteAnswers
    if (!wanted.enabled) {
      remotePort = 0
      if (remote !== null) await remote.stop()
      return
    }
    const current = officeRemote()
    if (remotePort === wanted.port && current.view().enabled) return
    await current.stop()
    try {
      await current.start(wanted.port)
      remotePort = wanted.port
    } catch {
      // officeRemote already reported it through its onError (one banner line, not two).
      remotePort = 0
    }
  }

  /**
   * D109: the one save path for settings. The Setup screen and Jarvis both write through here, so the validation, the
   * phone page and the window's refresh can never drift apart.
   */
  const saveSettings = async (next: unknown): Promise<OfficeSettingsFile> => {
    const settings = validateOfficeSettings(next)
    await settingsStore.write(settings)
    // D104: the phone page follows its own switch, so a save applies without an app restart.
    await reconcileRemote()
    // D106: every other window and listener hears about a settings save too (Import applies through here).
    pushNow()
    return settings
  }

  // ---- D120: Jira, worktree setup and the long-brief records ------------------------------------------
  /** D120: Jira features are on only when the person wrote a guide (trimmed). */
  const jiraGuide = (): string => (readSettings().jiraGuide ?? '').trim()
  const jiraEnabled = (): boolean => jiraGuide().length > 0

  /** D120: the guide is shown in every PM / Tester / Tech Lead brief of a ticket task while Jira is on. */
  const jiraSectionFor = (task: { readonly ticketId?: string }): string => {
    const guide = jiraGuide()
    const ticket = task.ticketId?.trim() ?? ''
    if (guide.length === 0 || ticket.length === 0) return ''
    return `Jira guide from the person:\n${guide}`
  }

  const withJiraGuide = <T extends string>(text: T, task: { readonly ticketId?: string }): string => {
    const section = jiraSectionFor(task)
    return section.length === 0 ? text : `${text}\n\n${section}`
  }

  /** D120: the real worktree setup surface, built from the wiring's injected io so tests never run a command. */
  const repoSetupIo: RepoSetupIo = {
    // D120: io.exists answers for folders only; the files to copy need a file check.
    exists: (path) => io.fileExists(path),
    copyFile: (from, to) => io.copyFile(from, to),
    mkdir: (path) => io.mkdir(path),
    join: io.join,
    dirname,
    run: (command, cwd, timeoutMs) => io.runCommand(command, cwd, timeoutMs)
  }

  /**
   * D120: copies the repo's untracked files and runs its setup command in a freshly created worktree. A failure is a
   * note on the task (or the session's next brief), never a stopped assignment.
   */
  const runWorktreeSetup = async (
    repoId: string | undefined,
    worktreePath: string | undefined,
    sessionId: string | undefined,
    taskId?: string
  ): Promise<void> => {
    if (repoId === undefined || worktreePath === undefined) return
    const commands = readSettings().repoCommands?.[repoId]
    if (commands === undefined) return
    if (commands.setup.trim().length === 0 && commands.copyFiles.length === 0) return
    const repoPath = availableRepos().find((repo) => repo.id === repoId)?.path
    if (repoPath === undefined) return
    let note: string
    try {
      const result = await prepareWorktree({ repoPath, worktreePath, commands }, repoSetupIo)
      note = setupNote(result)
      // A non-zero exit is still a note: the work goes on, the person sees what setup did.
      if (note.length > 0 && result.setup !== undefined && result.setup.code !== 0) {
        note = `${note} (setup failed; the work continues)`
      }
    } catch (error) {
      note = `Worktree setup failed: ${errorMessage(error)} (the work continues)`
    }
    if (note.length === 0) return
    if (taskId !== undefined) {
      try {
        await officeTasks.update(taskId, { note })
      } catch (error) {
        deps.onError('office worktree setup note', error)
      }
      addActivity({ at: io.now(), taskId, actor: 'Office', kind: 'flow', text: note })
      return
    }
    if (sessionId !== undefined) pendingSetupNotes.set(sessionId, note)
  }

  /**
   * D120: creates a developer and, when Office made a new worktree for it, runs the repo's setup before any prompt is
   * sent. The note waits for the task (assign_developer creates the developer before it knows the task).
   * D122: `task` is the work the developer is being created for, so its size or route can pick the model and effort.
   */
  const createDeveloperWithSetup = async (
    input: OfficeCreateDeveloperInput,
    task?: OfficeTask
  ): Promise<OfficeSessionInfo> => {
    const key = input.name.trim()
    if (task !== undefined) pendingCreateTasks.set(key, task)
    try {
      const created = await service.createDeveloper(input)
      if (input.repoId !== undefined) {
        const session = deps.store.get().sessions.find((candidate) => candidate.id === created.id)
        await runWorktreeSetup(input.repoId, session?.cwd, created.id)
      }
      return created
    } finally {
      pendingCreateTasks.delete(key)
    }
  }

  /**
   * D121: the plan the person saved (absent = the built-in flow), the route a task follows (its own route, else its
   * parent's; a route id the current plan no longer has means the built-in flow) and the route id a new task gets.
   */
  const flowPlan = (): OfficeFlowPlan | undefined => readSettings().flowPlan

  const flowRouteFor = (task: OfficeTask, tasks: readonly OfficeTask[]): OfficeFlowRoute | undefined => {
    // D122: the route copied at submit wins (recompiling the flow never changes a running task); an older task without
    // a copy falls back to looking its id up in the current plan (its parent's id when it has none).
    if (task.flowRoute !== undefined) return task.flowRoute
    const parent = task.parentId === undefined ? undefined : tasks.find((candidate) => candidate.id === task.parentId)
    if (parent?.flowRoute !== undefined) return parent.flowRoute
    const plan = flowPlan()
    if (plan === undefined) return undefined
    const id = task.flowRouteId ?? parent?.flowRouteId
    return id === undefined ? undefined : plan.routes.find((route) => route.id === id)
  }

  // D122: the engine and the drawer share one rule for the current step (officeFlowPlan.currentStepIndex).
  const flowStepOf = (route: OfficeFlowRoute, task: OfficeTask): number => currentStepIndex(route, task.flowStep)

  /** D121: the route a new task gets at submit (absent = the built-in flow for it). */
  const flowRouteForNewTask = (task: {
    readonly title: string
    readonly description: string
    readonly intent?: OfficeTaskIntent
  }): OfficeFlowRoute | undefined => pickRoute(flowPlan(), task)

  /** D122: the plan version a new task's route came from (1 for an older plan without one). */
  const flowVersionForNewTask = (): number | undefined => {
    const plan = flowPlan()
    return plan === undefined ? undefined : plan.version ?? 1
  }

  /** D121: the route written into the PM/Tech Lead briefs ("Feature: BA advises → ... → Report" + its notes). */
  const flowBriefFields = (
    task: OfficeTask,
    tasks: readonly OfficeTask[] = knownTasks
  ): { readonly flowName?: string; readonly flowText?: string } => {
    const route = flowRouteFor(task, tasks)
    if (route === undefined) return {}
    const titleOf = (role: string): string => (isOfficeRole(role) ? template(role).title : role)
    const notes = route.steps.flatMap((step) =>
      step.note === undefined || step.note.trim().length === 0 ? [] : [`${describeStep(step, titleOf)}: ${step.note.trim()}`]
    )
    const described = describeRoute(route, titleOf)
    return { flowName: route.name, flowText: notes.length > 0 ? `${described}\nNotes: ${notes.join('; ')}` : described }
  }

  /**
   * D103: "Tech Lead decides". Every active adviser (except the Tech Lead itself) is a possible consult, with the
   * keywords that point at it; the workflow's intake list is only the "always consult" set, which is empty by default.
   */
  const promptContextFor = (task: OfficeTask): OfficeTaskPromptContext => {    const settings = readSettings()
    const active = activeAdvisorRoles(settings)
    const named = (role: OfficeAdvisorRole): OfficeTaskAdviser => ({ role, title: template(role).title })
    const adviser = (role: OfficeAdvisorRole): OfficeTaskAdviserHint => {
      const roleTemplate = template(role)
      const keywords = settings.workflow.routing.filter((rule) => rule.role === role).flatMap((rule) => rule.keywords)
      return { role, title: roleTemplate.title, summary: roleTemplate.summary, keywords }
    }
    const advisers = active.filter((role) => role !== 'techlead' && role !== 'pm').map(adviser)
    const alwaysConsult = settings.workflow.intake.filter((role) => active.includes(role)).map(named)
    const testerActive = active.includes('tester')
    const reviewerRole = settings.workflow.reviewer
    const reviewer = reviewerRole !== '' && active.includes(reviewerRole) ? named(reviewerRole) : undefined
    // D106: the repos in the person's order (repoIds, or the one repoId), skipping an id Code mode no longer has.
    const repos = officeRepos()
    const repoIds = task.repoIds ?? (task.repoId !== undefined ? [task.repoId] : [])
    const taskRepos = repoIds.flatMap((id) => {
      const match = repos.find((candidate) => candidate.id === id)
      return match === undefined ? [] : [match]
    })
    // D120: the finished tasks whose reports the Tech Lead should read before planning this one.
    const similar = similarTasksSection(
      similarTasks(
        { id: task.id, title: task.title, description: task.description },
        knownTasks.map((candidate) => ({
          id: candidate.id,
          title: candidate.title,
          description: candidate.description,
          status: candidate.status,
          ...(candidate.report?.summary !== undefined ? { reportSummary: candidate.report.summary } : {})
        }))
      )
    )
    // D122: the PM may have sized the task itself or its parent; the Tech Lead's brief carries it (S skips advisers).
    const parent = task.parentId === undefined ? undefined : knownTasks.find((candidate) => candidate.id === task.parentId)
    const size = task.size ?? parent?.size
    return {
      ...(task.intent !== undefined ? { intent: task.intent } : {}),
      advisers,
      alwaysConsult,
      // A switched-off Tester cannot pass anything, so its gate is off with it (same rule as the Office tools).
      testBeforeDone: settings.workflow.testBeforeDone && testerActive,
      testerActive,
      ...(reviewer !== undefined ? { reviewer } : {}),
      repos: taskRepos,
      // D104/D144: only the newest lessons of this task's repos that share a word with it (at most 8).
      lessons: lessonsForBrief(
        readLessons(),
        task,
        taskRepos.map((repo) => repo.name)
      ),
      approvePlan: settings.workflow.approvePlan,
      // D106: the person's own flow ('' = the built-in prompt).
      workflowPrompt: settings.workflowPrompt,
      ...(task.acceptance !== undefined && task.acceptance.length > 0 ? { acceptance: task.acceptance } : {}),
      ...(similar.length > 0 ? { similar } : {}),
      // D120: absent = on, so an old config keeps the app's own moves.
      autoFlow: settings.workflow.autoFlow !== false,
      maxParallelDevelopers: settings.workflow.maxParallelDevelopers ?? 0,
      // D122: the PM's size for this task (or its parent).
      ...(size !== undefined ? { size } : {}),
      // D121: the person's route of this task (its own or its parent's), when one applies.
      ...flowBriefFields(task)
    }
  }

  /** The brief + send path for a stored task, shared by a new task, a started backlog task and a reopened one. */
  const briefDeps: OfficeBriefDeps = {
    tasks: officeTasks,
    findPm: () => sessionsApi.findAdvisor('pm')?.id,
    // D120: a ticket task's PM brief carries the person's Jira guide while Jira is on.
    brief: (task) => withJiraGuide(buildPmTaskPrompt(task, promptContextFor(task)), task),
    sendStep
  }

  /**
   * Builds the brief typed into a Tester who owns a test-only task (folder + expected outcome).
   */
  const buildTesterOwnedBrief = (
    task: OfficeTask,
    folder: string | undefined,
    expected: string,
    constraints: string
  ): string => {
    const commands = task.repoId === undefined ? undefined : readSettings().repoCommands?.[task.repoId]
    const criteria = (task.acceptance ?? []).map((criterion) => criterion.trim()).filter((criterion) => criterion.length > 0)
    const attempt = task.attempt ?? 0
    const lines = [
      `[Office] Test-only task ${task.id}: ${task.title}`,
      '',
      task.description,
      '',
      `Ticket: ${task.ticketId ?? 'none'}`,
      testerTestRefLine(task.testRef),
      `Expected: ${expected.trim()}`,
      constraints.trim().length > 0 ? `Constraints: ${constraints.trim()}` : undefined,
      folder !== undefined ? `Work folder: ${folder}` : 'Work folder: Office tester workspace (no repo was set on the task).',
      ...(criteria.length > 0
        ? ['', 'Acceptance criteria (check every one, in order; the index is 0-based):', ...criteria.map((criterion, index) => `${index}. ${criterion}`)]
        : []),
      // D120: the repo's own commands and the dispatch number, exactly as the flow's Tester brief carries them.
      commands !== undefined && commands.test.trim().length > 0 ? `Run: ${commands.test.trim()}` : undefined,
      commands !== undefined && commands.build.trim().length > 0 ? `Run: ${commands.build.trim()}` : undefined,
      attempt > 0 ? `This is attempt ${attempt}; pass attempt ${attempt} to office_report.` : undefined,
      '',
      'You own this test-only task. No developer hop is required.',
      'Find how the project runs its tests, run the relevant ones (and the full suite/build when the change is broad), check every acceptance criterion.',
      'Report progress with office_report; finish with office_test_report (pass or fail) and the evidence.',
      'Do not edit product code or commit.',
      'office_test_report on this task fills the Reports inbox; PASS with a ticket auto-raises a Question-hub confirm for posting the Jira QA comment — never invent "needs explicit go" in chat.',
      'When the hub answers yes to that Jira confirm, post with your QA Jira recipes; when no, leave it unposted and wait for close.',
      'Ask BA (ambiguous ACs) or Tech Lead (how-to-test, env, routing) with office_ask first (pass task_id).',
      'Only if they cannot answer — or for true person-only decisions (Jira go, personal secrets, final close-as-not-testable after advisers agree) — call office_raise_question; say in context who you asked.',
      'NEVER ask the real person in your session/terminal. office_report blocked alone only notes the block; ask office roles before raising to the hub.',
      'If you are blocked on routing after Tech Lead, ask PM with office_ask.'
    ]
    return withJiraGuide(lines.filter((line): line is string => line !== undefined).join('\n'), task)
  }

  /**
   * Deterministic test fast-path: Tester owns the work in a ticket-bound session (repo worktree when set).
   */
  const handoffTestTask = async (task: OfficeTask): Promise<void> => {
    if (!advisorRoles().includes('tester')) {
      // Fall back to Tech Lead tester-first when Tester is switched off.
      const techLead = await service.ensureAdvisor('techlead')
      const withIntent: OfficeTask = { ...task, intent: 'test', ownerRole: 'techlead' }
      await officeTasks.update(task.id, {
        ownerRole: 'techlead',
        intent: 'test',
        stuck: null,
        note: 'Auto-routed test task to Tech Lead (Tester off)'
      })
      await sendStep(
        task.id,
        techLead.id,
        'Handoff to Tech Lead (test)',
        withJiraGuide(buildTechLeadTaskPrompt(withIntent, promptContextFor(withIntent)), withIntent)
      )
      return
    }
    const tester = await ensureTesterForTask(task)
    const folder = deps.store.get().sessions.find((session) => session.id === tester.sessionId)?.cwd
    const brief = buildTesterOwnedBrief(
      { ...task, intent: 'test', ownerRole: 'tester', testerSession: tester.sessionId },
      folder,
      'Run the tests and report pass/fail with evidence',
      'Test-only: do not implement features; do not tour BA/SA/DBA'
    )
    await officeTasks.update(task.id, {
      ownerRole: 'tester',
      intent: 'test',
      testerSession: tester.sessionId,
      status: 'in-progress',
      stuck: null,
      note: 'Auto-routed test task to Tester'
    })
    await sendStep(task.id, tester.sessionId, 'Handoff to Tester (test)', brief)
    // D119: a test-only task skips the PM entirely (no brief, no notice): a notice would still cost a PM turn. The
    // board shows the Tester as owner, and the PM hears from the task again only when it must close it.

  }

  /**
   * The one path for "send a task to the team": the IPC handler and OfficeWiring.submitTask both use it. D105: a
   * backlog task is only stored, so nothing is spent on it before the person presses Start.
   */
  const submitTaskWithId = async (
    input: OfficeSubmitTaskInput
  ): Promise<{ readonly task: OfficeTask; readonly snapshot: OfficeSnapshot }> => {
    const repoId = input.repoId?.trim()
    const wanted = repoId !== undefined && repoId.length > 0 ? repoId : undefined
    const options = input.options ?? {}
    const parsedFromTitle = input.title.match(/\b([A-Z]{2,}-\d+|#\d+)\b/)
    const ticketId =
      options.ticketId?.trim().length
        ? options.ticketId.trim()
        : parsedFromTitle?.[1]?.trim().length ? parsedFromTitle[1].trim() : undefined
    // D120: only a clear testing phrase routes a task to the Tester; a lone "test" in the text is a build task.
    const guessedIntent = guessOfficeTaskIntent(input.title, input.description)
    const intent = options.intent ?? input.intent ?? guessedIntent
    // D106: every repo the task spans; the repoId argument (when given) is the first one. Duplicates collapse.
    const extraIds: string[] = []
    for (const raw of options.repoIds ?? []) {
      const id = raw.trim()
      if (id.length === 0 || id === wanted || extraIds.includes(id)) continue
      extraIds.push(id)
    }
    const repoIds = wanted !== undefined ? [wanted, ...extraIds] : extraIds
    // Checked before the task exists: a task pointing at a repo the office does not have would mislead the Tech Lead.
    const officeRepoIds = new Set(officeRepos().map((repo) => repo.id))
    if (repoIds.some((id) => !officeRepoIds.has(id))) {
      throw new Error('That repository is not one of the office repos.')
    }
    const firstRepoId = repoIds[0]
    const testRef = options.testRef ?? input.testRef
    // D120: acceptance criteria come from the form's options (validated) or the API input; a bad one is refused here.
    const acceptance = input.acceptance === undefined ? options.acceptance : asAcceptance(input.acceptance)
    // D121/D122: the person's own flow picks a route for this task; the route is copied onto the task with the plan
    // version, so a later recompile never changes this task (absent = the built-in flow for it).
    const flowRoute = flowRouteForNewTask({ title: input.title, description: input.description, intent })
    const flowRouteId = flowRoute?.id
    const flowVersion = flowRoute === undefined ? undefined : flowVersionForNewTask()
    if (options.backlog === true) {
      // A backlog task must not start the team or spend anything: it waits for the person's Start.
      const task = await officeTasks.create({
        title: input.title,
        description: input.description,
        origin: 'user',
        ...(ticketId !== undefined ? { ticketId } : {}),
        intent,
        backlog: true,
        ...(testRef !== undefined ? { testRef } : {}),
        ...(acceptance !== undefined ? { acceptance } : {}),
        ...(firstRepoId !== undefined ? { repoId: firstRepoId } : {}),
        ...(repoIds.length > 1 ? { repoIds } : {}),
        ...(flowRouteId !== undefined ? { flowRouteId } : {}),
        ...(flowRoute !== undefined ? { flowRoute } : {}),
        ...(flowVersion !== undefined ? { flowVersion } : {}),
        ...(options.priority !== undefined ? { priority: options.priority } : {})
      })
      return { task, snapshot: await buildSnapshot() }
    }
    if (intent === 'test') {
      // D119: a test-only task skips PM entirely: no PM brief and no PM step (lastStep stays the Tester brief).
      const task = await officeTasks.create({
        title: input.title,
        description: input.description,
        origin: 'user',
        ...(ticketId !== undefined ? { ticketId } : {}),
        intent,
        ...(testRef !== undefined ? { testRef } : {}),
        ...(acceptance !== undefined ? { acceptance } : {}),
        ...(firstRepoId !== undefined ? { repoId: firstRepoId } : {}),
        ...(repoIds.length > 1 ? { repoIds } : {}),
        ...(flowRouteId !== undefined ? { flowRouteId } : {}),
        ...(flowRoute !== undefined ? { flowRoute } : {}),
        ...(flowVersion !== undefined ? { flowVersion } : {}),
        ...(options.priority !== undefined ? { priority: options.priority } : {})
      })
      await handoffTestTask(task)
      return { task: (await officeTasks.get(task.id)) ?? task, snapshot: await buildSnapshot() }
    }
    // D119: at submit only the PM starts; the other advisers start when a handoff or ask first needs them.
    const task = await submitTaskToPm(
      { ...briefDeps, tasks: officeTasks, ensureAdvisors: () => service.ensureAdvisor('pm') },
      {
        title: input.title,
        description: input.description,
        ...(ticketId !== undefined ? { ticketId } : {}),
        intent,
        ...(testRef !== undefined ? { testRef } : {}),
        ...(acceptance !== undefined ? { acceptance } : {}),
        ...(firstRepoId !== undefined ? { repoId: firstRepoId } : {}),
        ...(repoIds.length > 1 ? { repoIds } : {}),
        ...(flowRouteId !== undefined ? { flowRouteId } : {}),
        ...(flowRoute !== undefined ? { flowRoute } : {}),
        ...(flowVersion !== undefined ? { flowVersion } : {}),
        ...(options.priority !== undefined ? { priority: options.priority } : {})
      }
    )
    // A priority is not part of the brief, so it is patched after the task exists (the store validates it).
    if (options.priority !== undefined) await officeTasks.update(task.id, { priority: options.priority })
    return { task: (await officeTasks.get(task.id)) ?? task, snapshot: await buildSnapshot() }
  }

  const submitTask = async (input: OfficeSubmitTaskInput): Promise<OfficeSnapshot> =>
    (await submitTaskWithId(input)).snapshot

  // ---- the tools the Office sessions call ------------------------------------------------------------------------
  /**
   * D104: asks to one adviser run one at a time (a second question would land in the same turn), so two askers can
   * never read each other's answer. The in-flight pairs also stop a deadlock: a role that is itself waiting on the
   * caller is asked back only to be refused.
   */
  const askChains = new Map<OfficeAdvisorRole, Promise<unknown>>()
  const asksInFlight: { readonly from: OfficeRole; readonly to: OfficeAdvisorRole }[] = []
  /** D105: the sessions Claude's usage limit stopped, so an ask stuck on one says why instead of "did not finish". */
  const limitedSessions = new Set<string>()
  /** D120: adviser ask windows per task; advisers are shared, so only these turns count toward a task's spend. */
  const adviserWindows = new Map<string, AdviserWindow[]>()
  const windowsFor = (taskId: string): readonly AdviserWindow[] => adviserWindows.get(taskId) ?? []

  const askRole = (
    role: OfficeAdvisorRole,
    from: OfficeRole,
    question: string,
    options?: { readonly taskId?: string }
  ): Promise<string> => {
    if (asksInFlight.some((ask) => ask.from === role && ask.to === from)) {
      return Promise.reject(new Error(`${role} is waiting for your answer; answer it without asking it back.`))
    }
    const inFlight = { from, to: role }
    asksInFlight.push(inFlight)
    const run = (askChains.get(role) ?? Promise.resolve()).then(async (): Promise<string> => {
      let askedSessionId: string | undefined
      // D120: an ask about a task is its advice window; the turns the adviser spends in it belong to that task.
      const askedFrom = io.now()
      try {
        let session: { readonly id: string; readonly name: string }
        if (role === 'tester') {
          // D118: never ensureAdvisor('tester') — use the task's ticket-bound Tester only.
          const taskId = options?.taskId?.trim()
          if (taskId === undefined || taskId.length === 0) {
            throw new Error('Asking the Tester requires task_id so the ticket-bound Tester session is used.')
          }
          const task = await officeTasks.get(taskId)
          if (task === undefined) throw new Error(`No task with id ${taskId}.`)
          const ensured = await ensureTesterForTask(task)
          session = { id: ensured.sessionId, name: ensured.name }
        } else {
          const ensured = await service.ensureAdvisor(role)
          session = { id: ensured.id, name: ensured.name }
        }
        askedSessionId = session.id
        const typed = await sendOfficeText(
          session.id,
          session.id,
          `[Office] ${template(from).title} asks: ${question}\n\nAnswer concisely.`
        )
        // D119: a queued prompt was not typed now; reading the previous turn's answer would be a wrong answer.
        if (isQueuedSend(typed)) throw new Error('the adviser is busy (the question was queued)')
        // A refused prompt (e.g. the folder-trust question) must fail now, not after waiting minutes for no answer.
        assertPromptTyped(session.name, typed)
        const waited = await deps.runJarvisTool('wait_for_session', {
          session: session.id,
          timeout_seconds: ASK_TIMEOUT_SECONDS
        })
        // D104: the waiter says "still working" when it gave up; the adviser's PREVIOUS answer must never pass for one.
        if (/still working/i.test(waited)) {
          throw new Error(`the adviser did not finish within ${ASK_TIMEOUT_SECONDS} s`)
        }
        let answer = await deps.runJarvisTool('get_last_answer', { session: session.id })
        // D122: a session that has just started can look idle before its first turn begins (Claude Code 2.1.33x shows
        // its trust notice with no menu), so "no conversation yet" is read again a few times before it counts.
        for (let retry = 0; retry < ASK_START_RETRIES && isUnreadableAnswer(answer); retry += 1) {
          await io.sleep(ASK_START_RETRY_MS)
          const again = await deps.runJarvisTool('wait_for_session', {
            session: session.id,
            timeout_seconds: ASK_TIMEOUT_SECONDS
          })
          if (/still working/i.test(again)) {
            throw new Error(`the adviser did not finish within ${ASK_TIMEOUT_SECONDS} s`)
          }
          answer = await deps.runJarvisTool('get_last_answer', { session: session.id })
        }
        // D119: get_last_answer's "no conversation"/"no reply yet" texts carry a screen dump, not an answer.
        if (isUnreadableAnswer(answer)) throw new Error('the adviser gave no readable answer')
        if (answer.trim() === '') throw new Error('the adviser gave no answer')
        // D120: a task's activity records the answers that moved it forward.
        const answeredTask = options?.taskId?.trim() ?? ''
        if (answeredTask.length > 0) {
          const answeredAt = io.now()
          const window = { sessionId: session.id, from: askedFrom, to: answeredAt }
          const windows = adviserWindows.get(answeredTask) ?? []
          // D122: the ask's cost is the same measured delta the D120 budget sees, so it is added to adviserCostUsd
          // without counting a Tester/developer turn twice (taskSpend already owns those sessions).
          const tasks = await officeTasks.list()
          const askedTask = await officeTasks.get(answeredTask)
          if (askedTask !== undefined) {
            const before = taskSpend(askedTask, tasks, deps.turnsOf, answeredAt, windows)
            const withAsk = taskSpend(askedTask, tasks, deps.turnsOf, answeredAt, [...windows, window])
            const delta = withAsk === undefined ? undefined : withAsk - (before ?? 0)
            if (delta !== undefined && delta > 0) {
              try {
                await officeTasks.update(answeredTask, {
                  adviserCostUsd: (askedTask.adviserCostUsd ?? 0) + delta
                })
              } catch (error) {
                // The answer stands even when its cost cannot be written.
                deps.onError('office adviser cost', error)
              }
            }
          }
          // D120: the adviser's turns inside the ask belong to the task's spend.
          adviserWindows.set(answeredTask, [...windows, window])
          addActivity({
            at: answeredAt,
            taskId: answeredTask,
            actor: template(role).title,
            kind: 'answer',
            text: `${template(role).title} answered ${template(from).title}: ${answer.trim()}`
          })
        }
        return answer
      } catch (error) {
        // D105: a turn cut by the usage limit is not a slow adviser: saying so lets the person wait for the reset.
        const detail =
          askedSessionId !== undefined && limitedSessions.has(askedSessionId)
            ? "the adviser hit Claude's usage limit"
            : errorMessage(error)
        throw new Error(`Office could not get an answer from ${role}: ${detail}`)
      }
    })
    askChains.set(role, run.then(() => undefined, () => undefined))
    return run.finally(() => {
      const index = asksInFlight.indexOf(inFlight)
      if (index >= 0) asksInFlight.splice(index, 1)
    })
  }

  /** Stable suffix for task-bound session names: ticket id when present, else the internal task id. */
  const taskSessionSuffix = (task: OfficeTask): string => (task.ticketId?.trim().length ? task.ticketId.trim() : task.id)

  /**
   * D110/D112/D118: ticket-bound Tester session only (`Tester · <ticket|taskId>`). When the task names a repo, the
   * Tester gets its own worktree so it can run tests without a separate developer. Done/cancelled work only sleeps.
   */
  const ensureTesterForTask = async (
    task: OfficeTask
  ): Promise<{ readonly sessionId: string; readonly name: string; readonly created: boolean }> => {
    if (!advisorRoles().includes('tester')) {
      throw new Error('The tester adviser is switched off in the workflow.')
    }
    const suffix = taskSessionSuffix(task)
    const expectedName = officeTesterTaskSessionName(task)
    const byId = task.testerSession
      ? deps.store.get().sessions.find((session) => session.id === task.testerSession && session.officeRole === 'tester')
      : undefined
    // D119: one Tester per task — the ticket in the name keeps an older `Tester · <ticket>` session reclaimable.
    const matching = deps.store
      .get()
      .sessions.filter(
        (session) => session.officeRole === 'tester' && isTesterSessionForTask(session.name, task)
      )
    // A bare "Tester" bind from older builds must not be reused — create/find the suffixed session instead.
    const wanted =
      byId !== undefined && !isBareOfficeTesterName(byId.name)
        ? byId
        : matching.find((session) => session.closedAt === undefined) ?? matching[0]
    if (wanted !== undefined) {
      sessionsApi.revive(wanted.id)
      if (task.testerSession !== wanted.id) {
        await officeTasks.update(task.id, { testerSession: wanted.id })
      }
      return { sessionId: wanted.id, name: wanted.name, created: false }
    }
    const name = expectedName
    let cwd = officeAdvisorCwd('tester')
    // D119: the Tester of a build task tests the developer's own worktree; it gets no second worktree of the repo.
    const developerCwd = await developerWorktreeCwd(task)
    let worktreeId: string | undefined
    if (developerCwd !== undefined) {
      cwd = developerCwd
    } else if (task.repoId !== undefined && task.intent === 'test') {
      // Only a test-only task with a repo and no developer gets a worktree of its own.
      try {
        const slug = suffix
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 40)
        const createdWt = await deps.createWorktree(task.repoId, `office-tester-${slug.length > 0 ? slug : task.id}`)
        cwd = createdWt.path
        worktreeId = createdWt.worktreeId
      } catch (error) {
        deps.onError('office tester worktree', error)
        // Fall back to the shared tester workspace rather than failing the handoff.
      }
    }
    // D120: a Tester's own new worktree gets the repo's setup before its first brief (a developer's worktree already did).
    if (worktreeId !== undefined) await runWorktreeSetup(task.repoId, cwd, undefined, task.id)
    // D122: the new Tester's size or test-step model/effort is chosen for this task.
    pendingCreateTasks.set(name.trim(), task)
    let created: OfficeSessionInfo
    try {
      created = sessionsApi.createSession({
        role: 'tester',
        name,
        cwd,
        ...(worktreeId !== undefined ? { worktreeId } : {}),
        agent: template('tester').agent
      })
    } finally {
      pendingCreateTasks.delete(name.trim())
    }
    await officeTasks.update(task.id, { testerSession: created.id })
    return { sessionId: created.id, name: created.name, created: true }
  }

  /**
   * D119: the folder a developer works in for this task (its own, or a sub-task's), when that folder is a worktree.
   * The Tester runs there so it tests the code the developer actually changed.
   */
  const developerWorktreeCwd = async (task: OfficeTask): Promise<string | undefined> => {
    const children = (await officeTasks.list()).filter((child) => child.parentId === task.id)
    const sessions = deps.store.get().sessions
    for (const candidate of [task, ...children]) {
      if (candidate.developerSession === undefined) continue
      const session = sessions.find((entry) => entry.id === candidate.developerSession)
      if (session?.worktreeId !== undefined) return session.cwd
    }
    return undefined
  }

  // ---- D120: the app's own next move (workflow.autoFlow) ------------------------------------------------------------
  /** D103/D120: a switched-off Tester cannot pass anything, so its gate is off with it. */
  const testGate = (): boolean => readSettings().workflow.testBeforeDone && advisorRoles().includes('tester')

  /** A reviewer the workflow switched off cannot review: treat it as none, like a role that no longer exists. */
  const reviewerRole = (): OfficeAdvisorRole | '' => {
    const role = readSettings().workflow.reviewer
    return role !== '' && advisorRoles().includes(role) ? role : ''
  }

  /**
   * D121: every adviser that may review now: the workflow reviewer plus each 'review' step's role of the saved flow.
   * office_review_report is listed for these roles; the task's own current step picks the one expected next.
   */
  const reviewerRoles = (): readonly OfficeAdvisorRole[] => {
    const roles: OfficeAdvisorRole[] = []
    const workflowReviewer = reviewerRole()
    if (workflowReviewer !== '') roles.push(workflowReviewer)
    const active = advisorRoles()
    for (const route of readSettings().flowPlan?.routes ?? []) {
      for (const step of route.steps) {
        if (step.kind !== 'review' || step.role === undefined) continue
        if (!active.includes(step.role) || roles.includes(step.role)) continue
        roles.push(step.role)
      }
    }
    return roles
  }

  /** D121: the adviser whose review the task's current step asks for, or undefined when it is not a review step. */
  const expectedReviewer = (task: OfficeTask): OfficeAdvisorRole | undefined => {
    const route = flowRouteFor(task, knownTasks)
    if (route === undefined) return undefined
    const step = route.steps[flowStepOf(route, task)]
    return step?.kind === 'review' ? step.role : undefined
  }

  /** The old office_request_test path, shared so the flow sends exactly the brief the tool does. */
  const requestTestForTask = async (task: OfficeTask): Promise<OfficeFlowOutcome> => {
    if (task.developerSession === undefined) return { handled: false, text: '' }
    const tester = await ensureTesterForTask(task)
    const folder = deps.store.get().sessions.find((session) => session.id === task.developerSession)?.cwd
    const commands = task.repoId === undefined ? undefined : readSettings().repoCommands?.[task.repoId]
    const attempt = (task.attempt ?? 0) + 1
    await sendStep(
      task.id,
      tester.sessionId,
      'Test request to Tester',
      testerBrief({
        task,
        ...(folder !== undefined ? { folder } : {}),
        ...(commands !== undefined && commands.test.trim().length > 0 ? { testCommand: commands.test } : {}),
        ...(commands !== undefined && commands.build.trim().length > 0 ? { buildCommand: commands.build } : {}),
        attempt
      })
    )
    await officeTasks.update(task.id, {
      note: 'Office sent it to the Tester',
      attempt,
      ...(tester.created ? { testerSession: tester.sessionId } : {})
    })
    addFlow(task.id, `Sent ${task.id} to the Tester (attempt ${attempt})`)
    return { handled: true, text: 'The app sent it to the Tester.' }
  }

  /**
   * Writes the developer branch diff and wakes the reviewer with the brief that names the file. D121: a flow's review
   * step names the adviser and may carry a note for it; without one the workflow reviewer reviews.
   */
  const requestReviewForTask = async (
    task: OfficeTask,
    role?: OfficeAdvisorRole,
    stepNote?: string
  ): Promise<OfficeFlowOutcome> => {
    const reviewer = role !== undefined && advisorRoles().includes(role) ? role : reviewerRole()
    if (reviewer === '') throw new Error('The workflow has no reviewer to send this task to.')
    const session =
      task.developerSession === undefined
        ? undefined
        : deps.store.get().sessions.find((candidate) => candidate.id === task.developerSession)
    if (session === undefined) throw new Error('The developer session is gone; there is no diff to review.')
    const worktree =
      session.worktreeId === undefined
        ? undefined
        : deps.store.get().worktrees?.find((candidate) => candidate.id === session.worktreeId)
    if (worktree === undefined) throw new Error('The developer has no worktree branch to review.')
    const git = deps.runGit ?? runGitSync
    const diff = git(session.cwd, ['diff', `${worktree.baseBranch}...HEAD`])
    if (diff === null) throw new Error('Could not read the developer branch diff.')
    const body = diff.length > REVIEW_DIFF_MAX ? `${diff.slice(0, REVIEW_DIFF_MAX)}\n[diff cut at 2 MB]\n` : diff
    const diffPath = io.join(reviewsDir, `${officeFileId(task.id)}.diff`)
    await io.mkdir(reviewsDir)
    await io.writeFile(diffPath, body)
    const adviser = await service.ensureAdvisor(reviewer)
    const title = template(reviewer).title
    const note = stepNote?.trim() ?? ''
    // D122: the reviewer works in the task's worktree and may run the repo's build/test commands (absent = on).
    const commands = task.repoId === undefined ? undefined : readSettings().repoCommands?.[task.repoId]
    const briefInput = {
      task,
      ...(task.acceptance !== undefined ? { acceptance: task.acceptance } : {}),
      diffPath,
      worktreePath: session.cwd,
      ...(commands !== undefined ? { commands } : {}),
      runsCode: readSettings().workflow.reviewerRunsCode !== false,
      ...(task.test?.summary !== undefined ? { testSummary: task.test.summary } : {}),
      ...(task.attempt !== undefined ? { attempt: task.attempt } : {}),
      ...(note.length > 0 ? { stepNote: note } : {})
    }
    await sendStep(task.id, adviser.id, `Review request to ${title}`, reviewBrief(briefInput))
    await officeTasks.update(task.id, { note: `Office sent it to ${title} for review` })
    addFlow(task.id, `Sent ${task.id} to ${title} for review`)
    return { handled: true, text: `The app sent it to ${title} for review.` }
  }

  /** A fail, "changes" or red CI goes back to the developer with the same attempt its next report must name. */
  const sendToDeveloper = async (
    task: OfficeTask,
    source: 'test' | 'review' | 'ci',
    reason: string
  ): Promise<OfficeFlowOutcome> => {
    if (task.developerSession === undefined) return { handled: false, text: '' }
    const attempt = (task.attempt ?? 0) + 1
    await officeTasks.update(task.id, { status: 'in-progress', attempt, stuck: null })
    await sendStep(
      task.id,
      task.developerSession,
      'Back to the developer',
      backToDeveloperBrief({ taskId: task.id, title: task.title, reason, source, attempt })
    )
    addFlow(task.id, `Sent ${task.id} back to the developer (${source}, attempt ${attempt})`)
    return { handled: true, text: 'The app sent it back to the developer.' }
  }

  /** The last step of a user task: every sub-task is finished, so the Tech Lead writes the report and closes it. */
  const askTechLeadForReport = async (task: OfficeTask, tasks: readonly OfficeTask[]): Promise<void> => {
    const adviser = await service.ensureAdvisor('techlead')
    const children = tasks
      .filter((child) => child.parentId === task.id)
      .map((child) => ({
        id: child.id,
        title: child.title,
        status: child.status,
        ...(child.test !== undefined ? { testVerdict: child.test.verdict } : {}),
        ...(child.review !== undefined ? { reviewVerdict: child.review.verdict } : {})
      }))
    await sendStep(task.id, adviser.id, 'Report request to the Tech Lead', askReportBrief({ task, children }))
    addFlow(task.id, `Asked the Tech Lead for the report of ${task.id}`)
  }

  /**
   * D122: before a risky change lands by itself, ONE Question-hub confirm asks the person. `landStep` is the flow's land
   * step index, or -1 for the built-in auto-land.
   */
  const requestRiskApproval = async (
    task: OfficeTask,
    risk: OfficeTaskRisk,
    landStep: number
  ): Promise<void> => {
    const { text, context } = riskApprovalText(task, risk)
    await questionHub.raiseBatch({
      task: task.id,
      askedBy: task.ownerRole ?? 'techlead',
      context,
      questions: [{ text, kind: 'confirm', recommended: 'yes' }],
      flow: { taskId: task.id, step: landStep, attempt: task.attempt ?? 0 }
    })
    await officeTasks.update(task.id, {
      status: 'pending-question',
      note: `Landing ${task.id} needs your OK: ${text}`
    })
    addFlow(task.id, `Waiting for your approval to land ${task.id}`)
  }

  /** Tested/reviewed work closes; a parent whose last sub-task just closed gets its report request; auto-land runs behind. */
  const closeByFlow = async (
    task: OfficeTask,
    land: boolean,
    mode?: OfficeLandMode,
    landStep = -1,
    gateRisk = true
  ): Promise<OfficeFlowOutcome> => {
    // D122: a risky change is held for the person before auto-land or a flow 'land' step lands it (workflow.riskGate,
    // absent = on). A manual Land click never passes here.
    if (land && gateRisk && readSettings().workflow.riskGate !== false) {
      const risk = await riskForTask(task)
      if (risk?.risky === true) {
        await requestRiskApproval(task, risk, landStep)
        return { handled: true, text: 'The app asked you to approve landing it.' }
      }
    }
    const closed = await officeTasks.update(task.id, { status: 'done', note: 'Closed by Office: tested/reviewed' })
    addFlow(task.id, `Closed ${task.id} as done`)
    const tasks = await officeTasks.list()
    if (closed.parentId !== undefined) {
      const parent = tasks.find((candidate) => candidate.id === closed.parentId)
      if (parent !== undefined && parentReadyForReport(parent, tasks)) await askTechLeadForReport(parent, tasks)
    }
    if (land) {
      // D121: a flow's land step names its mode (merge or PR); otherwise the workflow's own land mode runs.
      void landTask(closed, mode).catch((error: unknown) => {
        reportError('Office auto-land', error)
        void officeTasks
          .update(closed.id, { note: `Land failed: ${errorMessage(error)}` })
          .catch((noteError: unknown) => deps.onError('office auto-land note', noteError))
      })
    }
    return { handled: true, text: 'The app closed the task.' }
  }

  /**
   * D122: the person's answer to a "[risk approval]" question. A yes lands the task with the mode its flow land step
   * names (or the workflow's land mode for the built-in auto-land) and does NOT ask the risk gate again; a no sends the
   * developer the reasons, so the work goes on instead of landing.
   */
  const answerRiskApproval = async (
    task: OfficeTask,
    question: OfficeQuestion,
    approved: boolean
  ): Promise<OfficeFlowOutcome> => {
    const landStep = question.flow?.step ?? -1
    const route = flowRouteFor(task, await officeTasks.list())
    const step = landStep < 0 ? undefined : route?.steps[landStep]
    const mode =
      step?.kind === 'land' && step.landMode !== undefined
        ? step.landMode
        : readSettings().workflow.landMode ?? 'merge'
    if (approved) {
      addFlow(task.id, `You approved landing ${task.id}`)
      return await closeByFlow(task, true, mode, landStep, false)
    }
    const reason = question.context.replace(/^\[risk approval\][^\n]*\n?/, '').trim() || question.text
    await officeTasks.update(task.id, { note: `Landing ${task.id} was not approved: ${reason}` })
    addFlow(task.id, `You did not approve landing ${task.id}: ${reason}`)
    return await sendToDeveloper(task, 'review', reason)
  }

  /** D121: one plain sentence for the window, whatever the PM's answer or the plan's rules got wrong. */
  const invalidFlowError = (error: unknown): Error => {
    const reason = errorMessage(error).trim().replace(/\.$/, '')
    return new Error(`The PM's flow is not valid: ${reason}. Write it more plainly and compile again.`)
  }

  /** D121: asks the PM to compile the person's flow, then validates it; the window previews it before any Save. */
  const compileFlow = async (rawPrompt: unknown): Promise<OfficeFlowPlan> => {
    const prompt = typeof rawPrompt === 'string' ? rawPrompt.trim() : ''
    if (prompt.length === 0) throw new Error('Write the flow first.')
    if (prompt.length > OFFICE_FLOW_PROMPT_MAX) {
      throw new Error(`The flow must be at most ${String(OFFICE_FLOW_PROMPT_MAX)} characters.`)
    }
    await service.ensureAdvisor('pm')
    const roles = advisorRoles().filter((role) => role !== 'tester')
    const answer = await askRole(
      'pm',
      'techlead',
      flowCompilePrompt(
        prompt,
        roles.map((role) => ({ role, title: template(role).title }))
      )
    )
    let parsed: unknown
    try {
      parsed = parseFlowAnswer(answer)
    } catch (error) {
      throw invalidFlowError(error)
    }
    try {
      return asFlowPlan(isRecord(parsed) ? { ...parsed, prompt } : parsed, roles, io.now())
    } catch (error) {
      throw invalidFlowError(error)
    }
  }

  /**
   * D121: a flow's 'approve' step raises ONE Question-hub confirm and holds the task until the person answers. The hub's
   * own change hook sends the notice and plays the question sound; applyAnswers moves the task on.
   */
  const requestApprovalForTask = async (
    task: OfficeTask,
    note: string,
    risk?: OfficeTaskRisk
  ): Promise<OfficeFlowOutcome> => {
    const trimmed = note.trim()
    // D122: the confirm is tied to its task, step and attempt, is asked by the task's owner, and times out when the
    // step says so. A risky change carries its reasons, so the person sees why the flow is asking.
    const route = flowRouteFor(task, await officeTasks.list())
    const stepIndex = route === undefined ? (task.flowStep ?? 0) : currentStepIndex(route, task.flowStep)
    const step = route?.steps[stepIndex]
    const reasons = risk?.risky === true ? ` It looks risky because: ${risk.reasons.join('; ')}.` : ''
    const text = `Approve "${task.title}" to go on?${trimmed.length > 0 ? ` ${trimmed}` : ''}${reasons}`
    const context = `[flow approval] Your flow asks for your OK at this step.${reasons}`
    const raised = await questionHub.raiseBatch({
      task: task.id,
      askedBy: task.ownerRole ?? 'techlead',
      context,
      questions: [{ text, kind: 'confirm', recommended: 'yes' }],
      flow: { taskId: task.id, step: stepIndex, attempt: task.attempt ?? 0 },
      ...(step?.timeoutMinutes !== undefined
        ? { expiresAt: io.now() + step.timeoutMinutes * 60_000 }
        : {})
    })
    await officeTasks.update(task.id, {
      status: 'pending-question',
      note: `Question ${raised[0]?.id ?? ''} raised to the Question hub: ${text}`
    })
    addFlow(task.id, `Waiting for your approval of ${task.id}`)
    return { handled: true, text: 'The app asked you to approve it.' }
  }

  /**
   * D120: after a developer, Tester or reviewer report the app decides the next move itself. Any failure leaves the old
   * behaviour in place (the tool wakes the Tech Lead/PM), so a broken flow never loses the work.
   */
  const flowEvent = async (event: OfficeFlowEvent): Promise<OfficeFlowOutcome> => {
    let task = await officeTasks.get(event.taskId)
    if (task === undefined) return { handled: false, text: '' }
    const settings = readSettings()
    const route = flowRouteFor(task, await officeTasks.list())
    // D121: a test-only task with no route keeps the D114/D120 tool logic (the report and the Jira-go question).
    if (event.kind === 'test-verdict' && task.intent === 'test' && route === undefined) {
      return { handled: false, text: '' }
    }
    // D122: a worker that reports again after a usage-limit pause has evidently got past the limit (an OpenCode developer
    // printed a quota line, then carried on and finished; seen in a real run). Keeping the pause froze the flow forever.
    if (event.kind !== 'person-approved' && task.paused?.reason === 'quota') {
      try {
        task = await officeTasks.update(task.id, {
          paused: null,
          note: 'Continued: its worker reported again after the usage limit'
        })
        addFlow(task.id, `Lifted the usage-limit pause of ${task.id}: its worker reported again`)
      } catch (error) {
        deps.onError('office quota pause', error)
      }
    }
    // D122: a developer reporting done after a base sync has merged it, so the mark is no longer needed.
    if (event.kind === 'developer-done' && task.syncBase !== undefined) {
      try {
        task = await officeTasks.update(task.id, { syncBase: null })
      } catch (error) {
        deps.onError('office sync base', error)
      }
    }
    // D122: the risk of the change is computed only when the step the flow is about to reach is an approve step.
    let risk: OfficeTaskRisk | undefined
    // An 'always' approve step needs no risk check, and a failed check counts as unknown (the step then asks, since
    // officeFlow skips only a step known to be not risky).
    if (route !== undefined) {
      const next = route.steps[currentStepIndex(route, task.flowStep) + 1]
      if (next?.kind === 'approve' && next.when !== 'always') {
        try {
          risk = await riskForTask(task)
        } catch (error) {
          deps.onError('office risk check', error)
        }
      }
    }
    const decision = decideFlow(event, task, {
      autoFlow: settings.workflow.autoFlow !== false,
      testBeforeDone: testGate(),
      reviewer: reviewerRole(),
      autoLand: settings.workflow.autoLand === true,
      reviewBeforeLand: settings.workflow.reviewBeforeLand,
      ...(route !== undefined ? { route } : {}),
      landMode: settings.workflow.landMode ?? 'merge',
      ...(risk !== undefined ? { risky: risk.risky } : {})
    })
    try {
      if (decision.kind === 'none') return { handled: false, text: '' }
      // D122: an answer for an older step or attempt is noted, and nothing moves.
      if (decision.kind === 'stale-approval') {
        const text = 'An answer for an older step was recorded; nothing moved.'
        await officeTasks.update(task.id, { note: text })
        addFlow(task.id, text)
        return { handled: true, text }
      }
      // D121: every move records the step it moved to, so the task's current step is the route's own index.
      const nextStep = 'nextStep' in decision ? decision.nextStep : undefined
      if (nextStep !== undefined) task = await officeTasks.update(task.id, { flowStep: nextStep })
      // D122: a skipped approve step leaves its own line in the story.
      if (decision.note !== undefined && decision.kind !== 'request-approval') {
        task = await officeTasks.update(task.id, { note: decision.note })
        addFlow(task.id, decision.note)
      }
      if (decision.kind === 'request-test') return await requestTestForTask(task)
      if (decision.kind === 'request-review') {
        const step = route === undefined || decision.nextStep === undefined ? undefined : route.steps[decision.nextStep]
        return await requestReviewForTask(task, decision.role, step?.note)
      }
      if (decision.kind === 'request-approval') return await requestApprovalForTask(task, decision.note, risk)
      if (decision.kind === 'back-to-developer') {
        return await sendToDeveloper(task, event.kind === 'test-verdict' ? 'test' : 'review', decision.reason)
      }
      if (decision.kind === 'close') {
        // D122: a flow 'land' step passes its index for the risk confirm; the built-in auto-land uses -1.
        return await closeByFlow(task, decision.land, decision.landMode, decision.nextStep ?? -1)
      }
      await askTechLeadForReport(task, await officeTasks.list())
      return { handled: true, text: 'The app asked the Tech Lead for the report.' }
    } catch (error) {
      reportError('Office flow', error)
      try {
        await officeTasks.update(task.id, { note: `The app could not continue the flow: ${errorMessage(error)}` })
      } catch (noteError) {
        deps.onError('office flow note', noteError)
      }
      return { handled: false, text: '' }
    }
  }

  // ---- D120: developer slots and the queue -------------------------------------------------------------------------
  const maxDevelopers = (): number => readSettings().workflow.maxParallelDevelopers ?? 0

  /** Developers with work in hand now; a finished or backlogged task does not hold a slot. */
  const runningDevelopers = (): number => {
    const busy = new Set(
      knownTasks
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

  const toolDeps: OfficeToolDeps = {
    tasks: officeTasks,
    questions: questionHub,
    template,
    advisorRoles,
    askRole,
    suggestAdvisor: (question, except) => {
      const wanted = routeByWorkflow(question, readSettings())
      if (wanted === undefined || wanted === except || !advisorRoles().includes(wanted)) return undefined
      return wanted
    },
    approvePlan: () => readSettings().workflow.approvePlan,
    notifyPlan: (taskId) => {
      const task = knownTasks.find((candidate) => candidate.id === taskId)
      deps.notify('Office: plan to approve', task?.title ?? taskId)
      deps.playSound('office-question')
    },
    saveLessons,
    createDeveloper: async (input) => {
      // D122: the assigned task lets its size or route pick the new developer's model and effort.
      const forTask = input.taskId === undefined ? undefined : await officeTasks.get(input.taskId)
      const created = await createDeveloperWithSetup(input, forTask)
      return { sessionId: created.id, name: created.name }
    },
    listDevelopers: () => sessionsApi.developers(),
    sendPrompt: async (sessionId, text) => {
      // D119: a long prompt goes to briefs/ too; send_prompt refuses anything over 4000 characters.
      await sendOfficeText(sessionId, sessionId, text)
    },
    // D123: the PM's office_nudge; the task lookup keeps the tool's error plain, and the message rides along.
    nudgeTask: async (taskId, message) => {
      const task = await officeTasks.get(taskId)
      if (task === undefined) throw new Error(`No task with id ${taskId}.`)
      await nudgeTask(task, message)
    },
    // D119: the ONE cancel path: the window's Cancel, Jarvis and every tool's "cancelled" call this.
    cancelTask: async (taskId, byRole) => cancelTaskForRole(taskId, byRole),
    findDeveloper: (nameOrId) => findDeveloper(sessionsApi.developers(), nameOrId),
    techLeadSession: () => sessionsApi.findAdvisor('techlead')?.id,
    pmSession: () => sessionsApi.findAdvisor('pm')?.id,
    testerSessionExists: (sessionId) =>
      deps.store.get().sessions.some((session) => session.id === sessionId && session.officeRole === 'tester'),
    ensureAdvisor: async (role) => {
      const session = await service.ensureAdvisor(role)
      return { sessionId: session.id, name: session.name }
    },
    handoffBrief: (task, role, expected, constraints) => {
      if (role === 'techlead') {
        const ctx = promptContextFor(task)
        const base = buildTechLeadTaskPrompt(task, ctx)
        const handoff = [
          '',
          'PM handoff:',
          `- Expected: ${expected.trim()}`,
          constraints.trim().length > 0 ? `- Constraints: ${constraints.trim()}` : undefined
        ]
          .filter((line): line is string => line !== undefined)
          .join('\n')
        return `${base}\n${handoff}`.trim()
      }
      if (role === 'tester') {
        const folder =
          task.testerSession !== undefined
            ? deps.store.get().sessions.find((session) => session.id === task.testerSession)?.cwd
            : undefined
        return buildTesterOwnedBrief(task, folder, expected, constraints)
      }
      return [
        `[Office] PM handed you task ${task.id}: ${task.title}`,
        '',
        task.description,
        '',
        `Ticket: ${task.ticketId ?? 'none'}`,
        `Intent: ${task.intent ?? 'build'}`,
        `Expected: ${expected.trim()}`,
        constraints.trim().length > 0 ? `Constraints: ${constraints.trim()}` : undefined,
        '',
        'You own this next step for your role. Finish it, then tell PM (or Tech Lead for build work) what should happen next.',
        'Do not tour other advisers unless a concrete blocker requires one.'
      ]
        .filter((line): line is string => line !== undefined)
        .join('\n')
    },
    // D120: the host passes the caller per call, so each tool's log line can name the role or developer that acted.
    log: (tool, detail, taskId) => {
      if (taskId === undefined || taskId.trim().length === 0) return
      addActivity({ at: io.now(), taskId, actor: tool, kind: 'tool', text: `${tool}: ${detail}` })
    },
    sendStep,
    saveReport,
    repos: officeRepos,
    reviewer: reviewerRole,
    // D121: the flow's review roles may review too; the task's own current step says which one is expected now.
    reviewerRoles,
    expectedReviewer,
    // D103: a switched-off Tester cannot pass anything, so its gate is off with it.
    testBeforeDone: testGate,
    developerFolder: (sessionId) => deps.store.get().sessions.find((session) => session.id === sessionId)?.cwd,
    ensureTester: ensureTesterForTask,
    // D120: the app's flow, the developer slots and the repo's own build/test commands.
    flowEvent,
    developerSlotFree,
    repoCommands: (repoId) => readSettings().repoCommands?.[repoId],
    // D122: the reviewer works in the task's worktree and may run the repo's commands (absent = on).
    reviewerRunsCode: () => readSettings().workflow.reviewerRunsCode !== false,
    // D120: with no Jira guide the tools must not raise the "post the QA comment?" confirm.
    jiraEnabled
  }

  const host = createOfficeMcpHost({
    userDataDir: deps.userDataDir,
    join: io.join,
    newToken: io.newToken,
    writeFileSync: io.writeFileSync,
    readFileSync: io.readFileSync,
    mkdirSync: io.mkdirSync,
    runGit: deps.runGit ?? runGitSync,
    startServer: io.startServer,
    toolsFor: (caller) => {
      const session = deps.store.get().sessions.find((candidate) => candidate.id === caller.sessionId)
      return createOfficeTools(
        { ...caller, ...(session?.name !== undefined ? { sessionName: session.name } : {}) },
        { ...toolDeps, log: (tool, detail, taskId) => logTool(caller, tool, detail, taskId) }
      )
    },
    renderTemplatePrompt: (role) => {
      const roleTemplate = template(role)
      return renderPrompt(roleTemplate, knowledgeHub.hubPath(roleTemplate.hubFolder))
    },
    templateFor,
    launchOptionsFor,
    onError: (message) => reportError('Office MCP server', message)
  })

  // ---- D102: answers, task actions, developers, repos -------------------------------------------------------------
  /**
   * Puts a held task back where it was before the questions, and its parent too once nothing else waits on the parent.
   * A task that is not on hold is left alone (its state was changed by someone else in the meantime).
   */
  const releaseTask = async (
    task: OfficeTask,
    questions: readonly OfficeQuestion[],
    note = 'All questions answered'
  ): Promise<OfficeTask> => {
    if (task.status !== 'pending-question') return task
    const released = await officeTasks.update(task.id, {
      status: task.heldFrom ?? 'in-progress',
      heldFrom: null,
      note
    })
    if (task.parentId === undefined) return released

    const parent = await officeTasks.get(task.parentId)
    if (parent === undefined || parent.status !== 'pending-question') return released
    if (openQuestionsForTask(questions, parent).length > 0) return released
    // A sibling still waiting for the person keeps the parent on hold: the person's task is not done being blocked.
    const tasks = await officeTasks.list()
    const siblingOpen = tasks.some(
      (candidate) => candidate.parentId === parent.id && openQuestionsForTask(questions, candidate).length > 0
    )
    if (siblingOpen) return released
    await officeTasks.update(parent.id, {
      status: parent.heldFrom ?? 'in-progress',
      heldFrom: null,
      note
    })
    return released
  }

  /**
   * One message with every answer of the task, sent to whoever owns the work (Tester session, else Tech Lead / PM)
   * so they can continue without reading the Question hub themselves.
   */
  const tellOwnerAnswers = async (task: OfficeTask, questions: readonly OfficeQuestion[]): Promise<void> => {
    const text = buildAnswersMessage(task, answeredQuestionsForTask(questions, task))
    const targets: { readonly sessionId: string; readonly label: string }[] = []
    if (task.testerSession !== undefined && (task.ownerRole === 'tester' || task.intent === 'test')) {
      targets.push({ sessionId: task.testerSession, label: 'Answers to Tester' })
    }
    const techLead = sessionsApi.findAdvisor('techlead')?.id
    if (techLead !== undefined && task.ownerRole !== 'tester') {
      targets.push({ sessionId: techLead, label: 'Answers to the Tech Lead' })
    }
    if (targets.length === 0) {
      const pm = sessionsApi.findAdvisor('pm')?.id
      if (pm !== undefined) targets.push({ sessionId: pm, label: 'Answers to PM' })
      else if (techLead !== undefined) targets.push({ sessionId: techLead, label: 'Answers to the Tech Lead' })
    }
    for (const target of targets) {
      try {
        await sendStep(task.id, target.sessionId, target.label, text)
      } catch (error) {
        reportError('office answers notification', error)
        try {
          await officeTasks.update(task.id, {
            note: `Could not tell ${target.label.replace(/^Answers to /, '')} the answers: ${errorMessage(error)}`
          })
        } catch (noteError) {
          deps.onError('office answers note', noteError)
        }
      }
    }
  }

  /**
   * D102: saves the answers, then releases each task that has no open question left and tells the owner once per
   * task. A task with even one open question stays on hold and nothing is sent for it.
   */
  const applyAnswers = async (answers: readonly OfficeAnswerInput[]): Promise<void> => {
    const answered = await questionHub.answerMany(answers)
    const questions = await questionHub.list()
    for (const taskId of [...new Set(answered.map((question) => question.task))]) {
      const task = await officeTasks.get(taskId)
      if (task === undefined) continue
      // D119: a cancelled (or already closed) task never gets "continue the task now" for a late answer.
      if (task.status === 'cancelled' || task.status === 'done') continue
      if (openQuestionsForTask(questions, task).length > 0) continue
      // D119: the Jira-go confirm of a test-only PASS is answered after the Tester's report: the Tester hears it first.
      const jiraGoAnswered = answered.some(
        (question) => questionsForTask([question], task).length > 0 && isJiraGoQuestion(question, task)
      )
      // D121/D122: the answer to an 'approve' step of the person's flow (or a risky land) moves the flow on. An
      // older question without the flow ref still counts by its context marker.
      const flowAnswer = answered.find(
        (question) =>
          questionsForTask([question], task).length > 0 &&
          (question.flow !== undefined || question.context.startsWith('[flow approval]'))
      )
      const released = await releaseTask(task, questions)
      if (flowAnswer !== undefined) {
        const approved = (flowAnswer.answerData?.selected ?? []).includes('yes')
        const outcome = flowAnswer.context.startsWith('[risk approval]')
          ? await answerRiskApproval(released, flowAnswer, approved)
          : await flowEvent({
              kind: 'person-approved',
              taskId: released.id,
              approved,
              text: flowAnswer.answerData?.text.trim() || (approved ? 'Approved.' : 'Not approved.'),
              // D122: the step and attempt the question was raised for, so an older answer never moves the flow.
              ...(flowAnswer.flow !== undefined
                ? { step: flowAnswer.flow.step, attempt: flowAnswer.flow.attempt }
                : {})
            })
        // Handled: the app already sent the next step; telling the owner "continue now" as well would double it.
        if (outcome.handled) continue
      }
      await tellOwnerAnswers(released, questions)
      if (jiraGoAnswered) {
        // The report already exists, so the close asks for no new one (the tool path's rule, done directly here).
        await officeTasks.update(released.id, { status: 'done', note: 'Closed after the Jira answer' })
        // D120: a yes with a Jira guide: the Tester posts the QA comment the way the person's guide says.
        const saidYes = answered.some(
          (question) =>
            questionsForTask([question], task).length > 0 &&
            isJiraGoQuestion(question, task) &&
            (question.answerData?.selected ?? []).includes('yes')
        )
        const ticketId = task.ticketId?.trim() ?? ''
        const testerId = released.testerSession ?? task.testerSession
        if (saidYes && jiraEnabled() && ticketId.length > 0 && testerId !== undefined) {
          try {
            await sendStep(
              task.id,
              testerId,
              'Post the Jira QA comment',
              jiraPostBrief({ ticketId, guide: jiraGuide() })
            )
          } catch (error) {
            reportError('Jira QA comment', error)
          }
        }
      }
    }
  }

  /** D105: resends the task's last step to the same session, after waking it if the app restarted since. */
  const resendLastStep = async (task: OfficeTask): Promise<void> => {
    const step = task.lastStep
    if (step === undefined) throw new Error('Nothing to retry yet for this task.')
    sessionsApi.revive(step.sessionId)
    await sendStep(task.id, step.sessionId, step.label, `[Office] Retry of the last step: ${step.prompt}`)
    // sendStep records what it typed; keep the original step so a second Retry resends the step, not its retry.
    await officeTasks.update(task.id, { lastStep: step })
  }

  /** Retry re-sends the task's last step. */
  const retryTask = async (task: OfficeTask): Promise<void> => {
    if (task.lastStep === undefined) throw new Error('Nothing to retry yet for this task.')
    if (task.status === 'pending-question') {
      throw new Error(`Task ${task.id} is waiting for the real person's answers; retry it once they have answered.`)
    }
    if (task.status === 'done' || task.status === 'cancelled') {
      throw new Error(`Task ${task.id} is ${task.status}; there is nothing to retry.`)
    }
    await resendLastStep(task)
  }

  /** D105: which budget breach paused a task in this run ('task' or 'day'); Continue needs it to raise a cap or the day. */
  const budgetPauses = new Map<string, 'task' | 'day'>()
  /** D120: the advisers' current sessions; daySpend counts their turns as the shared day spend too. */
  const currentAdviserSessions = (): readonly string[] =>
    advisorRoles().flatMap((role) => {
      const id = sessionsApi.findAdvisor(role)?.id
      return id === undefined ? [] : [id]
    })

  /**
   * D120: the day-cap override the person gave with Continue ({ day: 'YYYY-MM-DD', capUsd }). A file from another day
   * is ignored: the next day starts from the settings cap again.
   */
  const readDayOverride = (): { readonly day: string; readonly capUsd: number } | null => {
    try {
      const text = io.readFileSync(budgetStatePath)
      if (text === null) return null
      const parsed: unknown = JSON.parse(text)
      if (!isRecord(parsed)) return null
      if (typeof parsed.day !== 'string' || typeof parsed.capUsd !== 'number') return null
      if (!Number.isFinite(parsed.capUsd) || parsed.capUsd <= 0) return null
      if (parsed.day !== localDate(io.now())) return null
      return { day: parsed.day, capUsd: parsed.capUsd }
    } catch (error) {
      deps.onError('office budget state', error)
      return null
    }
  }
  let dayOverride = readDayOverride()
  /** D120: the local day the 80% day warning was already given (in memory; one notice per day). */
  let dayWarningDay: number | null = null

  /** D120: the day cap in force now: today's raise, else the settings. 0 = no cap. */
  const dayCapInForce = (): number =>
    dayOverride !== null && dayOverride.day === localDate(io.now())
      ? dayOverride.capUsd
      : readSettings().budget.perDayUsd

  /** D120: keeps a day raise across restarts; a failed write only reaches the banner (this run still honours it). */
  const saveDayOverride = async (capUsd: number): Promise<void> => {
    dayOverride = { day: localDate(io.now()), capUsd }
    try {
      await io.mkdir(officeDir)
      await io.writeFile(budgetStatePath, `${JSON.stringify(dayOverride, null, 2)}\n`)
    } catch (error) {
      deps.onError('office budget state', error)
    }
  }

  /**
   * D120: which cap a budget pause hit, for pauses written before `scope` was kept on the task: its own cap when its
   * spend reached it, else the day's. Undefined when neither is over (the old behaviour: raise the task's cap).
   */
  const inferBudgetScope = async (task: OfficeTask): Promise<'task' | 'day' | undefined> => {
    const tasks = await officeTasks.list()
    const budget = readSettings().budget
    const cap = task.budgetUsd ?? budget.perTaskUsd
    const spent = taskSpend(task, tasks, deps.turnsOf, io.now(), windowsFor(task.id))
    if (cap > 0 && spent !== undefined && spent >= cap) return 'task'
    const dayCap = dayCapInForce()
    if (dayCap > 0) {
      const total = daySpend(tasks, deps.turnsOf, localDayStart(io.now()), io.now(), currentAdviserSessions())
      if (total >= dayCap) return 'day'
    }
    return undefined
  }

  /**
   * D105: a paused task goes back to work: its pause is cleared, a budget pause is given room (one more per-task cap, or
   * a raised day cap) and its last step is resent, so the session that stopped carries on where it was.
   */
  const continueTask = async (task: OfficeTask): Promise<void> => {
    const paused = task.paused
    if (paused === undefined) throw new Error(`Task ${task.id} is not paused.`)
    // Checked before the pause is cleared: a task with nothing to resend must not look active again.
    if (task.lastStep === undefined) throw new Error('Nothing to resume yet for this task.')
    // D120: a budget pause from before this build has no persisted scope, so the spend says which cap it hit.
    const pauseKind =
      paused.scope ??
      budgetPauses.get(task.id) ??
      (paused.reason === 'budget' ? await inferBudgetScope(task) : undefined)
    budgetPauses.delete(task.id)
    const perTaskUsd = readSettings().budget.perTaskUsd
    let budgetUsd: number | undefined
    if (paused.reason === 'budget' && pauseKind === 'day') {
      // A day pause is not this task's fault: today's cap is raised by one more day's budget.
      const now = io.now()
      const perDayUsd = readSettings().budget.perDayUsd
      if (perDayUsd > 0) {
        const spent = daySpend(
          await officeTasks.list(),
          deps.turnsOf,
          localDayStart(now),
          now,
          currentAdviserSessions()
        )
        await saveDayOverride(spent + perDayUsd)
      }
    } else if (paused.reason === 'budget') {
      const cap = task.budgetUsd ?? perTaskUsd
      if (cap > 0 && perTaskUsd > 0) {
        const spent =
          taskSpend(task, await officeTasks.list(), deps.turnsOf, io.now(), windowsFor(task.id)) ?? 0
        budgetUsd = spent + perTaskUsd
      }
    }
    await officeTasks.update(task.id, {
      paused: null,
      note: 'Continued by the user',
      ...(budgetUsd !== undefined ? { budgetUsd } : {})
    })
    await resendLastStep(task)
  }

  /** D105: Start sends a backlog task to the Tech Lead with the same brief a new task gets. */
  const startBacklogTask = async (task: OfficeTask, note = 'Started by the user'): Promise<void> => {
    if (task.status !== 'backlog') {
      throw new Error(`Task ${task.id} is ${task.status}; only a backlog task can be started.`)
    }
    await service.ensureAllAdvisors()
    const started = await officeTasks.update(task.id, { status: 'planning', note })
    await sendBriefToPm(briefDeps, started)
  }

  let autoStartingBacklog = false
  /**
   * D145: when Auto-start backlog is on and nothing outside the backlog is unfinished, start the next backlog
   * task (priority then oldest created). One at a time — a second call sees open work after the first starts.
   */
  const maybeAutoStartBacklog = async (): Promise<void> => {
    if (autoStartingBacklog) return
    autoStartingBacklog = true
    try {
      const settings = readSettings()
      const enabled = settings.workflow.autoStartBacklog !== false
      const tasks = await officeTasks.list()
      const next = nextAutoStartBacklogTask(tasks, enabled)
      if (next === undefined) return
      await startBacklogTask(next, 'Auto-started from the backlog')
      addFlow(next.id, `Auto-started ${next.id} from the backlog`)
    } finally {
      autoStartingBacklog = false
    }
  }

  /** D105: the person read the changes (workflow.reviewBeforeLand); only a developer's worktree has changes to read. */
  const markReviewedTask = async (task: OfficeTask): Promise<void> => {
    const session =
      task.developerSession === undefined
        ? undefined
        : deps.store.get().sessions.find((candidate) => candidate.id === task.developerSession)
    if (session?.worktreeId === undefined) throw new Error('This task has no developer worktree to review.')
    await officeTasks.update(task.id, { reviewed: { at: io.now() }, note: 'Changes reviewed by the user' })
  }

  /**
   * D119: the session that owns the work for nudge/stuck: the task's ticket Tester, the developer of assigned/in-progress/
   * review work when the Tech Lead (or nobody) owns it, else the owner role's adviser (PM when nothing says otherwise).
   */
  const ownerSessionId = (task: OfficeTask): string | undefined => {
    if (task.ownerRole === 'tester') return task.testerSession
    if (task.ownerRole === 'techlead' || task.ownerRole === undefined) {
      if (task.developerSession !== undefined && DEVELOPER_OWNED_STATUSES.includes(task.status)) {
        return task.developerSession
      }
    }
    if (task.ownerRole !== undefined) return sessionsApi.findAdvisor(task.ownerRole)?.id
    return sessionsApi.findAdvisor('pm')?.id ?? sessionsApi.findAdvisor('techlead')?.id
  }

  /** D119: the PM owns a task while ownerRole is absent ("still with PM") or PM. Such a task is never auto-rerouted. */
  const isPmOwned = (task: OfficeTask): boolean => task.ownerRole === undefined || task.ownerRole === 'pm'

  /**
   * A nudge asks the current owner how far it is (developer, ownerRole adviser or ticket Tester, else PM). D123: the
   * PM's office_nudge may add one line to it.
   */
  const nudgeTask = async (task: OfficeTask, message?: string): Promise<void> => {
    await sendNudge(task, message)
    // D143: a nudge is not a step of the work: Retry (and the stuck ladder's resend) must still resend the real step.
    if (task.lastStep !== undefined) await officeTasks.update(task.id, { lastStep: task.lastStep })
  }

  const sendNudge = async (task: OfficeTask, message?: string): Promise<void> => {
    const target = ownerSessionId(task)
    if (target === undefined) throw new Error('There is no one to nudge for this task yet.')
    const extra = message === undefined || message.trim().length === 0 ? '' : `\n${message.trim()}`
    // The developer's own wording: it reports with office_report; an adviser continues or explains the block.
    if (target === task.developerSession) {
      await sendStep(
        task.id,
        target,
        'Nudge',
        `[Office] Status check on task ${task.id}: report where you are with office_report and continue.${extra}`
      )
      return
    }
    await sendStep(
      task.id,
      target,
      'Nudge',
      `[Office] Status check on task ${task.id} (${task.status}): continue it or tell me what blocks it.${extra}`
    )
  }

  /** Sends a stuck task back to PM so one owner is chosen again. */
  const rerouteTask = async (task: OfficeTask): Promise<void> => {
    if (task.status === 'done' || task.status === 'cancelled') {
      throw new Error(`Task ${task.id} is ${task.status}; there is nothing to reroute.`)
    }
    await officeTasks.update(task.id, {
      stuck: null,
      ownerRole: null,
      note: 'Reroute requested by the user'
    })
    const refreshed = await officeTasks.get(task.id)
    if (refreshed === undefined) throw new Error(`No task with id ${task.id}.`)
    await sendBriefToPm(briefDeps, refreshed)
  }

  /** D119: a task in one of these is still worked on, so a cancel (and the cancel of a sub-task) ends it. */
  const CANCELLABLE_STATUSES: readonly OfficeTaskStatus[] = [
    'planning',
    'assigned',
    'in-progress',
    'pending-question',
    'review'
  ]

  /** D104: Esc interrupts a running turn in each session the task bound, before the status change parks them. */
  const escTaskSessions = async (task: OfficeTask): Promise<void> => {
    for (const sessionId of [task.developerSession, task.testerSession]) {
      if (sessionId === undefined) continue
      try {
        await deps.runJarvisTool('press_keys', { session: sessionId, keys: ['esc'] })
      } catch (error) {
        deps.onError('office cancel stop', error)
      }
    }
  }

  /** D119: who hears about the cancel: the task's owner (ticket Tester for tester-owned work, else its adviser), else PM. */
  const cancelOwnerSession = (task: OfficeTask): string | undefined => {
    if (task.ownerRole === 'tester') return task.testerSession ?? sessionsApi.findAdvisor('pm')?.id
    if (task.ownerRole !== undefined && task.ownerRole !== 'pm') {
      return sessionsApi.findAdvisor(task.ownerRole)?.id ?? sessionsApi.findAdvisor('pm')?.id
    }
    return sessionsApi.findAdvisor('pm')?.id
  }

  /**
   * D119: the ONE cancel. Esc first (so the status change, which sleeps the sessions, cannot be undone by a notice
   * waking them), then the status, the task's and its sub-tasks' questions, and the sub-tasks themselves, recursively.
   * The owner is told once; the cancelled task's developer is only stopped, never woken with a notice.
   */
  const cancelTaskTree = async (task: OfficeTask, by: string, tellOwner: boolean): Promise<void> => {
    const owner = tellOwner ? cancelOwnerSession(task) : undefined
    await escTaskSessions(task)
    await officeTasks.update(task.id, { status: 'cancelled', note: `Cancelled by ${by}` })
    // The questions asked about work nobody will do now would keep the person answering for a cancelled task.
    try {
      await questionHub.withdrawForTask(task.id, 'Withdrawn: the task was cancelled')
    } catch (error) {
      deps.onError('office cancel questions', error)
    }
    // Re-read: a sub-task's cancel changes the same file, so the list from before the update is stale.
    const children = (await officeTasks.list()).filter(
      (candidate) => candidate.parentId === task.id && CANCELLABLE_STATUSES.includes(candidate.status)
    )
    for (const child of children) await cancelTaskTree(child, by, false)
    if (owner !== undefined) {
      try {
        const result = await sendPromptResistingTrust(
          owner,
          `[Office] Task ${task.id} (${task.title}) was cancelled by ${by}. Stop any work on it.`
        )
        assertPromptTyped(sessionNameOf(owner), result)
      } catch (error) {
        reportError('office cancel notice', error)
      }
    }
  }

  /** D119: the cancel a tool asks for, with its caller's role in the note ("Cancelled by techlead"). */
  const cancelTaskForRole = async (taskId: string, byRole: OfficeRole): Promise<void> => {
    const task = await officeTasks.get(taskId)
    if (task === undefined) throw new Error(`No task with id ${taskId}.`)
    if (task.status === 'done') throw new Error(`Task ${task.id} is done and cannot be cancelled.`)
    await cancelTaskTree(task, byRole, true)
  }

  /** D119: the person's cancel (the window's Cancel and Jarvis), noted as "Cancelled by the user". */
  const cancelTaskAsUser = async (task: OfficeTask): Promise<void> => {
    if (task.status === 'done') throw new Error(`Task ${task.id} is done and cannot be cancelled.`)
    await cancelTaskTree(task, 'the user', true)
  }

  /** A cancelled user task goes back to planning and PM re-routes; sub-tasks brief their previous owner or PM. */
  const reopenTask = async (task: OfficeTask): Promise<void> => {
    if (task.status !== 'cancelled') {
      throw new Error(`Task ${task.id} is ${task.status}; only a cancelled task can be reopened.`)
    }
    await service.ensureAllAdvisors()
    const reopened = await officeTasks.update(task.id, {
      reopen: true,
      status: 'planning',
      ownerRole: null,
      stuck: null,
      note: 'Reopened by the user'
    })
    if (reopened.origin === 'user') {
      await sendBriefToPm(briefDeps, reopened)
      if (reopened.intent === 'test') await handoffTestTask(reopened)
      return
    }
    const pm = sessionsApi.findAdvisor('pm')?.id
    if (pm === undefined) throw new Error('The PM session could not be started.')
    await sendStep(
      reopened.id,
      pm,
      'Brief to PM (reopened)',
      `[Office] The user reopened task ${reopened.id} (${reopened.title}); choose one owner again with office_handoff.`
    )
  }

  /** D104: ends a hold without answers: the open questions are withdrawn and the Tech Lead decides by itself. */
  const releaseHold = async (task: OfficeTask): Promise<void> => {
    if (task.status !== 'pending-question') {
      throw new Error(`Task ${task.id} is ${task.status}; only a task on hold can be released.`)
    }
    const tasks = await officeTasks.list()
    const children = tasks.filter((candidate) => candidate.parentId === task.id)
    const withdrawn: OfficeQuestion[] = []
    for (const questionTask of [task, ...children]) {
      withdrawn.push(
        ...(await questionHub.withdrawForTask(
          questionTask.id,
          'Withdrawn: the person released the hold without answering'
        ))
      )
    }

    // The hub was just written: re-read it, so the parent's release sees the withdrawals of its siblings.
    const questions = await questionHub.list()
    const released = await releaseTask(task, questions, 'Hold released by the user')

    const techLead = sessionsApi.findAdvisor('techlead')?.id
    if (techLead === undefined) return
    const questionLines = withdrawn.map((question) => `- ${question.text}`).join('\n')
    await sendStep(
      released.id,
      techLead,
      'Hold released',
      [
        `[Office] The person released the hold on task ${released.id} without answering:`,
        ...(questionLines.length > 0 ? [questionLines] : []),
        '',
        'Decide with your best assumption, say which assumption in the task notes and the report, and continue.'
      ].join('\n')
    )
  }

  /** D104: the person approves a waiting plan; the Tech Lead may now create and assign the developers. */
  const approvePlanTask = async (task: OfficeTask): Promise<void> => {
    const plan = task.plan
    if (plan === undefined || plan.status !== 'waiting') {
      throw new Error(`Task ${task.id} has no plan waiting for approval.`)
    }
    const techLead = sessionsApi.findAdvisor('techlead')?.id
    if (techLead === undefined) throw new Error('The Tech Lead session could not be started.')
    await officeTasks.update(task.id, { plan: { ...plan, status: 'approved' }, note: 'Plan approved by the user' })
    await sendStep(
      task.id,
      techLead,
      'Plan approved',
      `[Office] The person approved your plan for task ${task.id}. Continue: create and assign the developers.`
    )
  }

  /** D104: the person asks for changes; the Tech Lead revises the plan and submits it again. */
  const requestPlanChanges = async (taskId: string, text: string): Promise<void> => {
    const task = await officeTasks.get(taskId)
    if (task === undefined) throw new Error(`No task with id ${taskId}.`)
    const plan = task.plan
    if (plan === undefined || plan.status !== 'waiting') {
      throw new Error(`Task ${task.id} has no plan waiting for approval.`)
    }
    const techLead = sessionsApi.findAdvisor('techlead')?.id
    if (techLead === undefined) throw new Error('The Tech Lead session could not be started.')
    await officeTasks.update(task.id, {
      plan: { ...plan, status: 'changes-requested', feedback: text },
      note: 'Plan changes requested'
    })
    await sendStep(
      task.id,
      techLead,
      'Plan changes',
      `[Office] The person asks for changes to your plan for task ${task.id}:\n${text}\n\nRevise the plan and send it again with office_submit_plan.`
    )
  }

  /** D105: merges of one repo run one at a time, so a second land never sees the first one half done. */
  const landQueues = new Map<string, Promise<void>>()

  const serialLand = (key: string, run: () => Promise<void>): Promise<void> => {
    const previous = landQueues.get(key) ?? Promise.resolve()
    const next = previous.then(run, run)
    landQueues.set(
      key,
      next.then(
        () => undefined,
        () => undefined
      )
    )
    return next
  }

  /** D119: a land (success or failure) leaves one line in the task's report file, when it has one. */
  const appendMergeReport = async (taskId: string, message: string): Promise<void> => {
    try {
      const path = io.join(reportsDir, `${officeFileId(taskId)}.md`)
      const text = await io.readFile(path)
      if (text === null) return
      const base = text.endsWith('\n') ? text : `${text}\n`
      await io.writeFile(path, `${base}Merge: ${message}\n`)
    } catch (error) {
      // The merge result stands even when the report file cannot be written.
      deps.onError('office merge report', error)
    }
  }

  /**
   * D120: the developer's session and worktree for a task (undefined when it has neither). PR landing needs the branch,
   * its base and the folder the branch lives in.
   */
  const developerWorktreeOf = (
    task: OfficeTask
  ): { readonly session: Session; readonly worktree: { readonly branch: string; readonly baseBranch: string } } | undefined => {
    const session =
      task.developerSession === undefined
        ? undefined
        : deps.store.get().sessions.find((candidate) => candidate.id === task.developerSession)
    if (session?.worktreeId === undefined) return undefined
    const worktree = deps.store.get().worktrees?.find((candidate) => candidate.id === session.worktreeId)
    return worktree === undefined ? undefined : { session, worktree }
  }

  /** D120: what Land, Land all and auto-land do now; absent = 'merge', so an old config keeps merging. */
  const landMode = (): 'merge' | 'pr' => readSettings().workflow.landMode ?? 'merge'

  /**
   * D122: the latest risk check of a task, from the developer worktree's diff against its base. assessRisk adds the
   * built-in patterns itself; workflow.riskPatterns only add to them. Absent when the task has no developer worktree.
   */
  const riskForTask = async (task: OfficeTask): Promise<OfficeTaskRisk | undefined> => {
    const found = developerWorktreeOf(task)
    if (found === undefined) return undefined
    const git = deps.runGit ?? runGitSync
    const stdout = git(found.session.cwd, ['diff', '--numstat', `${found.worktree.baseBranch}...HEAD`])
    if (stdout === null) return undefined
    let linesChanged = 0
    const files: string[] = []
    for (const line of stdout.split(/\r?\n/)) {
      const parts = line.split('\t')
      if (parts.length < 3) continue
      const [added, removed] = parts
      if (/^\d+$/.test(added)) linesChanged += Number(added)
      if (/^\d+$/.test(removed)) linesChanged += Number(removed)
      const file = parts.slice(2).join('\t').trim()
      if (file.length > 0) files.push(file)
    }
    const patterns = readSettings().workflow.riskPatterns
    const risk = assessRisk(
      {
        files,
        linesChanged,
        ...(task.attempt !== undefined ? { attempt: task.attempt } : {}),
        ...(patterns !== undefined ? { patterns } : {})
      },
      io.now()
    )
    await officeTasks.update(task.id, { risk })
    return risk
  }

  /** D120: officePr's async git, fed by the test fake when there is one, else a real `git` (no shell). */
  const gitRunForPr: GitRun = async (args, cwd) => {
    if (deps.runGit !== undefined) {
      try {
        const stdout = deps.runGit(cwd, args)
        return stdout === null ? { code: 1, stdout: '', stderr: 'git failed' } : { code: 0, stdout, stderr: '' }
      } catch (error) {
        return { code: 1, stdout: '', stderr: errorMessage(error) }
      }
    }
    return new Promise((done) => {
      execFile(
        'git',
        [...args],
        { cwd, encoding: 'utf8', windowsHide: true, timeout: PR_GIT_TIMEOUT_MS },
        (error, stdout, stderr) => {
          const code = error === null ? 0 : 1
          done({ code, stdout: stdout ?? '', stderr: stderr ?? '' })
        }
      )
    })
  }

  /** D120: officePr's gh runner over the app's own runGh (which resolves with stdout and rejects on failure). */
  const ghRunForPr: GhRun = async (args, cwd) => {
    try {
      return { code: 0, stdout: await deps.runGh(cwd, args), stderr: '' }
    } catch (error) {
      return { code: 1, stdout: '', stderr: errorMessage(error) }
    }
  }

  /**
   * D120: pushes the developer's branch and opens its PR whatever the land mode. An already open PR is refreshed
   * instead (the gh call is cheap and the person may have pressed Open PR twice). A failure is noted on the task.
   */
  const openPrForTask = async (task: OfficeTask): Promise<void> => {
    if (task.landed !== undefined) throw new Error(`Task ${task.id} was already landed: ${task.landed.message}`)
    const found = developerWorktreeOf(task)
    if (found === undefined) throw new Error('This task has no developer worktree to open a pull request from.')

    if (task.pr?.state === 'open') {
      const refreshed = await readPrStatus(found.session.cwd, task.pr.number, ghRunForPr, io.now)
      await officeTasks.update(task.id, { pr: refreshed, note: `PR #${refreshed.number} refreshed` })
      ensurePrPoll()
      return
    }

    let pr
    try {
      pr = await openPullRequest(
        {
          cwd: found.session.cwd,
          branch: found.worktree.branch,
          base: found.worktree.baseBranch,
          title: task.title,
          body: prBody(task)
        },
        gitRunForPr,
        ghRunForPr,
        io.now
      )
    } catch (error) {
      await officeTasks.update(task.id, { note: `Could not open PR: ${errorMessage(error)}` })
      throw error
    }
    await officeTasks.update(task.id, { pr, note: `Opened PR #${pr.number}` })
    addFlow(task.id, `Opened PR #${pr.number}`)
    ensurePrPoll()
  }

  /** D104: merges the developer's branch into its base from the task card and records what happened. */
  const landTaskOnce = async (task: OfficeTask, worktreeId: string, mode?: OfficeLandMode): Promise<void> => {
    if (task.landed !== undefined) throw new Error(`Task ${task.id} was already landed: ${task.landed.message}`)
    // D105: the person may want to read the changes before anything reaches the base branch.
    if (readSettings().workflow.reviewBeforeLand && task.reviewed === undefined) {
      throw new Error('Mark the changes reviewed before merging.')
    }
    // D120: 'pr' mode replaces the local merge with a pushed branch and a pull request. D121: a flow's land step wins.
    if ((mode ?? landMode()) === 'pr') {
      await openPrForTask(task)
      return
    }

    let result: MergeResult
    try {
      result = await deps.mergeWorktree(worktreeId)
    } catch (error) {
      // The merge itself failed (a dirty worktree, a git refusal): keep the reason on the task for the next reader.
      await officeTasks.update(task.id, { note: `Land failed: ${errorMessage(error)}` })
      await appendMergeReport(task.id, `failed (${errorMessage(error)})`)
      throw error
    }
    if (!result.merged) {
      const conflicts = result.conflicts ?? []
      const failure = conflicts.length > 0 ? `${result.message} Conflicts: ${conflicts.join(', ')}` : result.message
      await officeTasks.update(task.id, { note: `Land failed: ${failure}` })
      await appendMergeReport(task.id, failure)
      throw new Error(failure)
    }
    const landedBase =
      deps.store.get().worktrees?.find((candidate) => candidate.id === worktreeId)?.baseBranch ?? ''
    const landed = await officeTasks.update(task.id, {
      landed: { at: io.now(), message: result.message },
      note: `Landed: ${result.message}`
    })
    await appendMergeReport(task.id, result.message)

    // D105: the other open tasks of the same repo passed their test on an older base now: ask the Tester again.
    const tasks = await officeTasks.list()
    for (const id of testsStaleAfterLanding(tasks, landed)) {
      try {
        await officeTasks.update(id, {
          testStale: true,
          note: 'Test again: another branch was merged into the base'
        })
      } catch (error) {
        deps.onError('office stale test', error)
      }
    }

    // D122: every other task of this repo still being worked on now builds on an older base; ask its developer to
    // merge the base in. A send failure is reported and never stops the land.
    const base = landedBase.trim() || 'the base branch'
    const sessions = deps.store.get().sessions
    for (const other of tasks) {
      if (other.id === landed.id) continue
      if (!SYNC_BASE_STATUSES.includes(other.status)) continue
      if (other.landed !== undefined) continue
      if (other.developerSession === undefined) continue
      if (!sameTaskRepo(other, landed)) continue
      if (!sessions.some((session) => session.id === other.developerSession)) continue
      try {
        await sendStep(other.id, other.developerSession, 'Merge the base', syncBaseBrief(other, base, landed.title))
        await officeTasks.update(other.id, {
          syncBase: { at: io.now(), base },
          note: `Merge ${base}: ${landed.title} was merged into it`
        })
        addFlow(other.id, `Asked ${sessionNameOf(other.developerSession)} to merge ${base} into its branch`)
      } catch (error) {
        deps.onError('office sync base', error)
      }
    }

    // D145: after sync-base nudges, a land into main/master cleans up this task's sessions and worktree.
    if (isDefaultIntegrationBranch(landedBase)) {
      await runLifecycleCleanup([landed], new Set([landed.id]))
    }
  }

  const landTask = async (task: OfficeTask, mode?: OfficeLandMode): Promise<void> => {
    const session =
      task.developerSession === undefined
        ? undefined
        : deps.store.get().sessions.find((candidate) => candidate.id === task.developerSession)
    const worktreeId = session?.worktreeId
    if (worktreeId === undefined) throw new Error('This task has no developer worktree to merge.')
    if (task.status !== 'review' && task.status !== 'done') {
      throw new Error(`Task ${task.id} is ${task.status}; only work in review or done can be landed.`)
    }
    if (task.landed !== undefined) throw new Error(`Task ${task.id} was already landed: ${task.landed.message}`)
    const worktree = deps.store.get().worktrees?.find((candidate) => candidate.id === worktreeId)
    // One queue per repo (a worktree without a repo queues by its own folder), so parallel developers land in turn.
    const key = worktree?.repoId ?? worktree?.path ?? worktreeId
    return serialLand(key, () => landTaskOnce(task, worktreeId, mode))
  }

  /**
   * D120: Land all for one repo: every done task still on its own branch, oldest first, through the same serial land
   * (and the same land mode). Every task is tried; the failures come back as one message at the end.
   */
  const landAllForRepo = async (repoId: string): Promise<void> => {
    const tasks = await officeTasks.list()
    const sessions = deps.store.get().sessions
    const ready = tasks
      .filter((task) => {
        if (task.status !== 'done' || task.landed !== undefined || task.pr?.state === 'open') return false
        const repos = task.repoIds ?? (task.repoId === undefined ? [] : [task.repoId])
        if (!repos.includes(repoId)) return false
        const session = sessions.find((candidate) => candidate.id === task.developerSession)
        return session?.worktreeId !== undefined
      })
      .sort((left, right) => left.createdAt - right.createdAt)
    const failures: string[] = []
    for (const task of ready) {
      try {
        await landTask(task)
      } catch (error) {
        failures.push(`${task.title}: ${errorMessage(error)}`)
      }
    }
    if (failures.length > 0) {
      throw new Error(
        `Land all failed for ${String(failures.length)} ${failures.length === 1 ? 'task' : 'tasks'}: ${failures.join(
          '; '
        )}`
      )
    }
  }

  // ---- D120: an open PR is polled (checks, merged, closed) ---------------------------------------------------------
  let prPollTimer: ReturnType<typeof setTimeout> | null = null
  let prPollRunning = false

  const hasOpenPr = (): boolean => knownTasks.some((task) => task.pr?.state === 'open')

  /** A poll timer must never keep the app alive on its own (Node's Timeout has unref; tests use a number). */
  const unrefTimer = (timer: ReturnType<typeof setTimeout>): void => {
    const maybe = timer as unknown as { unref?: () => void }
    if (typeof maybe.unref === 'function') maybe.unref()
  }

  /** D120: reads every open PR; a newly red CI sends the developer the CI brief, merged lands and closes the task. */
  const pollOpenPrs = async (): Promise<void> => {
    const tasks = await officeTasks.list()
    for (const task of tasks) {
      const pr = task.pr
      if (pr === undefined || pr.state !== 'open') continue
      const found = developerWorktreeOf(task)
      if (found === undefined) continue
      try {
        const status = await readPrStatus(found.session.cwd, pr.number, ghRunForPr, io.now)
        // Compare with the state before this read: a CI that stays red is not sent back twice.
        const ciJustFailed = status.checks === 'fail' && pr.checks !== 'fail'
        const updated = await officeTasks.update(task.id, { pr: status })
        if (status.state === 'merged') {
          const message = `Merged PR #${status.number}`
          const landed = { at: io.now(), message }
          let closed = updated
          if (updated.status !== 'done') {
            closed = await officeTasks.update(task.id, { status: 'done', landed, note: message })
            sleepTaskSessions(closed)
          } else {
            closed = await officeTasks.update(task.id, { landed, note: message })
          }
          addFlow(task.id, message)
          // D145: a PR merged into main/master triggers the same lifecycle cleanup as a local land.
          if (isDefaultIntegrationBranch(found.worktree.baseBranch)) {
            void runLifecycleCleanup([closed], new Set([closed.id])).catch((error: unknown) =>
              deps.onError('office lifecycle cleanup after PR merge', error)
            )
          }
          continue
        }
        if (status.state === 'closed') {
          await officeTasks.update(task.id, { note: `PR #${status.number} was closed` })
          continue
        }
        if (ciJustFailed) {
          const names = status.failing ?? []
          const reason = names.length > 0 ? `CI checks failed: ${names.join(', ')}` : 'CI checks failed'
          await sendToDeveloper(updated, 'ci', reason)
        }
      } catch (error) {
        reportError('Office PR poll', error)
      }
    }
  }

  /** Schedules the 2-minute poll only while an open PR exists; the callback reschedules itself while one remains. */
  const schedulePrPoll = (): void => {
    if (!prPollRunning || prPollTimer !== null || !hasOpenPr()) return
    prPollTimer = io.setTimeout(() => {
      prPollTimer = null
      void pollOpenPrs()
        .catch((error: unknown) => deps.onError('office PR poll', error))
        .finally(() => {
          if (prPollRunning) schedulePrPoll()
        })
    }, PR_POLL_MS)
    unrefTimer(prPollTimer)
  }

  const ensurePrPoll = (): void => {
    schedulePrPoll()
  }

  /**
   * D120: opens what a task card links to, resolved in main (the renderer never names a path): its PR page when the URL
   * is http(s), or its brief file only when it sits inside the Office briefs folder.
   */
  const openTaskLink = async (
    shell: NonNullable<OfficeWiringDeps['shell']>,
    taskId: string,
    kind: 'brief' | 'pr'
  ): Promise<void> => {
    const task = await officeTasks.get(taskId)
    if (task === undefined) throw new Error(`No task with id ${taskId}.`)
    if (kind === 'pr') {
      const url = task.pr?.url.trim() ?? ''
      if (!/^https?:\/\//i.test(url)) throw new Error('This task has no pull request to open.')
      await shell.openExternal(url)
      return
    }
    const briefPath = task.briefPath?.trim() ?? ''
    if (briefPath.length === 0) throw new Error('This task has no brief file to open.')
    const root = io.resolve(briefsDir)
    const target = io.resolve(briefPath)
    const inside = target.toLowerCase().startsWith(`${root.toLowerCase()}${io.sep}`)
    if (!inside) throw new Error("The task's brief is outside the Office briefs folder.")
    await shell.openPath(target)
  }

  /** D109: a task by id or exact title (case-insensitive); an ambiguous title is refused, not guessed. */
  const resolveTask = async (reference: string): Promise<OfficeTask> => {
    const wanted = reference.trim()
    const tasks = await officeTasks.list()
    let matches = tasks.filter((task) => task.id === wanted)
    if (matches.length === 0) {
      matches = tasks.filter((task) => task.title.trim().toLowerCase() === wanted.toLowerCase())
    }
    if (matches.length === 0) throw new Error(`No task with the id or exact title "${wanted}".`)
    if (matches.length > 1) throw new Error(`More than one task is titled "${wanted}"; give its id instead.`)
    return matches[0]
  }

  const taskAction = async (taskId: string, action: OfficeTaskAction): Promise<void> => {
    const task = await officeTasks.get(taskId)
    if (task === undefined) throw new Error(`No task with id ${taskId}.`)
    if (action === 'retry') return retryTask(task)
    // A nudge keeps the task's real last step (nudgeTask restores it), so Retry still resends the work.
    if (action === 'nudge') return nudgeTask(task)
    if (action === 'reroute') return rerouteTask(task)
    if (action === 'reopen') return reopenTask(task)
    if (action === 'release') return releaseHold(task)
    if (action === 'approve-plan') return approvePlanTask(task)
    if (action === 'land') return landTask(task)
    if (action === 'continue') return continueTask(task)
    if (action === 'start') return startBacklogTask(task)
    if (action === 'mark-reviewed') return markReviewedTask(task)
    return cancelTaskAsUser(task)
  }

  /** D102: one developer's model and instructions; null (or an empty config) removes the override. */
  const setDeveloperConfig = async (sessionId: string, config: OfficeDeveloperConfig | null): Promise<void> => {
    const session = deps.store.get().sessions.find((candidate) => candidate.id === sessionId)
    if (session === undefined || session.officeRole !== 'developer') {
      throw new Error('Only an Office developer has settings of its own.')
    }
    const developers = new Map(readDeveloperConfigs())
    if (config === null || (config.model.trim() === '' && config.extraInstructions.trim() === '')) {
      developers.delete(sessionId)
    } else {
      developers.set(sessionId, {
        model: config.model.trim(),
        extraInstructions: config.extraInstructions.trim()
      })
    }
    await writeDeveloperConfigs(developers)
    // A running session was launched with the old prompt and model: restart it so the change applies now. The config
    // stays saved when the restart fails; the next start uses it.
    if (deps.getRuntime(sessionId)?.run === 'running') {
      try {
        await deps.controller.restartSession(sessionId)
      } catch (error) {
        deps.onError('office developer restart', error)
      }
    }
  }

  /** D105: a cleaned developer leaves no per-developer override behind (its next session starts from the settings). */
  const forgetDeveloperOverride = async (sessionId: string): Promise<void> => {
    const developers = new Map(readDeveloperConfigs())
    if (!developers.has(sessionId)) return
    developers.delete(sessionId)
    await writeDeveloperConfigs(developers)
  }

  /**
   * D119: forgets a session for good. A worktree's sessions are removed through Code mode, so the folder and branch stay
   * but Code mode forgets the worktree (a Tester's own worktree goes the same way as a developer's).
   */
  const removeSessionForGood = (sessionId: string): void => {
    const session = deps.store.get().sessions.find((candidate) => candidate.id === sessionId)
    if (session?.worktreeId !== undefined) deps.removeWorktree(session.worktreeId)
    else deps.removeSession(sessionId)
  }

  /** Closes a clean developer: its worktree's sessions go (folder and branch stay), or just the session. */
  const cleanupDeveloperNow = async (sessionId: string): Promise<void> => {
    await forgetDeveloperOverride(sessionId)
    // Removing (not closing) the session takes the card away; the files it wrote in its folder stay on disk.
    removeSessionForGood(sessionId)
    // D120: a cleaned developer frees a slot like a finished task does.
    await drainDeveloperQueue()
  }

  /** D105: the Clean up button; only a developer the cleanup rule lists may go, so active work is never closed. */
  const cleanupDeveloper = async (sessionId: string): Promise<void> => {
    const tasks = await officeTasks.list()
    if (!cleanableDevelopers(tasks, developerSessions()).includes(sessionId)) {
      throw new Error(
        'This developer still has work: finish or cancel its tasks, and merge its done work first.'
      )
    }
    await cleanupDeveloperNow(sessionId)
  }

  /**
   * D105: starts the adviser's conversation over: its session is forgotten and a new one is created from the same
   * knowledge hub (and the project memory, which lives in the Tech Lead's hub). No task is touched.
   * D118: Tester has no singleton — Fresh is refused (ticket Testers stay until Stop team / task cleanup).
   */
  const freshAdvisor = async (role: OfficeAdvisorRole): Promise<void> => {
    if (!advisorRoles().includes(role)) throw new Error('That role is not an active adviser.')
    if (role === 'tester') {
      throw new Error(
        'Tester has no shared session to refresh. Ticket Testers are named "Tester · <ticket>" and start when a test task is handed off.'
      )
    }
    const current = sessionsApi.findAdvisor(role)?.id
    if (current !== undefined) deps.removeSession(current)
    await service.ensureAdvisor(role)
  }

  /**
   * D120: "Summarize and start fresh": first the adviser writes what future-it needs into its hub, then only a
   * successful summary starts a fresh conversation. A failed ask keeps the session exactly as it was.
   */
  const summarizeFreshAdvisor = async (role: OfficeAdvisorRole): Promise<void> => {
    if (role === 'tester') {
      throw new Error(
        'Tester has no shared session to summarize. Ticket Testers are named "Tester · <ticket>" and start when a test task is handed off.'
      )
    }
    if (!advisorRoles().includes(role)) throw new Error('That role is not an active adviser.')
    const file = `conversation-${localDate(io.now())}.md`
    const answer = await askRole(
      role,
      'pm',
      `Write a summary of what you know from this conversation that future you needs (decisions, conventions, open threads) into your knowledge hub's manual/ folder as ${file}, then answer DONE.`
    )
    // D119: a queued or unreadable answer is an askRole failure, so reaching here means the file was written.
    if (answer.trim().length === 0) throw new Error('The adviser gave no summary answer.')
    await freshAdvisor(role)
  }

  /** D111: destroys adviser sessions only; developers are untouched. D118: removes every Tester session, not one. */
  const resetAdvisors = async (): Promise<void> => {
    for (const role of advisorRoles()) {
      if (role === 'tester') {
        // D119: a Tester's own worktree is forgotten through Code mode, so its folder and branch stay.
        for (const session of deps.store.get().sessions.filter((candidate) => candidate.officeRole === 'tester')) {
          removeSessionForGood(session.id)
        }
        continue
      }
      const sessionId = sessionsApi.findAdvisor(role)?.id
      if (sessionId !== undefined) deps.removeSession(sessionId)
    }
  }

  // ---- D105: saved templates, release notes, GitHub issues ----------------------------------------------------------
  const saveTemplate = async (taskId: string): Promise<void> => {
    const task = await officeTasks.get(taskId)
    if (task === undefined) throw new Error(`No task with id ${taskId}.`)
    const template: OfficeTaskTemplate = {
      id: io.newId(),
      title: task.title,
      description: task.description,
      ...(task.repoId !== undefined ? { repoId: task.repoId } : {}),
      ...(task.priority !== undefined ? { priority: task.priority } : {})
    }
    // The newest 50 win: templates are a shortcut list, not a history.
    await writeTemplates([...readTemplates(), template].slice(-TEMPLATES_MAX))
  }

  const deleteTemplate = async (templateId: string): Promise<void> => {
    const templates = readTemplates()
    if (!templates.some((template) => template.id === templateId)) return
    await writeTemplates(templates.filter((template) => template.id !== templateId))
  }

  /** D105: release notes from the reports of the tasks finished in the last `days`, saved under office/release-notes. */
  const releaseNotes = async (days: number): Promise<OfficeReleaseNotes> => {
    const now = io.now()
    const from = now - days * 24 * 60 * 60 * 1000
    const tasks = await officeTasks.list()
    const repos = officeRepos()
    const noted: ReleaseNoteTask[] = []
    for (const task of tasks) {
      if (task.status !== 'done' || task.report === undefined) continue
      if (task.updatedAt < from || task.updatedAt > now) continue
      // Read the file directly: building notes must not mark the person's inbox as read.
      const text = await io.readFile(io.join(reportsDir, `${officeFileId(task.id)}.md`))
      const repoName = task.repoId === undefined ? undefined : repos.find((repo) => repo.id === task.repoId)?.name
      noted.push({
        id: task.id,
        title: task.title,
        ...(repoName !== undefined ? { repoName } : {}),
        doneAt: task.updatedAt,
        report: text ?? task.report.summary
      })
    }
    const markdown = buildReleaseNotes({ tasks: noted, from, to: now })
    const path = io.join(releaseNotesDir, `${localDate(now)}-${days}d.md`)
    await io.mkdir(releaseNotesDir)
    await io.writeFile(path, markdown)
    return { markdown, path, taskCount: noted.length }
  }

  /**
   * D105: the open GitHub issues of an office repo become backlog tasks; a re-import updates the tasks still in the
   * backlog and never duplicates one. gh's own failure is one plain sentence for the person.
   */
  const importIssues = async (repoId: string): Promise<void> => {
    const repo = officeRepos().find((candidate) => candidate.id === repoId)
    if (repo === undefined) throw new Error('That repository is not one of the office repos.')
    let stdout: string
    try {
      stdout = await deps.runGh(repo.path, GH_ISSUE_LIST_ARGS)
    } catch {
      throw new Error('GitHub CLI is not set up')
    }
    const plan = planIssueImport(await officeTasks.list(), parseGhIssues(stdout), repoId)
    for (const issue of plan.create) {
      // D121/D122: an imported issue follows the person's flow when a route matches it, copied onto the task.
      const flowRoute = flowRouteForNewTask({ title: issue.title, description: issue.description })
      const flowVersion = flowRoute === undefined ? undefined : flowVersionForNewTask()
      await officeTasks.create({
        title: issue.title,
        description: issue.description,
        origin: 'user',
        backlog: true,
        repoId,
        ...(flowRoute !== undefined ? { flowRouteId: flowRoute.id, flowRoute } : {}),
        ...(flowVersion !== undefined ? { flowVersion } : {}),
        issue: issue.issue
      })
    }
    for (const change of plan.update) {
      await officeTasks.update(change.taskId, { title: change.title, description: change.description })
    }
  }

  /** D105: sets one task's priority (0..3); the store keeps the task and adds no note (a sort key, not an event). */
  const setTaskPriority = async (taskId: string, priority: OfficeTaskPriority): Promise<void> => {
    await officeTasks.update(taskId, { priority })
  }

  /**
   * D120: Jira tickets become backlog tasks, one per ticket id that has no task yet (a re-import never duplicates).
   * Jira is off until the person writes a guide, because Office cannot read or comment without one.
   */
  const importJira = async (rawTicketIds: unknown, repoId: string | null | undefined): Promise<void> => {
    if (!jiraEnabled()) throw new Error('Write a Jira guide in Office setup first.')
    const ticketIds = asJiraTicketIds(rawTicketIds)
    const repo = repoId === null || repoId === undefined ? undefined : requireOfficeRepo(repoId)
    const existing = new Set(
      (await officeTasks.list())
        .flatMap((task) => (task.ticketId === undefined ? [] : [task.ticketId.trim()]))
        .filter((id) => id.length > 0)
    )
    for (const ticketId of ticketIds) {
      // A task that already names this ticket is the ticket's task, whatever its status.
      if (existing.has(ticketId)) continue
      const description = `Jira ticket ${ticketId}. Read it with the Jira guide in your brief before planning.`
      // D121/D122: an imported ticket follows the person's flow when a route matches it, copied onto the task.
      const flowRoute = flowRouteForNewTask({ title: ticketId, description })
      const flowVersion = flowRoute === undefined ? undefined : flowVersionForNewTask()
      await officeTasks.create({
        title: ticketId,
        description,
        origin: 'user',
        backlog: true,
        ticketId,
        ...(flowRoute !== undefined ? { flowRouteId: flowRoute.id, flowRoute } : {}),
        ...(flowVersion !== undefined ? { flowVersion } : {}),
        ...(repo !== undefined ? { repoId: repo.id } : {})
      })
      existing.add(ticketId)
    }
  }

  /** D102: adds the repo to SessionDeck's list (Code mode sees it too) and then to the office repos. */
  const addRepo = async (folder: string): Promise<void> => {
    const repo = await deps.addRepo(folder)
    const settings = readSettings()
    if (settings.repoIds.includes(repo.id)) return
    const repoIds = [...settings.repoIds, repo.id].slice(-OFFICE_REPOS_MAX)
    await settingsStore.write({ ...settings, repoIds })
  }

  /** D102: removes it from the office list only; its worktrees, sessions and files stay in Code mode. */
  const removeRepo = async (repoId: string): Promise<void> => {
    const settings = readSettings()
    if (!settings.repoIds.includes(repoId)) return
    await settingsStore.write({ ...settings, repoIds: settings.repoIds.filter((id) => id !== repoId) })
  }

  // ---- D103: knowledge builds (Jarvis scans one folder into every adviser's hub) -----------------------------------
  /** A build scans a real folder, named by a full path; anything else would send Jarvis to a folder we cannot vouch for. */
  const checkedBuildFolder = async (raw: string): Promise<string> => {
    const folder = raw.trim()
    if (!isAbsolute(folder) || !(await io.exists(folder))) throw new Error(`The folder ${folder} does not exist.`)
    return folder
  }

  /** One role's knowledge destination: every active adviser, and the Developer (its hub holds the coding conventions). */
  const knowledgeTargetFor = async (role: OfficeRole): Promise<KnowledgeTarget> => {
    const roleTemplate = template(role)
    return {
      role,
      title: roleTemplate.title,
      summary: roleTemplate.summary,
      hubPath: await knowledgeHub.ensure(roleTemplate.hubFolder)
    }
  }

  /**
   * D103: what Jarvis's office_build_knowledge calls. Every active adviser plus the Developer gets a hub: the notes are
   * written for each role's own questions, so each role starts from what it needs.
   */
  const startKnowledgeBuild = async (rawFolder: string): Promise<string> => {
    const folder = await checkedBuildFolder(rawFolder)
    const targets: KnowledgeTarget[] = []
    for (const role of advisorRoles()) targets.push(await knowledgeTargetFor(role))
    targets.push(await knowledgeTargetFor('developer'))
    // Marked building only once every hub exists: a failed hub must not leave a build on the screen that never ran.
    await knowledgeStore.start(folder)
    return buildKnowledgeInstruction({ folder, targets })
  }

  /** D103: what Jarvis's office_knowledge_done calls; the notice names the folder so the person knows what is ready. */
  const finishKnowledgeBuild = async (rawFolder: string, summary: string): Promise<string> => {
    const recorded = await knowledgeStore.finish(rawFolder, summary)
    deps.notify('Office: knowledge ready', basename(recorded.folder))
    return 'Recorded. The advisers will read the new notes from their INDEX.md.'
  }

  /**
   * D103: the Build knowledge button and IPC. It only asks Jarvis to run the build: office_build_knowledge marks the
   * folder building when Jarvis starts, so a request that never reaches Jarvis leaves no false "building" on screen.
   */
  const askJarvisToBuildKnowledge = async (folder: string): Promise<void> => {
    const entries = await knowledgeStore.list()
    if (entries.some((entry) => entry.status === 'building' && sameFolder(entry.folder, folder))) {
      throw new Error('Jarvis is already building the knowledge for this folder.')
    }
    const checked = await checkedBuildFolder(folder)
    try {
      await deps.askJarvis(
        `Build the Office knowledge from ${checked}: call office_build_knowledge with that folder and follow its instructions, then call office_knowledge_done.`
      )
    } catch (error) {
      throw new Error(`Could not reach Jarvis: ${errorMessage(error)}`)
    }
  }

  const knowledgeApi: OfficeKnowledgeApi = {
    startBuild: (folder) => startKnowledgeBuild(folder),
    finishBuild: (folder, summary) => finishKnowledgeBuild(folder, summary)
  }

  // ---- D105: budget caps and Claude's usage limit ---------------------------------------------------------------
  /** A task in one of these is spending (or would be): a pause can only stop active work. */
  const PAUSABLE_STATUSES: readonly OfficeTaskStatus[] = [
    'planning',
    'assigned',
    'in-progress',
    'pending-question',
    'review'
  ]

  /** The task and its active sub-tasks with their breach: one user task's work is paused as a whole. */
  async function pauseForBudget(breaches: readonly BudgetBreach[], tasks: readonly OfficeTask[]): Promise<void> {
    const byId = new Map(tasks.map((task) => [task.id, task]))
    const now = io.now()
    const paused = new Map<string, BudgetBreach>()
    for (const breach of breaches) {
      const task = byId.get(breach.taskId)
      if (task === undefined) continue
      for (const candidate of [task, ...tasks.filter((entry) => entry.parentId === task.id)]) {
        if (!PAUSABLE_STATUSES.includes(candidate.status)) continue
        // A paused task waits for the person already: pausing it again would only rewrite the same card.
        if (candidate.paused !== undefined) continue
        paused.set(candidate.id, breach)
      }
    }
    if (paused.size === 0) return

    for (const [id, breach] of paused) {
      budgetPauses.set(id, breach.reason)
      try {
        await officeTasks.update(id, {
          // D120: the scope is kept on the task, so Continue after a restart still knows the day was the cause.
          paused: { reason: 'budget', at: now, scope: breach.reason },
          note: 'Paused: the budget was reached'
        })
      } catch (error) {
        reportError('Office budget', error)
      }
    }

    // Stop the developers before they notice the pause: the same Esc Cancel uses.
    const sessions = new Set<string>()
    for (const id of paused.keys()) {
      const developerSession = byId.get(id)?.developerSession
      if (developerSession !== undefined) sessions.add(developerSession)
    }
    for (const sessionId of sessions) {
      try {
        await deps.runJarvisTool('press_keys', { session: sessionId, keys: ['esc'] })
      } catch (error) {
        deps.onError('office budget stop', error)
      }
    }

    const announced = new Set<string>()
    for (const breach of breaches) {
      if (announced.has(breach.taskId)) continue
      announced.add(breach.taskId)
      const title = byId.get(breach.taskId)?.title ?? breach.taskId
      deps.notify(
        'Office: budget reached',
        `${title} — $${breach.spent.toFixed(2)} / $${breach.cap.toFixed(2)}`
      )
      deps.playSound('office-question')
    }
  }

  /** D120: a root task has work of its own or of its sub-tasks (a day breach is charged only to those). */
  function hasAnySession(task: OfficeTask, tasks: readonly OfficeTask[]): boolean {
    if (task.developerSession !== undefined || task.testerSession !== undefined) return true
    return tasks.some(
      (child) =>
        child.parentId === task.id && (child.developerSession !== undefined || child.testerSession !== undefined)
    )
  }

  /**
   * D120: the budget breaches, with the adviser ask windows counted in a task's spend and the advisers' sessions in the
   * day's spend (officeBudget.budgetBreaches cannot take them).
   */
  function spendBreaches(
    tasks: readonly OfficeTask[],
    budget: OfficeSettingsFile['budget'],
    now: number,
    dayStart: number
  ): readonly BudgetBreach[] {
    const dayCap = dayCapInForce()
    const dayTotal = dayCap > 0 ? daySpend(tasks, deps.turnsOf, dayStart, now, currentAdviserSessions()) : 0
    const overDay = dayCap > 0 && dayTotal >= dayCap
    const breaches: BudgetBreach[] = []
    for (const task of tasks) {
      if (task.parentId !== undefined) continue
      if (!PAUSABLE_STATUSES.includes(task.status)) continue
      if (task.paused !== undefined) continue

      const cap = task.budgetUsd ?? budget.perTaskUsd
      if (cap > 0) {
        const spent = taskSpend(task, tasks, deps.turnsOf, now, windowsFor(task.id))
        if (spent !== undefined && spent >= cap) {
          breaches.push({ taskId: task.id, reason: 'task', spent, cap })
          continue
        }
      }
      if (overDay && hasAnySession(task, tasks)) {
        breaches.push({ taskId: task.id, reason: 'day', spent: dayTotal, cap: dayCap })
      }
    }
    return breaches
  }

  /** D120: the person hears once when a task (or the day) reaches the warning share, not again after every turn. */
  async function warnBudgets(
    tasks: readonly OfficeTask[],
    budget: OfficeSettingsFile['budget'],
    now: number,
    dayStart: number
  ): Promise<void> {
    const dayCap = dayCapInForce()
    if (dayCap > 0 && dayWarningDay !== dayStart) {
      const total = daySpend(tasks, deps.turnsOf, dayStart, now, currentAdviserSessions())
      if (budgetWarn(total, dayCap)) {
        dayWarningDay = dayStart
        deps.notify('Office: budget warning', "Office used 80% of today's budget")
      }
    }
    for (const task of tasks) {
      if (task.parentId !== undefined) continue
      if (!PAUSABLE_STATUSES.includes(task.status) || task.paused !== undefined) continue
      if (task.budgetWarned === true) continue
      const cap = task.budgetUsd ?? budget.perTaskUsd
      if (cap <= 0) continue
      const spent = taskSpend(task, tasks, deps.turnsOf, now, windowsFor(task.id))
      if (spent === undefined || !budgetWarn(spent, cap)) continue
      try {
        await officeTasks.update(task.id, { budgetWarned: true })
        deps.notify('Office: budget warning', `${task.title} used 80% of its budget`)
      } catch (error) {
        deps.onError('office budget warning', error)
      }
    }
  }

  /**
   * D122: an unanswered flow approval whose timeout came counts as a yes, through the same path a person's answer
   * takes. Only flow approvals expire (a risk approval has no expiresAt), so the risk gate is never bypassed here.
   */
  async function answerExpiredApprovals(): Promise<void> {
    const expired = await questionHub.expired(io.now())
    const flowApprovals = expired.filter(
      (question) => question.flow !== undefined && question.context.startsWith('[flow approval]')
    )
    if (flowApprovals.length === 0) return
    try {
      await applyAnswers(
        flowApprovals.map((question) => ({
          questionId: question.id,
          selected: ['yes'],
          text: EXPIRED_APPROVAL_ANSWER
        }))
      )
    } catch (error) {
      // A question answered by the person between the read and the write must not stop the budget check.
      deps.onError('office expired approval', error)
    }
  }

  /** D105: one budget check, on its timer; a task paused by it is never paused twice (the helper skips paused tasks). */
  async function checkBudget(): Promise<void> {
    // D122: an approval that timed out moves its flow on before the spend is checked.
    await answerExpiredApprovals()
    // D120: the periodic check also lets queued work start if a slot has freed (a crash or a manual close).
    await drainDeveloperQueue()
    const now = io.now()
    const dayStart = localDayStart(now)
    const budget = readSettings().budget
    const tasks = await officeTasks.list()
    await warnBudgets(tasks, budget, now, dayStart)
    const breaches = spendBreaches(tasks, budget, now, dayStart)
    if (breaches.length === 0) return
    await pauseForBudget(breaches, tasks)
  }

  let budgetTimer: ReturnType<typeof setTimeout> | null = null
  let budgetRunning = false
  let stuckTimer: ReturnType<typeof setTimeout> | null = null
  let stuckRunning = false
  /** D119: tasks whose missing-owner recovery already failed, so the banner hears it once, not every minute. */
  const stuckOwnerErrors = new Set<string>()

  const scheduleBudgetCheck = (): void => {
    budgetTimer = io.setTimeout(() => {
      budgetTimer = null
      void checkBudget()
        .catch((error: unknown) => deps.onError('office budget', error))
        .finally(() => {
          if (budgetRunning) scheduleBudgetCheck()
        })
    }, BUDGET_CHECK_MS)
  }

  /**
   * D144: a brand-new office (no config.json and no tasks.json yet) starts from `deps.newOfficeSettings` (Economy
   * models). An office that already has either keeps what it has; a failed write keeps the defaults for this run.
   */
  const seedNewOffice = async (): Promise<void> => {
    if (deps.newOfficeSettings === undefined) return
    try {
      if (io.readFileSync(io.join(officeDir, 'config.json')) !== null || io.readFileSync(tasksPath) !== null) return
      await settingsStore.write(deps.newOfficeSettings())
    } catch (error) {
      deps.onError('office new settings', error)
    }
  }

  // ---- D143: auto recovery ------------------------------------------------------------------------------------------
  /** D143: the latest temporary error per session (overloaded API, 5xx, timeout), with the retries sent for it. */
  const agentErrors = new Map<string, AgentErrorState>()
  /** D143: tasks whose working owner was interrupted for a hang (once); `notified` = then left for the person. */
  const hangs = new Map<string, { readonly at: number; readonly notified: boolean }>()
  /** D143: "waiting for input" notices already given, by task and the moment the session started waiting. */
  const inputNotices = new Set<string>()
  /** D143: a failed automatic quota resume (by task) or adviser summary (by role) waits AUTO_RETRY_BACKOFF_MS. */
  const autoFailures = new Map<string, number>()
  const backingOff = (key: string, now: number): boolean => now - (autoFailures.get(key) ?? Number.NEGATIVE_INFINITY) < AUTO_RETRY_BACKOFF_MS

  const stuckMarker = (role: OfficeAdvisorRole, message: string, now: number, stage: number): OfficeTaskStuck => ({
    role,
    message,
    at: now,
    count: stage
  })

  /** D144: a pause by the per-day budget continues by itself on the next local day (a per-task cap stays manual). */
  const resumeDayBudgetIfDue = async (task: OfficeTask, now: number): Promise<void> => {
    const paused = task.paused
    if (paused?.reason !== 'budget' || paused.scope !== 'day' || task.lastStep === undefined) return
    if (!dayBudgetPauseDue(paused.at, now) || backingOff(`day:${task.id}`, now)) return
    try {
      await continueTask(task)
      addFlow(task.id, 'Auto recovery: a new day started, so the day budget is free again and the task continued')
    } catch (error) {
      autoFailures.set(`day:${task.id}`, now)
      reportError('Office day budget continue', error)
    }
  }

  /** D143: a task paused by a usage limit continues once its window reset, without waiting for the reset notice. */
  const resumeQuotaPauseIfDue = async (task: OfficeTask, now: number, useOpencodeWindow: boolean): Promise<void> => {
    const paused = task.paused
    if (paused?.reason !== 'quota' || task.lastStep === undefined) return
    const agent = deps.store.get().sessions.find((session) => session.id === task.lastStep?.sessionId)?.agent
    const opencode = useOpencodeWindow ? (deps.opencodeQuota?.() ?? null) : null
    if (!quotaPauseDue({ pausedAt: paused.at, agent, claudeResetAt: deps.claudeResetAt?.() ?? null, opencode, now })) return
    if (backingOff(`quota:${task.id}`, now)) return
    limitedSessions.delete(task.lastStep.sessionId)
    try {
      await continueTask(task)
      addFlow(task.id, 'Auto recovery: the usage limit reset, so the task continued')
    } catch (error) {
      // Reported once per backoff, not every minute. Continue clears the pause first, so the ladder takes it from here.
      autoFailures.set(`quota:${task.id}`, now)
      reportError('Office quota continue', error)
    }
  }

  /**
   * D143: a working owner whose screen stayed quiet for HANG_QUIET_MS: Esc, then "continue" once. Still hung after as
   * long again: the task is marked stuck and the person is told once.
   */
  const recoverHang = async (task: OfficeTask, sessionId: string, now: number): Promise<void> => {
    const runtime = deps.getRuntime(sessionId)
    const hung = isHung({
      activity: runtime?.activity,
      lastOutputAt: deps.lastOutputAt?.(sessionId),
      activityAt: runtime?.activityAt,
      now
    })
    const hang = hangs.get(task.id)
    if (!hung) {
      if (hang !== undefined && !hang.notified) hangs.delete(task.id)
      return
    }
    if (hang === undefined) {
      hangs.set(task.id, { at: now, notified: false })
      try {
        await deps.runJarvisTool('press_keys', { session: sessionId, keys: ['esc'] })
        await io.sleep(HANG_ESC_SETTLE_MS)
        // 'now': the interrupted turn may still read as working, and a queued prompt would wait for a Stop that never comes.
        await deps.runJarvisTool('send_prompt', { session: sessionId, text: HANG_CONTINUE_PROMPT, when: 'now' })
      } catch (error) {
        deps.onError('office hang recovery', error)
      }
      const minutes = String(Math.round(HANG_QUIET_MS / 60_000))
      await officeTasks.update(task.id, {
        note: `Auto recovery: no screen output for ${minutes}m while working; interrupted it and asked it to continue`
      })
      addFlow(task.id, `Auto recovery: ${sessionNameOf(sessionId)} hung; interrupted and asked to continue`)
      return
    }
    if (hang.notified || now - hang.at < HANG_QUIET_MS) return
    hangs.set(task.id, { at: hang.at, notified: true })
    const reason = 'Hung again after an automatic interrupt; left for the person'
    await officeTasks.update(task.id, {
      stuck: stuckMarker(task.ownerRole ?? 'pm', reason, now, STAGE_LEFT),
      note: `Auto recovery: ${reason}`
    })
    deps.notify(`Office: ${task.title} is stuck`, reason)
    deps.playSound('office-question')
  }

  /** D143: a session waiting at a prompt or menu is never typed into; the person is told once per wait. */
  const noticeWaitingForInput = async (task: OfficeTask, sessionId: string, now: number): Promise<void> => {
    const since = deps.getRuntime(sessionId)?.activityAt ?? task.lastStep?.at ?? task.updatedAt
    if (now - since < STUCK_NUDGE_MS) return
    const key = `${task.id}:${String(since)}`
    if (inputNotices.has(key)) return
    inputNotices.add(key)
    const reason = `${sessionNameOf(sessionId)} is waiting for input in its terminal`
    await officeTasks.update(task.id, { note: `Auto recovery: ${reason}; nothing was typed into it` })
    addFlow(task.id, `Auto recovery: ${reason}`)
    deps.notify(`Office: ${task.title} needs you`, `${reason}. Open the session to answer it.`)
    deps.playSound('office-question')
  }

  /**
   * D143: an idle owner whose last turn ended on a temporary error gets "continue" after 1, 3, then 10 minutes.
   * true = handled here (a retry was sent or one is still waiting), so the stuck ladder holds off.
   */
  const retryAgentError = async (task: OfficeTask, sessionId: string, now: number): Promise<boolean> => {
    const state = agentErrors.get(sessionId)
    const decision = apiRetryDecision(state, now)
    if (decision === 'none' || decision === 'exhausted' || state === undefined) return false
    if (decision === 'wait') return true
    const attempt = state.retries + 1
    agentErrors.set(sessionId, { ...state, retries: attempt, retriedAt: now })
    try {
      await sendOfficeText(task.id, sessionId, apiRetryPrompt(task.id, state.reason, attempt), task.id)
    } catch (error) {
      deps.onError('office api retry', error)
    }
    const total = String(API_RETRY_DELAYS_MS.length)
    await officeTasks.update(task.id, {
      note: `Auto recovery: retry ${String(attempt)}/${total} after a temporary error (${state.reason})`
    })
    addFlow(task.id, `Auto recovery: retry ${String(attempt)}/${total} → ${sessionNameOf(sessionId)}`)
    return true
  }

  /**
   * D143: the stuck ladder for an idle owner: nudge, resend the last step, then the PM (or, for a PM-owned task, the
   * person), then a slow check every 30 minutes (3 at most). Each move is a task note and an activity line.
   */
  const climbStuckLadder = async (task: OfficeTask, now: number, ownerActivityAt: number | undefined): Promise<void> => {
    // The owner's own last turn counts as progress too: each move waits for 5 quiet minutes after it.
    const lastAt = Math.max(task.lastStep?.at ?? task.updatedAt, ownerActivityAt ?? Number.NEGATIVE_INFINITY)
    const stage = task.stuck?.count ?? 0
    const decision = nextStuckAction({
      idleMs: now - lastAt,
      sinceMarkMs: now - Math.max(task.stuck?.at ?? lastAt, ownerActivityAt ?? Number.NEGATIVE_INFINITY),
      stage,
      pmOwned: isPmOwned(task)
    })
    if (decision.action === 'none') return
    const role = task.ownerRole ?? task.stuck?.role ?? 'pm'
    const minutes = String(Math.round((now - lastAt) / 60_000))
    if (decision.action === 'reroute') {
      await officeTasks.update(task.id, {
        // The PM's own ladder starts from the beginning (a stored marker needs a stage of 1 or more).
        stuck: null,
        ownerRole: null,
        note: `Stuck watchdog: handed to the PM after ${role} stayed idle for ${minutes}m`
      })
      addFlow(task.id, `Stuck watchdog: handed to the PM (${role} stayed idle)`)
      const refreshed = await officeTasks.get(task.id)
      if (refreshed === undefined) return
      try {
        await service.ensureAdvisor('pm')
        await sendBriefToPm(briefDeps, refreshed)
      } catch (error) {
        deps.onError('office stuck reroute', error)
      }
      return
    }
    if (decision.action === 'notify') {
      const reason = `No progress for ${minutes}m; left for the person`
      await officeTasks.update(task.id, {
        stuck: stuckMarker(role, reason, now, decision.stage),
        note: 'Stuck watchdog: waiting for the person'
      })
      addFlow(task.id, 'Stuck watchdog: left for the person')
      // D120: the person is told once, when the ladder reaches them, so a stuck task is not silent.
      deps.notify(`Office: ${task.title} is stuck`, reason)
      deps.playSound('office-question')
      return
    }
    const words =
      decision.action === 'nudge'
        ? { message: 'nudged the owner', note: `nudged ${role}` }
        : decision.action === 'resend'
          ? { message: 'resent the last step', note: `resent the last step to ${role}` }
          : {
              message: `slow check ${String(decision.stage - STAGE_LEFT)}/${String(STUCK_SLOW_CHECKS_MAX)}`,
              note: `slow check ${String(decision.stage - STAGE_LEFT)} on ${role}`
            }
    try {
      if (decision.action === 'resend') await resendLastStep(task)
      else await nudgeTask(task)
    } catch (error) {
      deps.onError('office stuck nudge', error)
    }
    // A slow check keeps "left for the person" in the message so the card still says the person is needed.
    const left = decision.action === 'slow-check' ? '; left for the person' : ''
    await officeTasks.update(task.id, {
      stuck: stuckMarker(role, `No progress for ${minutes}m; ${words.message}${left}`, now, decision.stage),
      note: `Stuck watchdog: ${words.note}`
    })
    addFlow(task.id, `Stuck watchdog: ${words.note}`)
  }

  /** D144: reminders already given, by task, oldest open question and stage; stalled-wait notices by task + blockers. */
  const remindersGiven = new Set<string>()
  const waitNoticesGiven = new Set<string>()

  /** D144: one reminder per task when its oldest open question has waited 1 hour, and one more at 4 hours. */
  const remindOpenQuestions = async (tasks: readonly OfficeTask[], now: number): Promise<void> => {
    const open = (await questionHub.list()).filter((question) => question.status === 'open')
    for (const task of tasks.filter((candidate) => candidate.status === 'pending-question')) {
      const mine = questionsForTask(open, task)
      const oldest = mine.reduce<number | undefined>((min, question) => (min === undefined || question.createdAt < min ? question.createdAt : min), undefined)
      if (oldest === undefined) continue
      const stage = questionReminderStage(oldest, now)
      if (stage === 0) continue
      const key = `${task.id}:${String(oldest)}:${String(stage)}`
      if (remindersGiven.has(key)) continue
      remindersGiven.add(key)
      deps.notify(`Office: ${task.title} waits for you`, questionReminderBody(mine.length, now - oldest))
      deps.playSound('office-question')
      addFlow(task.id, `Reminder ${String(stage)}: ${String(mine.length)} open question(s) still wait for the person`)
    }
  }

  /** D144: a task waiting behind work that cannot move by itself gets one note and one notice (per set of blockers). */
  const noticeStalledWaits = async (tasks: readonly OfficeTask[]): Promise<void> => {
    for (const wait of stalledWaits(tasks, { slotsFull: !developerSlotFree() })) {
      const key = `${wait.taskId}:${wait.blockers.map((blocker) => blocker.id).sort().join(',')}`
      if (waitNoticesGiven.has(key)) continue
      waitNoticesGiven.add(key)
      const text = stalledWaitText(wait)
      const title = tasks.find((task) => task.id === wait.taskId)?.title ?? wait.taskId
      await officeTasks.update(wait.taskId, { note: text })
      addFlow(wait.taskId, text)
      deps.notify(`Office: ${title} is waiting`, text)
    }
  }

  /**
   * The 1-minute watchdog (D119, D143). A quota pause past its reset continues; a working owner is only checked for a
   * hang; a waiting one is never typed into; a temporary error is retried first; otherwise the stuck ladder runs. A
   * missing owner is stuck too: a test task gets its ticket Tester recreated, anything else goes back to the PM once.
   */
  const checkStuckOwners = async (): Promise<void> => {
    const now = io.now()
    const recovery = readSettings().recovery
    const tasks = await officeTasks.list()
    const sessionExists = (id: string): boolean =>
      deps.store.get().sessions.some((session) => session.id === id)
    // D144: the person's open questions and the work waiting behind stalled tasks are never silent.
    try {
      if (recoveryOn(recovery, 'questionReminders')) await remindOpenQuestions(tasks, now)
      await noticeStalledWaits(tasks)
    } catch (error) {
      deps.onError('office reminders', error)
    }
    for (const task of tasks) {
      if (task.status === 'done' || task.status === 'cancelled' || task.status === 'backlog') continue
      try {
        if (task.paused !== undefined) {
          await resumeQuotaPauseIfDue(task, now, recoveryOn(recovery, 'opencodeWindow'))
          if (recoveryOn(recovery, 'resumeDayBudget')) await resumeDayBudgetIfDue(task, now)
          continue
        }
        if (task.status === 'pending-question') continue
        if (task.ownerRole === undefined && task.lastStep === undefined) continue
        const sessionId = ownerSessionId(task)
        // D119: no session (none was ever made, or the one bound was removed) is stuck, not "nothing to do".
        if (sessionId === undefined || !sessionExists(sessionId)) {
          if (now - (task.lastStep?.at ?? task.updatedAt) >= STUCK_NUDGE_MS) {
            await recoverMissingOwner(task, task.ownerRole ?? task.stuck?.role ?? 'pm')
          }
          continue
        }
        const ownerRuntime = deps.getRuntime(sessionId)
        const activityNow = ownerRuntime?.activity
        if (activityNow === 'working') {
          if (recoveryOn(recovery, 'hangCheck')) await recoverHang(task, sessionId, now)
          continue
        }
        if (hangs.get(task.id)?.notified !== true) hangs.delete(task.id)
        if (activityNow === 'needs-input') {
          await noticeWaitingForInput(task, sessionId, now)
          continue
        }
        if (recoveryOn(recovery, 'retryApiErrors') && (await retryAgentError(task, sessionId, now))) continue
        await climbStuckLadder(task, now, ownerRuntime?.activityAt)
      } catch (error) {
        // One task's failure never stops the others, and the timer keeps running.
        deps.onError('office stuck watch', error)
      }
    }
  }

  /** D119: a task whose owner session is gone is stuck: re-brief its ticket Tester, or send it back to PM once. */
  const recoverMissingOwner = async (task: OfficeTask, role: string): Promise<void> => {
    try {
      const now = io.now()
      if (task.intent === 'test' && advisorRoles().includes('tester')) {
        const tester = await ensureTesterForTask(task)
        const folder = deps.store.get().sessions.find((session) => session.id === tester.sessionId)?.cwd
        const brief = buildTesterOwnedBrief(
          { ...task, intent: 'test', ownerRole: 'tester', testerSession: tester.sessionId },
          folder,
          'Resume the test work and report pass/fail with evidence',
          'Test-only: do not implement features; do not tour BA/SA/DBA'
        )
        await officeTasks.update(task.id, {
          testerSession: tester.sessionId,
          ownerRole: 'tester',
          stuck: {
            role: 'tester',
            message: `Owner missing; the Tester was recreated`,
            at: now,
            count: (task.stuck?.count ?? 0) + 1
          },
          note: 'Stuck watchdog: recreated the missing Tester'
        })
        await sendStep(task.id, tester.sessionId, 'Tester brief (recovered)', brief)
        return
      }
      await officeTasks.update(task.id, {
        stuck: {
          role: task.ownerRole ?? 'pm',
          message: `Owner missing; rerouted to PM`,
          at: now,
          count: (task.stuck?.count ?? 0) + 1
        },
        ownerRole: null,
        note: `Stuck watchdog: owner (${role}) was missing; rerouted to PM`
      })
      const refreshed = await officeTasks.get(task.id)
      if (refreshed !== undefined) {
        await service.ensureAdvisor('pm')
        await sendBriefToPm(briefDeps, refreshed)
      }
    } catch (error) {
      // Never throw out of the timer every minute: the same task's recovery failure is reported once.
      if (!stuckOwnerErrors.has(task.id)) {
        stuckOwnerErrors.add(task.id)
        reportError('office stuck owner', error)
      }
    }
  }

  const scheduleStuckWatch = (): void => {
    stuckTimer = io.setTimeout(() => {
      stuckTimer = null
      void checkStuckOwners()
        .catch((error: unknown) => deps.onError('office stuck watch', error))
        .finally(() => {
          if (stuckRunning) scheduleStuckWatch()
        })
    }, STUCK_WATCH_MS)
  }

  // ---- D123: the PM's 15-minute round and the idle Office sessions -------------------------------------------------
  let pmRoundTimer: ReturnType<typeof setTimeout> | null = null
  let pmRoundRunning = false
  /** D143: what the board looked like at the PM's last round; the same board again skips the round. */
  let lastPmRoundSignature: string | undefined

  /**
   * D143: one idle adviser with a long conversation (ADVISER_FRESH_AT_TURNS+) is summarized into its hub and started
   * fresh, so every later ask carries a short conversation. One per tick; a failed summary leaves it as it was.
   */
  const refreshLongAdviser = async (tasks: readonly OfficeTask[]): Promise<void> => {
    const advisers = advisorRoles().flatMap((role) => {
      const id = sessionsApi.findAdvisor(role)?.id
      if (id === undefined) return []
      const activityNow = deps.getRuntime(id)?.activity
      return [{ role, turns: deps.turnsOf(id).length, working: activityNow === 'working' || activityNow === 'needs-input' }]
    })
    const askingRoles = new Set<string>(asksInFlight.flatMap((ask) => [ask.to, ask.from]))
    const now = io.now()
    const candidates = advisers.filter((adviser) => !backingOff(`fresh:${adviser.role}`, now))
    const role = adviserToRefresh({ advisers: candidates, tasks, askingRoles })
    if (role === undefined) return
    const turns = advisers.find((adviser) => adviser.role === role)?.turns ?? 0
    try {
      await summarizeFreshAdvisor(role as OfficeAdvisorRole)
      addActivity({
        at: io.now(),
        taskId: OFFICE_BOARD_LOG_ID,
        actor: 'Office',
        kind: 'flow',
        text: `Auto recovery: ${role} had ${String(turns)} turns; summarized into its hub and started fresh`
      })
    } catch (error) {
      // A failed summary leaves the conversation as it was; it is not tried again (one turn each) for a while.
      autoFailures.set(`fresh:${role}`, now)
      deps.onError('office auto fresh adviser', error)
    }
  }

  /** D123: removes Office sessions idle 4h+ with nothing unfinished; one failure never stops the others. */
  const removeIdleOfficeSessions = async (tasks: readonly OfficeTask[]): Promise<void> => {
    const ids = idleOfficeSessionsToRemove({
      sessions: deps.store.get().sessions,
      tasks,
      cleanableDeveloperIds: cleanableDevelopers(tasks, developerSessions()),
      activeOf: (sessionId) => deps.getRuntime(sessionId)?.activity,
      now: io.now()
    })
    for (const sessionId of ids) {
      const session = deps.store.get().sessions.find((candidate) => candidate.id === sessionId)
      if (session === undefined || session.officeRole === undefined) continue
      try {
        if (session.officeRole === 'developer') await cleanupDeveloperNow(sessionId)
        else if (session.officeRole === 'tester') removeSessionForGood(sessionId)
        else deps.removeSession(sessionId)
        addActivity({
          at: io.now(),
          taskId: OFFICE_BOARD_LOG_ID,
          actor: 'Office',
          kind: 'flow',
          text: `Removed ${session.name}: no activity for 4h+`
        })
      } catch (error) {
        deps.onError('office idle remove', error)
      }
    }
  }

  /**
   * D145: remove a task's Office sessions and delete its worktree from disk when safe (never the repo folder).
   * Uncommitted / unsafe deletes fall back to forget-only so the TTL can try again later when the folder is clean.
   */
  const lifecycleCleanupTask = async (task: OfficeTask, reason: string): Promise<void> => {
    const sessions = deps.store.get().sessions
    const developer =
      task.developerSession === undefined
        ? undefined
        : sessions.find((candidate) => candidate.id === task.developerSession)
    const tester =
      task.testerSession === undefined
        ? undefined
        : sessions.find((candidate) => candidate.id === task.testerSession)
    const worktreeIds = new Set<string>()
    if (developer?.worktreeId !== undefined) worktreeIds.add(developer.worktreeId)
    if (tester?.worktreeId !== undefined) worktreeIds.add(tester.worktreeId)
    const diskNotes: string[] = []
    if (worktreeIds.size === 0) {
      if (developer !== undefined) deps.removeSession(developer.id)
      if (tester !== undefined && tester.id !== developer?.id) deps.removeSession(tester.id)
    } else {
      for (const worktreeId of worktreeIds) {
        const worktree = deps.store.get().worktrees?.find((candidate) => candidate.id === worktreeId)
        if (worktree?.main === true) {
          // Never touch the repository folder; only drop sessions that pointed at it.
          for (const session of sessions) {
            if (session.worktreeId === worktreeId) deps.removeSession(session.id)
          }
          diskNotes.push('repo folder kept')
          continue
        }
        if (deps.removeWorktreeFromDisk !== undefined) {
          try {
            const result = await deps.removeWorktreeFromDisk(worktreeId)
            diskNotes.push(
              result.folderDeleted
                ? `folder deleted${result.branchDeleted ? ', branch deleted' : ''}`
                : result.note !== undefined
                  ? result.note
                  : 'folder kept'
            )
          } catch (error) {
            // Uncommitted / refusal: forget the SessionDeck entry only; the next TTL pass retries disk delete.
            deps.removeWorktree(worktreeId)
            diskNotes.push(`folder kept (${errorMessage(error)})`)
          }
        } else {
          deps.removeWorktree(worktreeId)
          diskNotes.push('folder kept')
        }
      }
      // A tester/developer without a worktree may still remain after the trees above were removed.
      const remaining = deps.store.get().sessions
      if (developer !== undefined && remaining.some((session) => session.id === developer.id)) {
        deps.removeSession(developer.id)
      }
      if (
        tester !== undefined &&
        tester.id !== developer?.id &&
        remaining.some((session) => session.id === tester.id)
      ) {
        deps.removeSession(tester.id)
      }
    }
    const diskNote = diskNotes.length > 0 ? `; ${diskNotes.join('; ')}` : ''
    if (task.developerSession !== undefined) await forgetDeveloperOverride(task.developerSession)
    try {
      await officeTasks.update(task.id, {
        developerSession: '',
        testerSession: '',
        note: `Lifecycle cleanup (${reason})${diskNote}`
      })
    } catch (error) {
      deps.onError('office lifecycle cleanup note', error)
    }
    addFlow(task.id, `Lifecycle cleanup (${reason})${diskNote}`)
  }

  /** D145: TTL (3 days after done/cancelled) and merge-to-main/master cleanup; one failure never stops the others. */
  const runLifecycleCleanup = async (
    tasks: readonly OfficeTask[],
    mergedTaskIds: ReadonlySet<string> = new Set()
  ): Promise<void> => {
    const due = officeTasksDueForLifecycleCleanup(tasks, io.now(), mergedTaskIds)
    for (const task of due) {
      try {
        const reason = mergedTaskIds.has(task.id) ? 'merged into main/master' : 'done/cancelled for 3 days'
        await lifecycleCleanupTask(task, reason)
      } catch (error) {
        deps.onError('office lifecycle cleanup', error)
      }
    }
  }

  /**
   * D123: one PM round. Idle sessions go first (also with no work on the board), then the PM gets ONE board summary when
   * any task is open and it is not already working; a running turn is never interrupted (the next round tries again).
   */
  const checkPmRound = async (): Promise<void> => {
    const tasks = await officeTasks.list()
    await removeIdleOfficeSessions(tasks)
    // D145: done/cancelled past 3 days lose their sessions and worktree folder when safe.
    await runLifecycleCleanup(tasks)
    const recovery = readSettings().recovery
    if (recoveryOn(recovery, 'autoFreshAdvisers')) await refreshLongAdviser(tasks)
    const open = tasks.filter(isOpenOfficeTask)
    if (open.length === 0) return
    if (!advisorRoles().includes('pm')) return
    // D143: nothing the PM can act on changed since its last round = no PM turn (the watchdog still runs each minute).
    if (recoveryOn(recovery, 'quietPmRound') && !pmRoundNeeded(tasks, lastPmRoundSignature)) return
    const pm = sessionsApi.findAdvisor('pm')?.id
    if (pm === undefined) return
    if (deps.getRuntime(pm)?.activity === 'working') return
    try {
      await sendOfficeText('pm-round', pm, pmRoundPrompt(tasks, io.now()))
      lastPmRoundSignature = pmRoundSignature(tasks)
      addActivity({
        at: io.now(),
        taskId: OFFICE_BOARD_LOG_ID,
        actor: 'Office',
        kind: 'flow',
        text: `PM round: ${String(open.length)} open ${open.length === 1 ? 'task' : 'tasks'}`
      })
    } catch (error) {
      deps.onError('office pm round', error)
    }
  }

  const schedulePmRound = (): void => {
    pmRoundTimer = io.setTimeout(() => {
      pmRoundTimer = null
      void checkPmRound()
        .catch((error: unknown) => deps.onError('office pm round', error))
        .finally(() => {
          if (pmRoundRunning) schedulePmRound()
        })
    }, PM_ROUND_MS)
  }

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

  /** D105: on start, a task whose owner is not working is paused; Continue resends its last step. Once per app run. */
  let recovered = false
  const pauseLostTasks = async (): Promise<void> => {
    for (const id of tasksToPauseOnStart(knownTasks, activityOf)) {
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

  /** D109: a developer by id or name, with the same rule the Tech Lead's own tools use. */
  const resolveDeveloper = (reference: string): OfficeDeveloperInfo => {
    const developer = findDeveloper(sessionsApi.developers(), reference)
    if (developer === undefined) throw new Error(`No developer matches "${reference.trim()}".`)
    return developer
  }

  /** D109: one adviser's row in getState: what it is, what it runs on and what its session does now. */
  const adviserLine = (advisor: OfficeSnapshot['advisors'][number]): string => {
    const model = template(advisor.role).model
    return `- ${advisor.title} [${advisor.role}]: agent ${advisor.agent ?? 'claude'}, model ${
      model === '' ? 'default' : model
    }, ${advisor.session?.state ?? 'no session'}`
  }

  /** D109: the task counts of getState, zero included, so a missing status is never ambiguous. */
  const taskCounts = (tasks: OfficeSnapshot['tasks']): string =>
    TASK_STATUSES.map((status) => `${status} ${String(tasks.filter((task) => task.status === status).length)}`).join(
      ', '
    )

  /**
   * D105: what Jarvis's Office tools call. Jarvis names a task by id or exact title and a repo by id or name, because a
   * model cannot be expected to remember opaque ids; every refusal is one plain sentence. D109: everything the Office
   * screen can do is here too, through the same functions the IPC handlers use, so the window always follows.
   */
  const jarvisApi: OfficeJarvisApi = {
    async submitTask(input) {
      const wanted = input.repo?.trim() ?? ''
      const repoId = wanted.length > 0 ? requireOfficeRepo(wanted).id : undefined
      const ticketId = input.ticketId?.trim()
      const intent = input.intent
      // D120: validated again here, so a caller other than the Jarvis tool gets the same rule.
      const acceptance = asAcceptance(input.acceptance)
      const { task } = await submitTaskWithId({
        title: input.title.trim(),
        description: input.description.trim(),
        ...(repoId !== undefined ? { repoId } : {}),
        options: {
          ...(input.backlog === true ? { backlog: true } : {}),
          ...(ticketId !== undefined && ticketId.length > 0 ? { ticketId } : {}),
          ...(intent === 'build' || intent === 'test' ? { intent } : {}),
          ...(acceptance !== undefined ? { acceptance } : {})
        }
      })
      return input.backlog === true
        ? `Task ${task.id} is in the backlog.`
        : `Task ${task.id} was sent to PM.`
    },

    async listTasks(includeFinished) {
      const tasks = await officeTasks.list()
      const shown = tasks.filter(
        (task) => includeFinished || (task.status !== 'done' && task.status !== 'cancelled')
      )
      if (shown.length === 0) return 'No tasks.'
      return [...shown]
        .sort((left, right) => right.updatedAt - left.updatedAt)
        .map((task) => {
          const badges: string[] = []
          if (task.paused !== undefined) badges.push(`paused: ${task.paused.reason}`)
          if (task.status === 'backlog') badges.push('backlog')
          if (task.priority !== undefined) badges.push(`priority ${String(task.priority)}`)
          const cost = taskSpend(task, tasks, deps.turnsOf, io.now(), windowsFor(task.id))
          if (cost !== undefined) badges.push(`$${cost.toFixed(2)}`)
          return `${task.id} [${task.status}] ${task.title}${badges.length > 0 ? ` — ${badges.join(', ')}` : ''}`
        })
        .join('\n')
    },

    async taskAction(reference, action) {
      const task = await resolveTask(reference)
      await taskAction(task.id, action)
      return `Task ${task.id}: ${action} done.`
    },

    async listQuestions() {
      const open = (await questionHub.list()).filter((question) => question.status === 'open')
      if (open.length === 0) return 'No open questions.'
      return open
        .map((question) => {
          const options = (question.options ?? []).map((option) => `${option.id}: ${option.label}`).join(' | ')
          const recommended =
            question.recommended !== undefined && question.recommended !== ''
              ? ` (recommended: ${question.recommended})`
              : ''
          return `${question.id} [${question.kind ?? 'text'}] ${question.text}${
            options.length > 0 ? ` — options: ${options}` : ''
          }${recommended}`
        })
        .join('\n')
    },

    async answerQuestion(questionId, selected, text) {
      await applyAnswers([{ questionId, selected, text }])
      return `Answer saved for question ${questionId}.`
    },

    // ---- D109: the rest of the Office screen --------------------------------------------------------------------
    async getState() {
      const snapshot = await buildSnapshot()
      const settings = snapshot.settings
      const lines: string[] = ['Office state', 'Advisers:']
      for (const advisor of snapshot.advisors) lines.push(adviserLine(advisor))

      lines.push('Developers:')
      if (snapshot.developers.length === 0) lines.push('- none')
      for (const developer of snapshot.developers) {
        const task =
          developer.taskId === undefined
            ? undefined
            : snapshot.tasks.find((candidate) => candidate.id === developer.taskId)
        lines.push(
          `- ${developer.name} [${developer.sessionId}]: agent ${developer.agent ?? 'claude'}, ${developer.state}${
            task !== undefined ? `, task ${task.id}: ${task.title}` : ''
          }`
        )
      }

      lines.push(`Tasks: ${taskCounts(snapshot.tasks)}`)
      lines.push(
        `Repos: ${
          snapshot.repos.length === 0
            ? 'none'
            : snapshot.repos.map((repo) => `${repo.name} (${repo.path})`).join(', ')
        }`
      )
      lines.push(`Open questions: ${String(snapshot.questions.filter((question) => question.status === 'open').length)}`)

      lines.push('Errors (newest 3):')
      if (snapshot.errors.length === 0) lines.push('- none')
      for (const error of snapshot.errors.slice(0, 3)) lines.push(`- ${error.where}: ${error.message}`)

      const remote = snapshot.remote
      const remoteState = remote.enabled
        ? `on — ${remote.urls.length > 0 ? remote.urls.join(', ') : 'starting'}${
            remote.error !== undefined ? ` (${remote.error})` : ''
          }`
        : 'off'
      lines.push(`Phone page: ${remoteState}`)
      lines.push(
        `Budgets: $${settings.budget.perTaskUsd.toFixed(2)} per task, $${settings.budget.perDayUsd.toFixed(2)} per day`
      )

      const workflow = settings.workflow
      const roleTitles = (roles: readonly OfficeAdvisorRole[]): string =>
        roles.length > 0 ? roles.map((role) => template(role).title).join(', ') : 'none'
      lines.push(
        `Workflow: approve plan ${onOff(workflow.approvePlan)}, test gate ${onOff(
          workflow.testBeforeDone
        )}, review before merge ${onOff(workflow.reviewBeforeLand)}, reviewer ${
          workflow.reviewer === '' ? 'none' : template(workflow.reviewer).title
        }, always consult ${roleTitles(workflow.intake)}, advisers off ${roleTitles(workflow.disabledRoles)}`
      )
      return lines.join('\n')
    },

    async getSettings() {
      return JSON.stringify(readSettings(), null, 2)
    },

    async updateSettings(patch) {
      const current = readSettings()
      const known: Record<string, unknown> = { ...current }
      const unknown = Object.keys(patch).filter((key) => !Object.hasOwn(known, key))
      if (unknown.length > 0) throw new Error(`Unknown Office settings keys: ${unknown.join(', ')}.`)
      const saved = await saveSettings(mergeSettingsPatch(current, patch))
      const before: Record<string, unknown> = { ...current }
      const after: Record<string, unknown> = { ...saved }
      const changed = Object.keys(patch).filter((key) => !sameJson(before[key], after[key]))
      if (changed.length === 0) return 'Nothing changed.'
      return `Saved: ${changed.join(', ')}.`
    },

    async setRole(rawRole, fields) {
      const wanted = rawRole.trim()
      if (!isOfficeRole(wanted)) {
        throw new Error(`Unknown role "${wanted}": use a built-in role id or a custom-... id.`)
      }
      const changes = asRoleFields(fields)
      if (wanted === 'developer' && ('agent' in changes || 'model' in changes)) {
        throw new Error(
          'The Developer agent and model are in the Developer settings: use updateSettings with "developer".'
        )
      }
      const settings = readSettings()

      if (isCustomRole(wanted)) {
        const existing = settings.customRoles.find((candidate) => candidate.id === wanted)
        if (existing === undefined) {
          if (typeof changes.title !== 'string' || changes.title.trim() === '') {
            throw new Error('A new custom role needs a title.')
          }
          const created: Record<string, unknown> = {
            id: wanted,
            title: changes.title,
            summary: changes.summary ?? '',
            systemPrompt: changes.systemPrompt ?? '',
            hubFolder: changes.hubFolder ?? wanted,
            mayAsk: changes.mayAsk ?? ['techlead'],
            ...(changes.agent !== undefined ? { agent: changes.agent } : {}),
            ...(changes.model !== undefined ? { model: changes.model } : {})
          }
          await saveSettings({ ...settings, customRoles: [...settings.customRoles, created] })
          return `Created custom role "${String(changes.title)}" (${wanted}).`
        }
        const next: Record<string, unknown> = { ...existing, ...changes }
        if (sameJson(existing, next)) return 'Nothing changed.'
        await saveSettings({
          ...settings,
          customRoles: settings.customRoles.map((candidate) => (candidate.id === wanted ? next : candidate))
        })
        return `Updated custom role "${existing.title}": ${Object.keys(changes).join(', ')}.`
      }

      const before = settings.templates[wanted]
      const next: Record<string, unknown> = { ...(before ?? {}), ...changes }
      if (sameJson(before ?? {}, next)) return 'Nothing changed.'
      await saveSettings({ ...settings, templates: { ...settings.templates, [wanted]: next } })
      return `Updated ${template(wanted).title}: ${Object.keys(changes).join(', ')}.`
    },

    async resetRole(rawRole) {
      const wanted = rawRole.trim()
      if (!isOfficeRole(wanted)) {
        throw new Error(`Unknown role "${wanted}": use a built-in role id or a custom-... id.`)
      }
      const settings = readSettings()

      if (isCustomRole(wanted)) {
        const existing = settings.customRoles.find((candidate) => candidate.id === wanted)
        if (existing === undefined) throw new Error(`There is no custom role "${wanted}".`)
        const workflow = {
          ...settings.workflow,
          intake: settings.workflow.intake.filter((role) => role !== wanted),
          routing: settings.workflow.routing.filter((rule) => rule.role !== wanted),
          reviewer: settings.workflow.reviewer === wanted ? ('' as const) : settings.workflow.reviewer
        }
        await saveSettings({
          ...settings,
          customRoles: settings.customRoles.filter((candidate) => candidate.id !== wanted),
          workflow
        })
        return `Deleted custom role "${existing.title}".`
      }

      if (settings.templates[wanted] === undefined) return 'Nothing to reset.'
      const title = template(wanted).title
      const templates = { ...settings.templates }
      delete templates[wanted]
      await saveSettings({ ...settings, templates })
      return `Reset ${title} to the default template.`
    },

    async startTeam() {
      await service.ensureAllAdvisors()
      // D145: a clear board with backlog work starts the next item when Auto-start backlog is on.
      await maybeAutoStartBacklog()
      const snapshot = await buildSnapshot()
      const lines = snapshot.advisors.map(
        (advisor) => `${advisor.title} (${advisor.role}): ${advisor.session?.state ?? 'no session'}`
      )
      return ['Advisers:', ...lines].join('\n')
    },

    async resetTeam() {
      await resetAdvisors()
      return 'All adviser sessions were removed. Developers were not changed.'
    },

    async freshAdvisor(rawRole) {
      const wanted = rawRole.trim()
      if (!isAdvisorRole(wanted)) throw new Error('That role is not an active adviser.')
      try {
        await freshAdvisor(wanted)
      } catch (error) {
        // A fresh conversation that could not start is the person's business: the banner keeps it after the toast.
        reportError('Fresh adviser', error)
        throw plainError(error)
      }
      return `Started a fresh conversation for ${template(wanted).title}.`
    },

    async createDeveloper(name, repo, agent) {
      const wantedName = assertNonEmptyString(name, 'developer name', 60)
      const repoMatch = repo === undefined || repo.trim() === '' ? undefined : requireOfficeRepo(repo)
      const wantedAgent = asDeveloperAgent(agent)
      const created = await createDeveloperWithSetup({
        name: wantedName,
        ...(repoMatch !== undefined ? { repoId: repoMatch.id } : {}),
        ...(wantedAgent !== undefined ? { agent: wantedAgent } : {})
      })
      const where = repoMatch === undefined ? '' : ` in a worktree of ${repoMatch.name}`
      return `Developer "${created.name}" started${where} (${created.id}).`
    },

    async setDeveloperConfig(developer, config) {
      const found = resolveDeveloper(developer)
      // A field Jarvis leaves out keeps its current value: setting only the model must not wipe the instructions.
      const current = readDeveloperConfigs().get(found.sessionId)
      const merged =
        config === null
          ? null
          : {
              model: config.model ?? current?.model ?? '',
              extraInstructions: config.extraInstructions ?? current?.extraInstructions ?? ''
            }
      await setDeveloperConfig(found.sessionId, merged === null ? null : validateDeveloperConfig(merged))
      return config === null
        ? `Settings reset to the Developer settings for ${found.name}.`
        : `Settings saved for ${found.name}.`
    },

    async cleanupDeveloper(developer) {
      const found = resolveDeveloper(developer)
      await cleanupDeveloper(found.sessionId)
      return `Closed developer ${found.name}.`
    },

    async addRepo(rawFolder) {
      const folder = assertNonEmptyString(rawFolder.trim(), 'folder', MAX_PATH_LENGTH)
      await addRepo(folder)
      // A repo list is settings, so nothing else would tell an open window about it.
      pushNow()
      return `Added ${basename(folder)} to the office repos.`
    },

    async removeRepo(reference) {
      const repo = requireOfficeRepo(reference)
      await removeRepo(repo.id)
      pushNow()
      return `Removed the repo ${repo.name}.`
    },

    async importIssues(reference) {
      const repo = requireOfficeRepo(reference)
      await importIssues(repo.id)
      return `Imported the GitHub issues of ${repo.name}.`
    },

    async planFeedback(reference, text) {
      const task = await resolveTask(reference)
      // Trimmed before the rule, so a field of spaces is refused as empty instead of sent as a feedback.
      const feedback = assertNonEmptyString(text.trim(), 'plan feedback', 4000)
      await requestPlanChanges(task.id, feedback)
      return `Feedback sent to the Tech Lead for task ${task.id}.`
    },

    async setPriority(reference, priority) {
      const task = await resolveTask(reference)
      const level = asTaskPriority(priority)
      await setTaskPriority(task.id, level)
      return `Task ${task.id}: priority ${String(level)}.`
    },

    async readReport(reference) {
      const task = await resolveTask(reference)
      return readReport(task.id)
    },

    async saveTaskTemplate(reference) {
      const task = await resolveTask(reference)
      await saveTemplate(task.id)
      return `Saved task ${task.id} as a task template.`
    },

    async taskTemplates(deleteId) {
      const wanted = deleteId?.trim() ?? ''
      if (wanted.length > 0) {
        if (!readTemplates().some((template) => template.id === wanted)) {
          throw new Error(`No task template with id ${wanted}.`)
        }
        await deleteTemplate(wanted)
        return `Deleted task template ${wanted}.`
      }
      const templates = readTemplates()
      if (templates.length === 0) return 'No task templates.'
      return templates
        .map((template) => {
          const repo = template.repoId === undefined ? undefined : findOfficeRepo(template.repoId)
          return `${template.id} ${template.title}${repo !== undefined ? ` (${repo.name})` : ''}`
        })
        .join('\n')
    },

    async releaseNotes(days) {
      const notes = await releaseNotes(asReleaseDays(days))
      const markdown =
        notes.markdown.length > RELEASE_NOTES_TEXT_MAX
          ? `${notes.markdown.slice(0, RELEASE_NOTES_TEXT_MAX)}\u2026`
          : notes.markdown
      return `Saved to ${notes.path} (${String(notes.taskCount)} ${
        notes.taskCount === 1 ? 'task' : 'tasks'
      }).\n\n${markdown}`
    },

    async dismissErrors() {
      errors = []
      pushNow()
      return 'Errors dismissed.'
    },

    async exportConfig(rawPath) {
      const file = assertNonEmptyString(rawPath.trim(), 'export path', MAX_PATH_LENGTH)
      if (!isAbsolute(file)) throw new Error('The export path must be absolute.')
      const folder = dirname(file)
      if (!(await io.exists(folder))) throw new Error(`The folder ${folder} does not exist.`)
      await io.writeFile(file, `${JSON.stringify(buildConfigExport(readSettings(), io.now()), null, 2)}\n`)
      return `Config saved to ${file}.`
    },

    async importConfig(rawPath, apply) {
      const file = assertNonEmptyString(rawPath.trim(), 'import path', MAX_PATH_LENGTH)
      const text = await io.readFile(file)
      if (text === null) throw new Error(`The file ${file} could not be read.`)
      let raw: unknown
      try {
        raw = JSON.parse(text) as unknown
      } catch {
        throw new Error(`The file ${file} is not valid JSON.`)
      }
      const config = parseConfigImport(raw)
      const current = readSettings()
      const lines = describeConfigChanges(current, config, titleOf)
      if (!apply) return lines.length > 0 ? lines.join('\n') : 'Nothing would change.'
      await saveSettings(applyConfigImport(current, config))
      return `Imported: ${lines.length > 0 ? lines.join('\n') : 'nothing changed.'}`
    }
  }

  // ---- lifecycle -------------------------------------------------------------------------------------------------
  return {
    async start(): Promise<void> {
      try {
        await io.mkdir(officeDir)
        await io.mkdir(workspaceDir)
        await io.mkdir(defaultHubRoot)
        await seedNewOffice()
        await host.start()
        // Seed the caches so a change can be told apart from what was already there when the app opened.
        try {
          knownTasks = await officeTasks.list()
        } catch (error) {
          deps.onError('office tasks', error)
        }
        try {
          const questions = await questionHub.list()
          knownOpenQuestionIds = new Set(questions.filter((question) => question.status === 'open').map((question) => question.id))
        } catch (error) {
          deps.onError('office question hub', error)
        }
        // D104: a person who left the phone page on expects it back after a restart.
        await reconcileRemote()
        if (unsubscribe === null) unsubscribe = deps.store.subscribe(() => schedulePush())
        // D105: once per app run, the work nobody is doing any more is paused (a step to resend), then the budget timer
        // starts watching the spend.
        if (!recovered) {
          recovered = true
          await pauseLostTasks()
          // D120/D143: unless turned off, the work a restart paused continues by itself once Office is up.
          if (recoveryOn(readSettings().recovery, 'autoContinueAfterRestart')) {
            void continueRestartTasks().catch((error: unknown) => reportError('Office restart continue', error))
          }
        }
        if (!budgetRunning) {
          budgetRunning = true
          scheduleBudgetCheck()
        }
        if (!stuckRunning) {
          stuckRunning = true
          scheduleStuckWatch()
        }
        // D123: the PM reads the board every 15 minutes while work is open; idle sessions are checked on the same tick.
        if (!pmRoundRunning) {
          pmRoundRunning = true
          schedulePmRound()
        }
        // D120: an open PR is polled from now on (the first timer is only made when one is open).
        if (!prPollRunning) {
          prPollRunning = true
          ensurePrPoll()
        }
      } catch (error) {
        // Office is an extra mode: a folder that cannot be made must never stop the app from opening.
        deps.onError('office start', error)
      }
    },

    launchExtrasFor(session: Session): LaunchExtras {
      if (session.officeRole === undefined) return {}
      const agent = session.agent ?? 'claude'
      // D106: a developer may run on OpenCode, D107: or Cursor, D108: and so may an adviser.
      if (agent === 'opencode' || agent === 'cursor') {
        const extras = host.launchExtrasFor({ id: session.id, role: session.officeRole, agent, cwd: session.cwd })
        // D104: without its config the session would run with none of the Office tools while looking like an office one.
        // D107: for Cursor that is either the server or its project files (the host reported which).
        if (extras.opencodeConfig === undefined && extras.cursorArgs === undefined) {
          reportError(
            'Office MCP server',
            `${session.name} started without the Office tools: the Office MCP server is not running or its launch files could not be written.`
          )
        }
        return extras
      }
      if (agent !== 'claude') return {}
      const claudeArgs = [...host.launchArgsFor({ id: session.id, role: session.officeRole })]
      // D104: an empty list means the host never started, so the session would run with none of the Office tools:
      // it would look like an office session and silently not be one.
      if (claudeArgs.length === 0) {
        reportError(
          'Office MCP server',
          `${session.name} started without the Office tools: the Office MCP server is not running.`
        )
      } else {
        // D120: the adviser's template effort rides along; D122: a developer or Tester created for a small/flow task
        // may have one too (only Claude takes --effort).
        const effort = launchOptionsFor({ id: session.id, role: session.officeRole }).effort
        if (effort !== '' && !claudeArgs.includes('--effort')) claudeArgs.push('--effort', effort)
      }
      return { claudeArgs }
    },

    registerIpc(): void {
      // Loaded lazily so importing this module (tests, tooling) needs no Electron.
      void import('electron')
        .then((electron) => {
          const { ipcMain } = electron
          const fail = (error: unknown): never => {
            throw plainError(error)
          }
          // D106: the person's own Save/Open dialogs; tests pass deps.dialogs so Electron is never needed.
          const dialogs = deps.dialogs ?? {
            chooseSaveFile: async (defaultName: string): Promise<string | null> => {
              const result = await electron.dialog.showSaveDialog({
                defaultPath: defaultName,
                filters: [{ name: 'Office config', extensions: ['json'] }]
              })
              return result.canceled || result.filePath === '' ? null : result.filePath
            },
            chooseOpenFile: async (): Promise<string | null> => {
              const result = await electron.dialog.showOpenDialog({
                properties: ['openFile'],
                filters: [{ name: 'Office config', extensions: ['json'] }]
              })
              return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0] ?? null
            }
          }
          // D120: the real shell for the task links; tests pass deps.shell so Electron is never needed.
          const shell = deps.shell ?? electron.shell
          ipcMain.handle(IPC.officeState, async (): Promise<OfficeSnapshot> => {
            asked = true
            try {
              return await buildSnapshot()
            } catch (error) {
              return fail(error)
            }
          })
          ipcMain.handle(IPC.officeStartAdvisors, async (): Promise<OfficeSnapshot> => {
            asked = true
            try {
              await service.ensureAllAdvisors()
              // D145: Start team also drains the backlog when Auto-start is on and the board is clear.
              await maybeAutoStartBacklog()
              return await buildSnapshot()
            } catch (error) {
              return fail(error)
            }
          })
          ipcMain.handle(
            IPC.officeCreateDeveloper,
            async (
              _event,
              rawName: unknown,
              rawWorktreeId: unknown,
              rawRepoId: unknown,
              rawAgent: unknown
            ): Promise<OfficeSnapshot> => {
              asked = true
              try {
                const name = assertNonEmptyString(rawName, 'developer name', 60)
                const worktreeId =
                  rawWorktreeId === null || rawWorktreeId === undefined
                    ? undefined
                    : assertNonEmptyString(rawWorktreeId, 'worktree id')
                const repoId =
                  rawRepoId === null || rawRepoId === undefined ? undefined : assertNonEmptyString(rawRepoId, 'repo id')
                // D106: the agent the person picked (absent = the Developer settings' agent, applied by createSession).
                const agent = asDeveloperAgent(rawAgent)
                if (repoId !== undefined && !officeRepos().some((repo) => repo.id === repoId)) {
                  throw new Error('That repository is not one of the office repos.')
                }
                await createDeveloperWithSetup({
                  name,
                  ...(worktreeId !== undefined ? { worktreeId } : {}),
                  ...(repoId !== undefined ? { repoId } : {}),
                  ...(agent !== undefined ? { agent } : {})
                })
                return await buildSnapshot()
              } catch (error) {
                return fail(error)
              }
            }
          )
          ipcMain.handle(
            IPC.officeAnswerQuestion,
            async (_event, rawId: unknown, rawAnswer: unknown): Promise<OfficeSnapshot> => {
              asked = true
              try {
                const questionId = assertNonEmptyString(rawId, 'question id')
                const text = assertNonEmptyString(rawAnswer, 'answer', 4000)
                // The old one-answer channel is the same path as one structured answer: it releases a hold the same way.
                await applyAnswers([{ questionId, selected: [], text }])
                return await buildSnapshot()
              } catch (error) {
                return fail(error)
              }
            }
          )
          ipcMain.handle(IPC.officeAnswerQuestions, async (_event, raw: unknown): Promise<OfficeSnapshot> => {
            asked = true
            try {
              await applyAnswers(asAnswerInputs(raw))
              return await buildSnapshot()
            } catch (error) {
              return fail(error)
            }
          })
          ipcMain.handle(
            IPC.officeSubmitTask,
            async (
              _event,
              rawTitle: unknown,
              rawDescription: unknown,
              rawRepoId: unknown,
              rawOptions: unknown
            ): Promise<OfficeSnapshot> => {
              asked = true
              try {
                const title = assertNonEmptyString(rawTitle, 'task title', 120)
                const description = assertNonEmptyString(rawDescription, 'task description', 8000)
                const repoId =
                  rawRepoId === null || rawRepoId === undefined ? undefined : assertNonEmptyString(rawRepoId, 'repo id')
                // D105: the New task form's extras (backlog + priority), validated before the task exists.
                const options = asSubmitOptions(rawOptions)
                return await submitTask({
                  title,
                  description,
                  ...(repoId !== undefined ? { repoId } : {}),
                  ...(Object.keys(options).length > 0 ? { options } : {})
                })
              } catch (error) {
                return fail(error)
              }
            }
          )
          ipcMain.handle(IPC.officeSetSettings, async (_event, raw: unknown): Promise<OfficeSnapshot> => {
            asked = true
            try {
              // D122: the window sends its plan without a version (or with the old one); a changed save bumps it so a
              // task's copied route can be told apart, while an identical save keeps the number.
              const next = validateOfficeSettings(raw)
              const previous = readSettings().flowPlan
              if (next.flowPlan !== undefined) {
                const version = nextPlanVersion(previous, next.flowPlan)
                await saveSettings({ ...next, flowPlan: { ...next.flowPlan, version } })
              } else {
                await saveSettings(next)
              }
              return await buildSnapshot()
            } catch (error) {
              return fail(error)
            }
          })
          ipcMain.handle(
            IPC.officeTaskAction,
            async (_event, rawTaskId: unknown, rawAction: unknown): Promise<OfficeSnapshot> => {
              asked = true
              try {
                const taskId = assertNonEmptyString(rawTaskId, 'task id')
                await taskAction(taskId, asTaskAction(rawAction))
                return await buildSnapshot()
              } catch (error) {
                return fail(error)
              }
            }
          )
          ipcMain.handle(
            IPC.officePlanFeedback,
            async (_event, rawTaskId: unknown, rawText: unknown): Promise<OfficeSnapshot> => {
              asked = true
              try {
                const taskId = assertNonEmptyString(rawTaskId, 'task id')
                // Trimmed before the rule, so a field of spaces is refused as empty instead of sent as a feedback.
                const text = assertNonEmptyString(
                  typeof rawText === 'string' ? rawText.trim() : rawText,
                  'plan feedback',
                  4000
                )
                await requestPlanChanges(taskId, text)
                return await buildSnapshot()
              } catch (error) {
                return fail(error)
              }
            }
          )
          ipcMain.handle(IPC.officeDismissErrors, async (): Promise<OfficeSnapshot> => {
            asked = true
            try {
              errors = []
              return await buildSnapshot()
            } catch (error) {
              return fail(error)
            }
          })
          ipcMain.handle(IPC.officeReadReport, async (_event, rawTaskId: unknown): Promise<string> => {
            asked = true
            try {
              return await readReport(assertNonEmptyString(rawTaskId, 'task id'))
            } catch (error) {
              return fail(error)
            }
          })
          // D120: the drawer's activity log: the task's own lines plus the turns of its developer and Tester.
          ipcMain.handle(
            IPC.officeTaskActivity,
            async (_event, rawTaskId: unknown): Promise<readonly OfficeActivityEntry[]> => {
              asked = true
              try {
                const taskId = assertNonEmptyString(rawTaskId, 'task id')
                const task = await officeTasks.get(taskId)
                if (task === undefined) throw new Error(`No task with id ${taskId}.`)
                const entries = await activity.list(taskId)
                const now = io.now()
                const turns: { at: number; costUsd: number; actor: string; taskId: string }[] = []
                for (const sessionId of [task.developerSession, task.testerSession]) {
                  if (sessionId === undefined) continue
                  const actor = sessionNameOf(sessionId)
                  for (const turn of deps.turnsOf(sessionId)) {
                    if (turn.costUsd === null || !Number.isFinite(turn.costUsd)) continue
                    if (turn.startedAt < task.createdAt || turn.startedAt > now) continue
                    turns.push({ at: turn.startedAt, costUsd: turn.costUsd, actor, taskId })
                  }
                }
                return withTurns(entries, turns)
              } catch (error) {
                return fail(error)
              }
            }
          )
          // D120: Land all (by land mode) and Open PR (whatever the mode); a task's brief/PR link opens in main.
          ipcMain.handle(IPC.officeLandAll, async (_event, rawRepoId: unknown): Promise<OfficeSnapshot> => {
            asked = true
            try {
              await landAllForRepo(assertNonEmptyString(rawRepoId, 'repo id'))
              return await buildSnapshot()
            } catch (error) {
              return fail(error)
            }
          })
          ipcMain.handle(IPC.officeOpenPr, async (_event, rawTaskId: unknown): Promise<OfficeSnapshot> => {
            asked = true
            try {
              const taskId = assertNonEmptyString(rawTaskId, 'task id')
              const task = await officeTasks.get(taskId)
              if (task === undefined) throw new Error(`No task with id ${taskId}.`)
              await openPrForTask(task)
              return await buildSnapshot()
            } catch (error) {
              return fail(error)
            }
          })
          ipcMain.handle(
            IPC.officeOpenTaskLink,
            async (_event, rawTaskId: unknown, rawKind: unknown): Promise<void> => {
              asked = true
              try {
                const kind = rawKind === 'pr' ? 'pr' : rawKind === 'brief' ? 'brief' : undefined
                if (kind === undefined) throw new Error('The link kind must be "brief" or "pr".')
                await openTaskLink(shell, assertNonEmptyString(rawTaskId, 'task id'), kind)
              } catch (error) {
                return fail(error)
              }
            }
          )
          // D120: Continue all resumes every task an app restart paused, in priority order.
          ipcMain.handle(IPC.officeContinueAll, async (): Promise<OfficeSnapshot> => {
            asked = true
            try {
              await continueRestartTasks()
              return await buildSnapshot()
            } catch (error) {
              return fail(error)
            }
          })
          ipcMain.handle(
            IPC.officeSetDeveloperConfig,
            async (_event, rawSessionId: unknown, rawConfig: unknown): Promise<OfficeSnapshot> => {
              asked = true
              try {
                const sessionId = assertNonEmptyString(rawSessionId, 'session id')
                const config = rawConfig === null ? null : validateDeveloperConfig(rawConfig)
                await setDeveloperConfig(sessionId, config)
                return await buildSnapshot()
              } catch (error) {
                return fail(error)
              }
            }
          )
          ipcMain.handle(IPC.officeAddRepo, async (_event, rawFolder: unknown): Promise<OfficeSnapshot> => {
            asked = true
            try {
              await addRepo(assertNonEmptyString(rawFolder, 'folder', MAX_PATH_LENGTH))
              return await buildSnapshot()
            } catch (error) {
              return fail(error)
            }
          })
          ipcMain.handle(IPC.officeRemoveRepo, async (_event, rawRepoId: unknown): Promise<OfficeSnapshot> => {
            asked = true
            try {
              await removeRepo(assertNonEmptyString(rawRepoId, 'repo id'))
              return await buildSnapshot()
            } catch (error) {
              return fail(error)
            }
          })
          ipcMain.handle(IPC.officeBuildKnowledge, async (_event, rawFolder: unknown): Promise<OfficeSnapshot> => {
            asked = true
            try {
              // Trim before the rule so a field of spaces is refused as empty rather than sent as a folder name.
              const folder = assertNonEmptyString(
                typeof rawFolder === 'string' ? rawFolder.trim() : rawFolder,
                'folder',
                KNOWLEDGE_FOLDER_MAX
              )
              await askJarvisToBuildKnowledge(folder)
              return await buildSnapshot()
            } catch (error) {
              return fail(error)
            }
          })
          // D105: the feature channels of v5 (backlog priority, templates, notes, issues, fresh adviser, cleanup).
          ipcMain.handle(
            IPC.officeSetTaskPriority,
            async (_event, rawTaskId: unknown, rawPriority: unknown): Promise<OfficeSnapshot> => {
              asked = true
              try {
                const taskId = assertNonEmptyString(rawTaskId, 'task id')
                await setTaskPriority(taskId, asTaskPriority(rawPriority))
                return await buildSnapshot()
              } catch (error) {
                return fail(error)
              }
            }
          )
          ipcMain.handle(IPC.officeSaveTemplate, async (_event, rawTaskId: unknown): Promise<OfficeSnapshot> => {
            asked = true
            try {
              await saveTemplate(assertNonEmptyString(rawTaskId, 'task id'))
              return await buildSnapshot()
            } catch (error) {
              return fail(error)
            }
          })
          ipcMain.handle(IPC.officeDeleteTemplate, async (_event, rawTemplateId: unknown): Promise<OfficeSnapshot> => {
            asked = true
            try {
              await deleteTemplate(assertNonEmptyString(rawTemplateId, 'template id'))
              return await buildSnapshot()
            } catch (error) {
              return fail(error)
            }
          })
          ipcMain.handle(IPC.officeReleaseNotes, async (_event, rawDays: unknown): Promise<OfficeReleaseNotes> => {
            asked = true
            try {
              return await releaseNotes(asReleaseDays(rawDays))
            } catch (error) {
              return fail(error)
            }
          })
          ipcMain.handle(IPC.officeImportIssues, async (_event, rawRepoId: unknown): Promise<OfficeSnapshot> => {
            asked = true
            try {
              await importIssues(assertNonEmptyString(rawRepoId, 'repo id'))
              return await buildSnapshot()
            } catch (error) {
              return fail(error)
            }
          })
          ipcMain.handle(IPC.officeFreshAdvisor, async (_event, rawRole: unknown): Promise<OfficeSnapshot> => {
            asked = true
            try {
              const role = typeof rawRole === 'string' ? rawRole.trim() : rawRole
              if (!isAdvisorRole(role)) throw new Error('That role is not an active adviser.')
              await freshAdvisor(role)
              return await buildSnapshot()
            } catch (error) {
              // A fresh conversation that could not start is the person's business: the banner keeps it after the toast.
              reportError('Fresh adviser', error)
              return fail(error)
            }
          })
          // D120: Jira tickets become backlog tasks (refused while the Jira guide is empty).
          ipcMain.handle(
            IPC.officeImportJira,
            async (_event, rawTicketIds: unknown, rawRepoId: unknown): Promise<OfficeSnapshot> => {
              asked = true
              try {
                const repoId = typeof rawRepoId === 'string' && rawRepoId.trim().length > 0 ? rawRepoId.trim() : null
                await importJira(rawTicketIds, repoId)
                return await buildSnapshot()
              } catch (error) {
                return fail(error)
              }
            }
          )
          // D121: the PM turns the person's plain-words flow into routes of steps; nothing is saved here.
          ipcMain.handle(IPC.officeCompileFlow, async (_event, rawPrompt: unknown): Promise<OfficeFlowPlan> => {
            asked = true
            try {
              return await compileFlow(rawPrompt)
            } catch (error) {
              reportError('Compile flow', error)
              return fail(error)
            }
          })
          // D122: Office's own numbers over the finished tasks of the last `days` days.
          ipcMain.handle(IPC.officeMetrics, async (_event, rawDays: unknown) => {
            asked = true
            try {
              const days = Number(rawDays)
              if (!Number.isInteger(days)) throw new Error('days must be a whole number from 1 to 365.')
              const tasks = await officeTasks.list()
              const questions = await questionHub.list()
              const entries = (await Promise.all(tasks.map((task) => activity.list(task.id)))).flat()
              const now = io.now()
              const costByTask = new Map<string, number>()
              for (const task of tasks) {
                // D122: the same developer/Tester spend the task card shows; the adviser cost is added by computeMetrics.
                const spent = taskSpend(task, tasks, deps.turnsOf, now)
                if (spent !== undefined) costByTask.set(task.id, spent)
              }
              return computeMetrics({ tasks, questions, activity: entries, costByTask, days, now })
            } catch (error) {
              return fail(error)
            }
          })
          // D120: summarize first, then fresh; a failed summary leaves the conversation untouched.
          ipcMain.handle(IPC.officeSummarizeFreshAdvisor, async (_event, rawRole: unknown): Promise<OfficeSnapshot> => {
            asked = true
            try {
              const role = typeof rawRole === 'string' ? rawRole.trim() : rawRole
              if (!isAdvisorRole(role)) throw new Error('That role is not an active adviser.')
              await summarizeFreshAdvisor(role)
              return await buildSnapshot()
            } catch (error) {
              reportError('Summarize adviser', error)
              return fail(error)
            }
          })
          ipcMain.handle(IPC.officeResetAdvisors, async (): Promise<OfficeSnapshot> => {
            asked = true
            try {
              await resetAdvisors()
              return await buildSnapshot()
            } catch (error) {
              return fail(error)
            }
          })
          ipcMain.handle(IPC.officeCleanupDeveloper, async (_event, rawSessionId: unknown): Promise<OfficeSnapshot> => {
            asked = true
            try {
              await cleanupDeveloper(assertNonEmptyString(rawSessionId, 'session id'))
              return await buildSnapshot()
            } catch (error) {
              return fail(error)
            }
          })
          // D106: Export writes the templates, the flow and the Developer settings to one .json file the person picked.
          ipcMain.handle(IPC.officeExportConfig, async (): Promise<string | null> => {
            asked = true
            try {
              const path = await dialogs.chooseSaveFile('sessiondeck-office-config.json')
              if (path === null) return null
              await io.writeFile(path, `${JSON.stringify(buildConfigExport(readSettings(), io.now()), null, 2)}\n`)
              return path
            } catch (error) {
              return fail(error)
            }
          })
          // D106: Import reads and checks the file and says what would change; nothing is saved here (officeSetSettings applies it).
          ipcMain.handle(IPC.officeReadConfigFile, async (): Promise<OfficeConfigImportPreview | null> => {
            asked = true
            try {
              const path = await dialogs.chooseOpenFile()
              if (path === null) return null
              const text = await io.readFile(path)
              if (text === null) throw new Error(`The file ${path} could not be read.`)
              const config = parseConfigImport(JSON.parse(text) as unknown)
              const changes = describeConfigChanges(readSettings(), config, titleOf)
              return { path, config, changes }
            } catch (error) {
              return fail(error)
            }
          })
        })
        .catch((error: unknown) => deps.onError('office IPC', error))
    },

    snapshot(): Promise<OfficeSnapshot> {
      asked = true
      return buildSnapshot()
    },

    submitTask(input: OfficeSubmitTaskInput): Promise<OfficeSnapshot> {
      // A submit is a change the person caused; mark asked so the task store's change push reaches the window.
      asked = true
      return submitTask(input)
    },

    // D105: Claude's usage limit and the window reset; the controller and the quota autopilot call these.
    onUsageLimit(sessionId: string): void {
      limitedSessions.add(sessionId)
      void pauseForQuota(sessionId).catch((error: unknown) => reportError('Office quota', error))
    },

    onQuotaReset(): void {
      void continueQuotaTasks().catch((error: unknown) => reportError('Office quota reset', error))
    },

    onAgentError(sessionId: string, reason: string): void {
      // Only Office sessions are retried; the watchdog decides when (1, 3, then 10 minutes) and whether it is on.
      if (deps.store.get().sessions.find((session) => session.id === sessionId)?.officeRole === undefined) return
      agentErrors.set(sessionId, nextAgentErrorState(agentErrors.get(sessionId), reason, io.now()))
    },

    // D103: Jarvis builds every adviser's knowledge hub from a folder (office_knowledge.ts holds the rules).
    knowledge: knowledgeApi,

    // D105: Jarvis runs the team through these (officeJarvisTools.ts holds the schemas).
    jarvis: jarvisApi,

    async stop(): Promise<void> {
      if (unsubscribe !== null) {
        unsubscribe()
        unsubscribe = null
      }
      if (pushTimer !== null) {
        io.clearTimeout(pushTimer)
        pushTimer = null
      }
      budgetRunning = false
      if (budgetTimer !== null) {
        io.clearTimeout(budgetTimer)
        budgetTimer = null
      }
      stuckRunning = false
      if (stuckTimer !== null) {
        io.clearTimeout(stuckTimer)
        stuckTimer = null
      }
      // D123: no PM round (and no idle removal) runs after the Office stops.
      pmRoundRunning = false
      if (pmRoundTimer !== null) {
        io.clearTimeout(pmRoundTimer)
        pmRoundTimer = null
      }
      // D120: no PR poll runs after the Office stops (the next start makes a new one if a PR is open).
      prPollRunning = false
      if (prPollTimer !== null) {
        io.clearTimeout(prPollTimer)
        prPollTimer = null
      }
      if (remote !== null) {
        await remote.stop()
        remotePort = 0
      }
      await host.stop()
    }
  }
}
