// Office mode (D101): the shared kernel of the Office wiring. Every capability module takes the slice of this
// context it needs (see the Pick<> interfaces in the capability modules), so a module can only reach the names it
// was given. Values that are reassigned (the known tasks, the asked flag, the error list, the timers) are exposed
// as getter/setter pairs, so no capability can silently break another.
import type {
  OfficeActivityEntry,
  OfficeAdvisorRole,
  OfficeDeveloperAgent,
  OfficeDeveloperConfig,
  OfficeEffort,
  OfficeErrorEntry,
  OfficeLandMode,
  OfficeQuestion,
  OfficeReleaseNotes,
  OfficeRemoteView,
  OfficeRepoView,
  OfficeRole,
  OfficeSettingsFile,
  OfficeSnapshot,
  OfficeTaskAction,
  OfficeTaskPriority,
  OfficeTaskRisk,
  OfficeTaskTemplate,
  OfficeAnswerInput,
  OfficeTaskStuck
} from '../../../shared/officeTypes'
import type { Session } from '../../../shared/types'
import type {
  OfficeCaller,
  OfficeCreateDeveloperInput,
  OfficeDeveloperInfo,
  OfficeJarvisApi,
  OfficeKnowledgeApi,
  OfficeSessionInfo,
  OfficeSessionsApi,
  OfficeTask,
  OfficeTaskStore,
  OfficeToolDeps
} from '../officeContract'
import type { ActivityLog } from '../officeActivity'
import type { KnowledgeHub } from '../knowledgeHub'
import type { KnowledgeStore, KnowledgeTarget } from '../officeKnowledge'
import type { OfficeLaunchOptions } from '../officeMcpHost'
import type { OfficeRemote } from '../officeRemote'
import type { createOfficeService } from '../officeService'
import type { QuestionHub } from '../questionHub'
import type { OfficeReportDeps } from './briefs'
import type { OfficeWiringFlowContext } from './contextFlow'
import type { OfficeWiringDeps } from './types'
import type { OfficeWiringIo } from '../officeWiringLogic'
import type { OfficeSessionOverride } from './rules'
import type { DayOverride, DeveloperWorktree, PendingLaunchOverride, PendingScopeAssignment } from './contextTypes'

export type { OfficeWiringDeps, OfficeWiring, OfficeSubmitTaskInput } from './types'
export type { OfficeWiringFlowContext } from './contextFlow'

/** The launch override a session being created now carries (its id does not exist until createSession returns). */
/** The shared kernel every capability module is wired from. */
export interface OfficeWiringContext extends OfficeWiringFlowContext {
  // ---- the wiring's own input
  readonly deps: OfficeWiringDeps
  readonly io: OfficeWiringIo

  // ---- the Office folder and its files
  readonly officeDir: string
  readonly tasksPath: string
  readonly questionsPath: string
  readonly developersPath: string
  readonly knowledgePath: string
  readonly templatesPath: string
  readonly reportsDir: string
  readonly briefsDir: string
  readonly reviewsDir: string
  readonly activityDir: string
  readonly releaseNotesDir: string
  readonly defaultHubRoot: string
  readonly workspaceDir: string
  readonly remotePath: string
  readonly budgetStatePath: string
  readonly sessionOverridesPath: string

  // ---- the settings store
  readonly settingsStore: import('../officeWiringLogic').OfficeSettingsStore
  readonly readSettings: () => OfficeSettingsFile
  readonly saveSettings: (next: unknown) => Promise<OfficeSettingsFile>

  // ---- the activity log
  readonly activity: ActivityLog
  readonly addActivity: (entry: OfficeActivityEntry) => void
  readonly addFlow: (taskId: string, text: string) => void

  // ---- the roles and their templates
  readonly template: (role: OfficeRole) => ReturnType<typeof import('../../../shared/officeTemplates').resolveTemplate>
  readonly titleOf: (role: string) => string
  readonly advisorRoles: () => readonly OfficeAdvisorRole[]

