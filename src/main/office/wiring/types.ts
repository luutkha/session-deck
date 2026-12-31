// Office mode (D101): the wiring's own public input types — the dependencies the app hands in, the shape it
// returns and the task input it accepts. They live apart from the behaviour so every capability can use them.

import type { OfficeFlowRoute, OfficeSettingsFile, OfficeSnapshot, OfficeSubmitOptions } from '../../../shared/officeTypes'
import type { MergeResult, RuntimeState, Session, TimelineTurn } from '../../../shared/types'
import type { LaunchExtras } from '../../app/startOptions'
import type { SessionController } from '../../app/sessionController'
import type { SessionStore } from '../../store/SessionStore'
import type { OfficeJarvisApi, OfficeKnowledgeApi } from '../officeContract'
import type { OpencodeQuotaSeen } from '../officeAutoRecovery'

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

