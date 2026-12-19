// What the app-wide Jarvis tools need from the app (D55), and what they share with the other Jarvis tool files: the
// undo stack, the prompt sender and the tool lookup. The interfaces live here so the tool modules can use them
// without a cycle.
import type {
  AppSettings,
  FileDiff,
  Id,
  QuotaAutopilotState,
  Session,
  UsageRefreshResult,
  WindowState,
  WorkerInfo
} from '../../../shared/types'
import type { McpTool } from '../mcpProtocol'

/** What the app tools need besides JarvisToolDeps. Wired in index.ts with the same functions the IPC handlers use. */
export interface JarvisAppDeps {
  readonly getSettings: () => AppSettings
  /** Validates the patch exactly like the Settings dialog's IPC, then saves it. */
  readonly updateSettings: (rawPatch: unknown) => AppSettings
  /** Validates and saves a checklist (like the notes panel's IPC). */
  readonly setChecklist: (id: Id, rawItems: unknown) => void
  readonly sendQueuedNow: (id: Id, promptId: string) => void
  readonly renameGroup: (id: Id, name: string) => void
  readonly setGroupCollapsed: (id: Id, collapsed: boolean) => void
  readonly reorderGroups: (order: readonly Id[]) => void
  /** Validates (name, colour) and adds or replaces a status. */
  readonly upsertStatus: (raw: unknown) => void
  readonly removeStatus: (id: Id) => void
  readonly reorderStatuses: (order: readonly Id[]) => void
  /** Validates and saves a preset (same checks as the New Session dialog's IPC). */
  readonly savePreset: (raw: unknown) => void
  readonly removePreset: (id: Id) => void
  readonly clearAttention: (id: Id) => void
  readonly markUnread: (id: Id) => void
  readonly refreshUsage: () => Promise<UsageRefreshResult>
  readonly autopilot: {
    state(): Promise<QuotaAutopilotState>
    sleepIdle(): Promise<readonly Id[]>
    wake(sendContinue: boolean): Promise<readonly Id[]>
  }
  readonly removeRepo: (id: Id) => void
  readonly fileDiff: (worktreeId: Id, path: string) => Promise<FileDiff>
  readonly workers: () => readonly WorkerInfo[]
  readonly windowState: () => WindowState
  readonly popOutCode: () => void
  readonly dockCode: () => void
}

/** What createJarvisTools shares with the extra tool files. */
export interface ToolContext {
  readonly pushUndo: (label: string, run: () => void | Promise<void>) => void
  readonly sendPrompt: (session: Session, prompt: string, when: 'auto' | 'now' | 'queue') => Promise<string>
  /** Another tool by name (bulk actions reuse the single-session tools). */
  readonly tool: (name: string) => McpTool
}