  // ---- the repos
  readonly availableRepos: () => readonly OfficeRepoView[]
  readonly officeRepos: () => readonly OfficeRepoView[]
  readonly findOfficeRepo: (reference: string) => OfficeRepoView | undefined
  readonly requireOfficeRepo: (reference: string) => OfficeRepoView

  // ---- the per-developer settings
  readonly readDeveloperConfigs: () => ReadonlyMap<string, OfficeDeveloperConfig>
  readonly writeDeveloperConfigs: (developers: ReadonlyMap<string, OfficeDeveloperConfig>) => Promise<void>

  // ---- the saved task templates
  readonly readTemplates: () => readonly OfficeTaskTemplate[]
  readonly writeTemplates: (templates: readonly OfficeTaskTemplate[]) => Promise<void>

  // ---- the launch options of a session
  readonly officeAgentOf: (session: { readonly agent?: Session['agent'] }) => OfficeDeveloperAgent
  readonly launchOptionsFor: (
    session: { readonly id: string; readonly role: OfficeRole }
  ) => OfficeLaunchOptions & { readonly effort: OfficeEffort }
  readonly templateFor: (role: OfficeRole) => import('../officeLaunch').OfficeRoleBrief

  // ---- the knowledge hubs
  readonly knowledgeHub: KnowledgeHub
  readonly mkdirFor: (filePath: string) => Promise<void>
  readonly seedNewOffice: () => Promise<void>

  // ---- the session overrides and the launch that is being created
  readonly sessionOverrides: Map<string, OfficeSessionOverride>
  readonly rememberSessionOverride: (sessionId: string, override: OfficeSessionOverride) => void
  readonly getPendingLaunchOverride: () => PendingLaunchOverride | undefined
  readonly setPendingLaunchOverride: (value: PendingLaunchOverride | undefined) => void

  // ---- the task, question and knowledge stores
  readonly officeTasks: OfficeTaskStore
  readonly knowledgeStore: KnowledgeStore
  readonly questionHub: QuestionHub
  readonly sleepTaskSessions: (task: OfficeTask) => void
  readonly deleteTaskBriefs: (task: OfficeTask) => Promise<void>

  // ---- the tasks the wiring knows (reassigned, so it is a getter/setter pair)
  readonly getKnownTasks: () => readonly OfficeTask[]
  readonly setKnownTasks: (tasks: readonly OfficeTask[]) => void

  // ---- the sessions
  readonly pendingCreateTasks: Map<string, OfficeTask>
  readonly taskForNewSession: (role: OfficeRole, name: string) => OfficeTask | undefined
  readonly overrideForNewSession: (
    role: OfficeRole,
    name: string,
    agent: OfficeDeveloperAgent
  ) => OfficeSessionOverride | undefined
  readonly sessionsApi: OfficeSessionsApi
  readonly sessionNameOf: (sessionId: string) => string

  // ---- sending a prompt and recording what the office typed
  readonly logTool: (caller: OfficeCaller, tool: string, detail: string, taskId?: string) => void
  readonly sendPromptResistingTrust: (sessionId: string, text: string) => Promise<string>
  readonly sendOfficeText: (
    fileKey: string,
    sessionId: string,
    text: string,
    briefTaskId?: string
  ) => Promise<string>
  readonly pendingSetupNotes: Map<string, string>
  readonly pendingScopeAssignments: Map<string, PendingScopeAssignment>
  readonly markScopeWait: (task: OfficeTask, blockers: readonly OfficeTask[]) => Promise<void>
  readonly sendStep: (taskId: string, sessionId: string, label: string, text: string) => Promise<void>
  readonly officeAdvisorCwd: (role?: OfficeAdvisorRole) => string

  // ---- the service that starts the advisers
  readonly service: ReturnType<typeof createOfficeService>

