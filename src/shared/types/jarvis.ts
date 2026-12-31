// Shared contract: Jarvis - its settings, schedules and the window-side commands it sends.
// Split out of the old single-file contract; this file is re-exported by ../types.ts, so every caller keeps
// the same import path.

import type { Id, UiMode, SoundEvent } from './base'


/** D54: an instruction SessionDeck gives Jarvis at a local time. */
export interface JarvisSchedule {
  readonly id: string
  /** Short name shown in the list (may be empty). */
  readonly label: string
  /** What Jarvis is told, e.g. "wake API and send 'pull and run the tests'". */
  readonly instruction: string
  /** Local time, minutes after midnight (0..1439). */
  readonly minutes: number
  /** Weekdays 0 = Sunday .. 6; empty = every day. */
  readonly days: readonly number[]
  /** Runs once, then stays in the list as done. */
  readonly once: boolean
  readonly enabled: boolean
  readonly createdAt: number
  /** Epoch ms of the last run; null = never. */
  readonly lastRunAt: number | null
}


/** D54: the result of one voice command: the words heard (null = nothing understood) and what sending them did. */
export interface JarvisVoiceResult {
  readonly heard: string | null
  readonly result: string | null
}


/** D147: one tool the MCP endpoint offers (the same set for Jarvis and outside agents). */
export interface McpToolInfo {
  readonly name: string
  readonly description: string
}


/** D147: live state of the MCP endpoint, shown in Settings > MCP. */
export interface JarvisMcpInfo {
  /** True once the server listens (from app launch until shutdown). */
  readonly running: boolean
  /** Endpoint URL, e.g. http://127.0.0.1:47321/mcp; empty while not running. */
  readonly url: string
  /** The outside agents' bearer token (stable between launches); Jarvis has its own per-run token. */
  readonly token: string
  /** The port the server actually listens on (0 while not running). */
  readonly port: number
  /** The port chosen in Settings > MCP (the one the server tries to listen on). */
  readonly configuredPort: number
  /** True when the configured port was busy and another one is in use. */
  readonly portBusy: boolean
  /** Every tool the endpoint can offer. */
  readonly tools: readonly McpToolInfo[]
}


/** D53: Jarvis asks the user before a destructive action; the renderer answers with jarvisConfirmReply(id, yes). */
export interface JarvisConfirmRequest {
  readonly id: string
  readonly title: string
  readonly message: string
  readonly confirmLabel: string
}


/** D55: a window-side action Jarvis asks for (main resolves names to ids first; the renderer runs it with the UI's own hooks). */
export type JarvisUiAction =
  | { readonly kind: 'state' }
  | { readonly kind: 'mode'; readonly mode: UiMode }
  | { readonly kind: 'view'; readonly view: 'terminal' | 'grid' | 'hub' }
  | { readonly kind: 'grid'; readonly preset?: string; readonly cells?: readonly (Id | null)[] }
  | { readonly kind: 'split'; readonly how: 'right' | 'down' | 'unsplit' }
  | { readonly kind: 'openToSide'; readonly id: Id; readonly direction: 'right' | 'down' }
  | { readonly kind: 'sidebar'; readonly open: boolean }
  // D74: show a file in the side-panel viewer (Jarvis tool preview_file). `text` is a path main can resolve for the session.
  | { readonly kind: 'previewFile'; readonly sessionId: Id; readonly text: string }
  | { readonly kind: 'sidePanel'; readonly open: boolean; readonly tab?: 'notes' | 'activity' | 'queue' | 'changes' }
  | { readonly kind: 'dialog'; readonly name: 'settings' | 'costs' | 'search' | 'away' | 'palette' | 'newSession' | 'none'; readonly section?: string }
  | { readonly kind: 'zoom'; readonly action: 'in' | 'out' | 'reset' }
  | { readonly kind: 'worker'; readonly op: 'show' | 'dismiss' | 'leave'; readonly workerId?: string }
  // D58: the rest of the screen.
  | { readonly kind: 'sound'; readonly enabled?: boolean; readonly volume?: number; readonly events?: Readonly<Partial<Record<SoundEvent, JarvisSoundChoice>>>; readonly test?: SoundEvent }
  | ({ readonly kind: 'sidebarView' } & JarvisSidebarView)
  | { readonly kind: 'search'; readonly op: 'find' | 'next' | 'previous' | 'close'; readonly query?: string }
  | { readonly kind: 'tabs'; readonly op: 'next' | 'previous' | 'closeOthers' | 'closeAll' }
  | { readonly kind: 'changesFile'; readonly worktreeId: Id; readonly path: string | null; readonly view: 'diff' | 'preview' }
  | { readonly kind: 'changesStep'; readonly worktreeId: Id; readonly delta: 1 | -1 }
  | { readonly kind: 'changesLayout'; readonly worktreeId: Id; readonly tree?: boolean; readonly sideBySide?: boolean }
  // D71: the terminal / graphics preferences kept by the window (localStorage), and the sidebar width.
  | { readonly kind: 'terminalPrefs'; readonly renderer?: 'auto' | 'webgl' | 'canvas' | 'dom'; readonly effects?: 'auto' | 'full' | 'reduced'; readonly scrollbackLines?: number; readonly zoomPercent?: number; readonly rightClick?: 'menu' | 'copy-paste' }
  | { readonly kind: 'sidebarWidth'; readonly width: number | 'reset' | null }
  | { readonly kind: 'jarvisPrefs'; readonly speak?: boolean; readonly panelWidth?: number | 'reset' | null }


