// What the Jarvis tool files need from the app (D53): the store, the controller, the queue and the very paths
// the UI itself uses. Split out of jarvisTools.ts so the tool modules can depend on it without a cycle.
import type {
  AwaySummary,
  ConversationSearchResult,
  CreateSessionInput,
  CreateWorktreeInput,
  CreateWorktreeResult,
  Id,
  JarvisSchedule,
  NoteAuthor,
  NoteLink,
  QueuedPrompt,
  Repo,
  RepoBranches,
  RuntimeState,
  Session,
  StoreData,
  TimelineTurn,
  UsageState,
  WorktreeChanges
} from '../../../shared/types'
import type { ScheduleInput } from '../scheduleService'
import type { JarvisAppDeps } from '../appTools'
import type { JarvisUi } from '../uiTools'
import type { JarvisControlDeps } from '../controlTools'
import type { JarvisSystemDeps } from '../systemTools'
import type { TranscriptMessage } from '../../transcripts/conversationSearch'
import type { CodeGitOps } from '../../app/codeGitOps'

export interface ConfirmRequest {
  readonly title: string
  readonly message: string
  readonly confirmLabel: string
}

export interface JarvisToolDeps {
  readonly getData: () => StoreData
  readonly getRuntime: (id: Id) => RuntimeState | undefined
  readonly controller: {
    createSession(input: CreateSessionInput): Session
    forkSession(id: Id): Session | Promise<Session>
    /** D88: moves an Ops session into a Code-mode worktree (see SessionController.moveToWorktree). */
    moveToWorktree(id: Id, worktreeId: Id): Session
    /** D88: the reverse, for the undo. */
    moveToOps(id: Id, cwd: string, groupId: Id | null): Session
    /** D79/D81: change an OpenCode or Cursor session's model (see SessionController.setOpencodeModel). */
    setOpencodeModel(id: Id, model: string | undefined): 'restarted' | 'next-start' | 'restart-failed'
    removeSession(id: Id): void
    removeWorktree(id: Id): void
    closeSession(id: Id): void
    reopenSession(id: Id): void | Promise<void>
    restartSession(id: Id): Promise<void>
    sleepSession(id: Id): void
    wakeSession(id: Id): boolean
    resumeInBackground(id: Id): boolean
    writeToPty(id: Id, data: string): void
  }
  readonly store: {
    renameSession(id: Id, name: string): void
    setSessionStatus(id: Id, statusId: Id | null): void
    moveSession(id: Id, groupId: Id | null, index: number): void
    setSessionNotes(id: Id, notes: string, by?: NoteAuthor): void
    /** D148: the one-line Next step of the session's notes. */
    setSessionNextStep(id: Id, nextStep: string, by?: NoteAuthor): void
    /** D148: the notes link chips. */
    setSessionNoteLinks(id: Id, links: readonly NoteLink[], by?: NoteAuthor): void
    setSessionTags(id: Id, tags: readonly string[]): void
    setKeepAwake(id: Id, keepAwake: boolean): void
    /** D139: Keep cache (warm prompt cache + never auto-sleep). */
    setKeepCache(id: Id, keepCache: boolean): void
    createGroup(name: string): { readonly id: Id; readonly name: string }
    removeGroup(id: Id): void
    setSessionQueue(id: Id, items: readonly QueuedPrompt[]): void
  }
  /** The queue of a session changed (D47): an idle session gets its first prompt at once. */
  readonly queueChanged: (id: Id) => void
  /** The rendered screen of a session (see screenText.ts); '' when nothing was printed yet. */
  readonly screenText: (id: Id, lines: number) => Promise<string>
  /** Raw pty output (for the folder-trust check). */
  readonly rawOutput: (id: Id) => string
  /**
   * True once SessionDeck's auto-trust has answered this process's folder-trust menu (D101/W6).
   * When set, waitUntilReady must not treat leftover menu text in rawOutput as an open trust prompt.
   */
  readonly wasTrustAnswered?: (id: Id) => boolean
  readonly timeline: (id: Id) => readonly TimelineTurn[]
  readonly search: (query: string) => Promise<ConversationSearchResult>
  /** D54/D79/D81: the reply to the last prompt from the saved conversation (a Claude transcript or an OpenCode export) or, for Cursor, its last reported reply; null when there is none. */
  readonly lastAnswer: (session: Session) => Promise<string | null>
  /** D91: the saved user/assistant messages of a session (Claude transcript or OpenCode export); null when it has none (shell, Cursor, no id yet). */
  readonly conversation: (session: Session) => Promise<readonly TranscriptMessage[] | null>
  readonly usage: () => UsageState
  /** Every recorded turn of every session (cost today). */
  readonly allTurns: () => readonly TimelineTurn[]
  readonly lastAway: () => AwaySummary | null
  /** D151 (#18): the morning brief text (local data, no tokens); absent = the tool says it is not available. */
  readonly morningBrief?: () => Promise<string>
  /** D54: Jarvis's scheduled instructions (scheduleService). */
  readonly schedules: {
    list(): readonly JarvisSchedule[]
    add(input: ScheduleInput): JarvisSchedule
    remove(id: string): JarvisSchedule
    setEnabled(id: string, enabled: boolean): JarvisSchedule
  }
  /** D54: Code mode, the same paths as the IPC (codeWiring). */
  readonly code: {
    addRepo(folder: string): Promise<Repo>
    createWorktree(input: CreateWorktreeInput): Promise<CreateWorktreeResult>
    branches(repoId: Id): Promise<RepoBranches>
    changes(worktreeId: Id): Promise<WorktreeChanges>
    removeWorktree(worktreeId: Id): void
    /** D60: commit, push, pull request, merge, removal facts and delete from disk (the Changes panel's paths). */
    readonly git: CodeGitOps
  }
  /** Shows the session in the window (like a click on its card). */
  readonly openSession: (id: Id) => void
  /** Asks the user Yes/No in the app; false on No, timeout or no window. */
  readonly confirm: (request: ConfirmRequest) => Promise<boolean>
  /** Epoch ms of the session's last process start / last output, undefined when unknown. */
  readonly startedAt: (id: Id) => number | undefined
  readonly lastOutputAt: (id: Id) => number | undefined
  readonly now: () => number
  readonly sleep: (ms: number) => Promise<void>
  readonly newId: () => string
  /** One line per action, for the Jarvis action log. */
  readonly log: (tool: string, detail: string) => void
  /** D55: the rest of the app (settings, queue, checklist, statuses, presets, quota, Code mode extras, windows). */
  readonly app: JarvisAppDeps
  /** D55: asks a window to change what is on screen; resolves with what it did. */
  readonly ui: JarvisUi
  /** D58: the last parts of the app (Code tree, links, files, the app window). */
  readonly control: JarvisControlDeps
  /** D71: the PC (specs, screens, GPU) and the GPU preference; the app load is counted here from the store. */
  readonly system: Omit<JarvisSystemDeps, 'appLoad'>
}