  // ---- the completion reports and the project memory
  readonly reportDeps: OfficeReportDeps
  readonly saveReport: (taskId: string, markdown: string) => Promise<void>
  readonly readReport: (taskId: string) => Promise<string>
  readonly lessonsPath: () => Promise<string>
  readonly readLessons: () => readonly string[]
  readonly saveLessons: (taskId: string, lessons: readonly string[]) => Promise<void>

  // ---- the phone answers page
  readonly officeRemote: () => OfficeRemote
  readonly remoteView: () => OfficeRemoteView
  readonly reconcileRemote: () => Promise<void>
  readonly stopRemote: () => Promise<void>

  // ---- Jira and the worktree setup
  readonly jiraGuide: () => string
  readonly jiraEnabled: () => boolean
  readonly jiraSectionFor: (task: { readonly ticketId?: string }) => string
  readonly withJiraGuide: <T extends string>(text: T, task: { readonly ticketId?: string }) => string
  readonly runWorktreeSetup: (
    repoId: string | undefined,
    worktreePath: string | undefined,
    sessionId: string | undefined,
    taskId?: string
  ) => Promise<void>
  readonly createDeveloperWithSetup: (
    input: OfficeCreateDeveloperInput,
    task?: OfficeTask
  ) => Promise<OfficeSessionInfo>

  // ---- the developer slots and the queue
  readonly maxDevelopers: () => number
  readonly runningDevelopers: () => number
  readonly developerSlotFree: () => boolean
  readonly startReadyScopedAssignments: () => Promise<void>
  readonly drainDeveloperQueue: () => Promise<void>

  // ---- the tools the Office sessions call and the host that serves them
  readonly toolDeps: OfficeToolDeps
  readonly host: import('../officeMcpHost').OfficeLaunchHost

  // ---- the answers and the task actions
  readonly releaseTask: (
    task: OfficeTask,
    questions: readonly OfficeQuestion[],
    note?: string
  ) => Promise<OfficeTask>
  readonly tellOwnerAnswers: (task: OfficeTask, questions: readonly OfficeQuestion[]) => Promise<void>
  readonly applyAnswers: (answers: readonly OfficeAnswerInput[]) => Promise<void>
  readonly resendLastStep: (task: OfficeTask) => Promise<void>
  readonly retryTask: (task: OfficeTask) => Promise<void>
  readonly continueTask: (task: OfficeTask) => Promise<void>
  readonly startBacklogTask: (task: OfficeTask, note?: string) => Promise<void>
  readonly maybeAutoStartBacklog: () => Promise<void>
  readonly markReviewedTask: (task: OfficeTask) => Promise<void>
  readonly ownerSessionId: (task: OfficeTask) => string | undefined
  readonly isPmOwned: (task: OfficeTask) => boolean
  readonly nudgeTask: (task: OfficeTask, message?: string) => Promise<void>
  readonly sendNudge: (task: OfficeTask, message?: string) => Promise<void>
  readonly rerouteTask: (task: OfficeTask) => Promise<void>
  readonly escTaskSessions: (task: OfficeTask) => Promise<void>
  readonly cancelOwnerSession: (task: OfficeTask) => string | undefined
  readonly cancelTaskTree: (task: OfficeTask, by: string, tellOwner: boolean) => Promise<void>
  readonly cancelTaskForRole: (taskId: string, byRole: OfficeRole) => Promise<void>
  readonly cancelTaskAsUser: (task: OfficeTask) => Promise<void>
  readonly reopenTask: (task: OfficeTask) => Promise<void>
  readonly releaseHold: (task: OfficeTask) => Promise<void>
  readonly approvePlanTask: (task: OfficeTask) => Promise<void>
  readonly requestPlanChanges: (taskId: string, text: string) => Promise<void>