/** D58: a notification sound as Jarvis sets it (same shape as the Settings > Sound choice). */
export type JarvisSoundChoice =
  | { readonly kind: 'builtin'; readonly id: string }
  | { readonly kind: 'file'; readonly path: string }
  | { readonly kind: 'none' }


/** D58: how the sidebar list looks; every field is optional (only the given ones change). */
export interface JarvisSidebarView {
  readonly groupBy?: 'groups' | 'status'
  readonly showWorkspaces?: boolean
  /** '' clears the search. */
  readonly search?: string
  /** Status ids to show (null = "No status"); [] clears the filter. */
  readonly statusFilter?: readonly (Id | null)[]
  readonly closedSection?: 'collapsed' | 'expanded'
  /** Status sections and folder buckets (groups are stored, see group_change). */
  readonly sections?: 'collapseAll' | 'expandAll'
  /** D61: how sessions are ordered inside each section, worktree and Hub column. */
  readonly sort?: 'manual' | 'attention' | 'recent' | 'newest' | 'name'
}


/** D55: one window command from Jarvis; `mode` = the mode the targets live in (the window switches to it first). */
export interface JarvisUiCommand {
  readonly id: string
  readonly mode?: UiMode
  readonly action: JarvisUiAction
}


/** D53: the Jarvis session. */
export interface JarvisSettings {
  /** Value of Claude's `--model` for Jarvis (an alias like "sonnet" or a full model id). Empty = Claude's own default. */
  readonly model: string
  /** D54: which agent runs Jarvis. Changing it starts a new Jarvis conversation on the next open. */
  readonly agent: 'claude' | 'opencode' | 'cursor'
  /** D54: "provider/model" when Jarvis runs on OpenCode; empty = OpenCode's own default. */
  readonly opencodeModel: string
  /** Plain Cursor model name when Jarvis runs on Cursor; empty = Cursor's own default. */
  readonly cursorModel: string
  /** D80: opt-in (default off). Jarvis checks the fleet on a timer and is told when a session needs it (stuck, waiting, failed). */
  readonly watchEnabled: boolean
  /** D80: minutes between watch checks (MIN_WATCH_MINUTES..MAX_WATCH_MINUTES). */
  readonly watchEveryMinutes: number
  /** D80: opt-in (default off). Jarvis may run a multi-session task plan (plan_create and friends). */
  readonly plansEnabled: boolean
  /**
   * D151 (#21): Jarvis asks Yes/No before one action (bulk_action, broadcast_prompt) touches MORE than this many
   * sessions. Default 1 ("more than 1 session"); 0 = never ask. 0..BULK_CONFIRM_MAX.
   */
  readonly bulkConfirmOver: number
}

export const BULK_CONFIRM_MAX = 100


export const MIN_WATCH_MINUTES = 1

export const MAX_WATCH_MINUTES = 120


/** Jarvis model ids: letters, digits and . _ : [ ] - (they reach cmd.exe as a launch argument). */
export const JARVIS_MODEL_RE = /^[A-Za-z0-9._:[\]-]*$/

export const JARVIS_MODEL_MAX = 100


/**
 * D79: an OpenCode model set on one session (`set_session_model`): letters, digits, `.`, `-`, `_`, `/` and `:` only,
 * at most 100 characters. A value starting with `-` is refused separately (it would look like a CLI flag).
 */
export const SESSION_MODEL_RE = /^[A-Za-z0-9._\-/:]+$/

export const SESSION_MODEL_MAX = 100