  // ---- the budgets
  readonly budgetPauses: Map<string, 'task' | 'day'>
  readonly currentAdviserSessions: () => readonly string[]
  readonly readDayOverride: () => DayOverride | null
  readonly dayCapInForce: () => number
  readonly saveDayOverride: (capUsd: number) => Promise<void>
  readonly inferBudgetScope: (task: OfficeTask) => Promise<'task' | 'day' | undefined>
  readonly checkBudget: () => Promise<void>
  readonly scheduleBudgetCheck: () => void
  readonly stopBudgetCheck: () => void
  readonly startBudgetCheck: () => void

  // ---- landing and the open pull requests
  readonly landQueues: Map<string, Promise<void>>
  readonly serialLand: (key: string, run: () => Promise<void>) => Promise<void>
  readonly appendMergeReport: (taskId: string, message: string) => Promise<void>
  readonly developerWorktreeOf: (task: OfficeTask) => DeveloperWorktree | undefined
  readonly landMode: () => 'merge' | 'pr'
  readonly riskForTask: (task: OfficeTask) => Promise<OfficeTaskRisk | undefined>
  readonly ghRunForPr: import('../../git/pullRequest').GhRun
  readonly openPrForTask: (task: OfficeTask) => Promise<void>
  readonly landTaskOnce: (task: OfficeTask, worktreeId: string, mode?: OfficeLandMode) => Promise<void>
  readonly landTask: (task: OfficeTask, mode?: OfficeLandMode) => Promise<void>
  readonly landAllForRepo: (repoId: string) => Promise<void>
  readonly ensurePrPoll: () => void
  readonly pollOpenPrs: () => Promise<void>
  readonly stopPrPoll: () => void
  readonly startPrPoll: () => void

  // ---- the task links and the actions the window triggers
  readonly openTaskLink: (
    shell: NonNullable<OfficeWiringDeps['shell']>,
    taskId: string,
    kind: 'brief' | 'pr'
  ) => Promise<void>
  readonly resolveTask: (reference: string) => Promise<OfficeTask>
  readonly taskAction: (taskId: string, action: OfficeTaskAction) => Promise<void>

  // ---- the developers and the advisers
  readonly setDeveloperConfig: (sessionId: string, config: OfficeDeveloperConfig | null) => Promise<void>
  readonly forgetDeveloperOverride: (sessionId: string) => Promise<void>
  readonly removeSessionForGood: (sessionId: string) => void
  readonly cleanupDeveloperNow: (sessionId: string) => Promise<void>
  readonly cleanupDeveloper: (sessionId: string) => Promise<void>
  readonly freshAdvisor: (role: OfficeAdvisorRole) => Promise<void>
  readonly summarizeFreshAdvisor: (role: OfficeAdvisorRole) => Promise<void>
  readonly resetAdvisors: () => Promise<void>

  // ---- the templates, the release notes, the GitHub issues and Jira
  readonly saveTemplate: (taskId: string) => Promise<void>
  readonly deleteTemplate: (templateId: string) => Promise<void>
  readonly releaseNotes: (days: number) => Promise<OfficeReleaseNotes>
  readonly importIssues: (repoId: string) => Promise<void>
  readonly setTaskPriority: (taskId: string, priority: OfficeTaskPriority) => Promise<void>
  readonly importJira: (rawTicketIds: unknown, repoId: string | null | undefined) => Promise<void>
  readonly addRepo: (folder: string) => Promise<void>
  readonly removeRepo: (repoId: string) => Promise<void>

  // ---- the knowledge builds
  readonly checkedBuildFolder: (raw: string) => Promise<string>
  readonly knowledgeTargetFor: (role: OfficeRole) => Promise<KnowledgeTarget>
  readonly startKnowledgeBuild: (rawFolder: string) => Promise<string>
  readonly finishKnowledgeBuild: (rawFolder: string, summary: string) => Promise<string>
  readonly askJarvisToBuildKnowledge: (folder: string) => Promise<void>
  readonly knowledgeApi: OfficeKnowledgeApi

  // ---- the auto recovery
  readonly agentErrors: Map<string, import('../officeAutoRecovery').AgentErrorState>
  readonly hangs: Map<string, { readonly at: number; readonly notified: boolean }>
  readonly autoFailures: Map<string, number>
  readonly backingOff: (key: string, now: number) => boolean
  readonly stuckMarker: (
    role: OfficeAdvisorRole,
    message: string,
    now: number,
    stage: number
  ) => OfficeTaskStuck
  readonly resumeDayBudgetIfDue: (task: OfficeTask, now: number) => Promise<void>
  readonly resumeQuotaPauseIfDue: (
    task: OfficeTask,
    now: number,
    useOpencodeWindow: boolean
  ) => Promise<void>
  readonly recoverHang: (task: OfficeTask, sessionId: string, now: number) => Promise<void>
  readonly noticeWaitingForInput: (task: OfficeTask, sessionId: string, now: number) => Promise<void>
  readonly retryAgentError: (task: OfficeTask, sessionId: string, now: number) => Promise<boolean>
  readonly climbStuckLadder: (
    task: OfficeTask,
    now: number,
    ownerActivityAt: number | undefined
  ) => Promise<void>
  readonly checkStuckOwners: () => Promise<void>
  readonly recoverMissingOwner: (task: OfficeTask, role: string) => Promise<void>
  readonly scheduleStuckWatch: () => void
  readonly stopStuckWatch: () => void
  readonly startStuckWatch: () => void

  // ---- the PM's round and the idle Office sessions
  readonly refreshLongAdviser: (tasks: readonly OfficeTask[]) => Promise<void>
  readonly removeIdleOfficeSessions: (tasks: readonly OfficeTask[]) => Promise<void>
  readonly lifecycleCleanupTask: (task: OfficeTask, reason: string) => Promise<void>
  readonly runLifecycleCleanup: (
    tasks: readonly OfficeTask[],
    mergedTaskIds?: ReadonlySet<string>
  ) => Promise<void>
  readonly checkPmRound: () => Promise<void>
  readonly schedulePmRound: () => void
  readonly stopPmRound: () => void
  readonly startPmRound: () => void

  // ---- the usage limit and the restart
  readonly pauseForQuota: (sessionId: string) => Promise<void>
  readonly continueQuotaTasks: () => Promise<void>
  readonly continueRestartTasks: () => Promise<void>
  readonly activityOf: (sessionId: string) => import('../officeRecovery').SessionActivity
  readonly pauseLostTasks: () => Promise<void>

  // ---- the snapshot the window sees
  readonly buildSnapshot: () => Promise<OfficeSnapshot>
  readonly reportError: (where: string, error: unknown) => void
  readonly pushNow: () => void
  readonly schedulePush: () => void
  readonly stopPush: () => void
  readonly subscribeToStore: () => void
  readonly developerSessions: () => readonly { readonly sessionId: string; readonly worktreeId?: string }[]
  readonly flowWarningsFor: (settings: OfficeSettingsFile) => ReturnType<typeof import('../../../shared/officeFlowPlan').flowWarnings>
  readonly markAsked: () => void
  readonly isAsked: () => boolean
  readonly getErrors: () => readonly OfficeErrorEntry[]
  readonly setErrors: (errors: readonly OfficeErrorEntry[]) => void
  readonly getKnownOpenQuestionIds: () => ReadonlySet<string>
  readonly setKnownOpenQuestionIds: (ids: ReadonlySet<string>) => void

  // ---- what Jarvis may do
  readonly resolveDeveloper: (reference: string) => OfficeDeveloperInfo
  readonly adviserLine: (advisor: OfficeSnapshot['advisors'][number]) => string
  readonly taskCounts: (tasks: OfficeSnapshot['tasks']) => string
  readonly jarvisApi: OfficeJarvisApi,
  /** Registers the window's IPC channels (the Electron import stays lazy). */
  readonly registerOfficeIpc: () => void
}
