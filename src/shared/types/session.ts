// Shared contract: sessions, groups, statuses, presets and the runtime state of a running session.
// Split out of the old single-file contract; this file is re-exported by ../types.ts, so every caller keeps
// the same import path.

import type { OfficeRole } from '../officeTypes'
import type { NoteAuthor, NoteLinkKind } from '../noteDetails'
import type { Id, AgentKind, OpencodePermissions, SessionRun, SessionActivity, AttentionReason, SessionRole } from './base'


export interface StatusDef {
  readonly id: Id
  readonly name: string
  readonly color: string // CSS hex, e.g. "#4caf50"
}


export interface ChecklistItem {
  readonly id: string // unique within the session, 1..64 chars
  readonly text: string // 1..300 chars
  readonly done: boolean
}


/** D148: a labelled link (or file reference) attached to a session's notes (Notes panel link chips). */
export interface NoteLink {
  readonly id: string // unique within the session, 1..64 chars
  readonly kind: NoteLinkKind // ticket | mr | doc | ci | preview | log | file | other
  readonly label: string // 1..NOTE_LINK_LABEL_MAX chars after trimming
  readonly url: string // http(s) URL, or a path for kind 'file'
}


/** A prompt waiting to be typed into a session when its current turn finishes (prompt queue, D47). */
export interface QueuedPrompt {
  readonly id: string // unique within the session, 1..64 chars
  readonly text: string // 1..QUEUE_TEXT_MAX chars after trimming
  readonly addedAt: number // epoch ms
}


/** Prompt queue limits (D47): items per session and characters per prompt. */
export const QUEUE_MAX_ITEMS = 20

export const QUEUE_TEXT_MAX = 4000


export interface Group {
  readonly id: Id
  readonly name: string
  readonly collapsed: boolean
}


export interface Session {
  readonly id: Id
  readonly name: string
  readonly cwd: string
  readonly groupId: Id | null // null = ungrouped
  readonly statusId: Id | null // user-assigned; null = none
  readonly order: number // position within its group
  readonly createdAt: number // epoch ms
  readonly claudeArgs: readonly string[] // extra args for `claude`
  /** Claude Code conversation id (UUID). First start uses `--session-id <id>`; later starts use `--resume <id>` so the same conversation comes back. Optional only for sessions saved before this field existed. */
  readonly claudeSessionId?: string
  /** Which agent runs here; absent = 'claude' (sessions saved before OpenCode support). */
  readonly agent?: AgentKind
  /** OpenCode conversation id (ses_...), reported by the injected plugin after the first start; resume uses `opencode -s <id>`. */
  readonly opencodeSessionId?: string
  /** D92: a shell session that runs one of the extra coding-agent CLIs (registry id in shared/cliAgents.ts) instead of a shell program. Only on agent 'shell' sessions: they behave like shells (no status, no queue, no resume). */
  readonly cliAgent?: string
  /** Cursor only (D81): the chat id (`conversation_id` of Cursor's hook payloads), learned after the first turn; resume uses `agent --resume <id>`. */
  readonly cursorChatId?: string
  /** OpenCode only: "provider/model", injected via the config content `model` key (the TUI CLI has no --model flag). Absent or empty = OpenCode's own default. */
  readonly model?: string
  /** OpenCode only (D79): how tool permissions are handled. Absent = 'yolo' (D10 default); 'ask' keeps the user's own OpenCode rules. */
  readonly opencodePermissions?: OpencodePermissions
  /** Present (epoch ms) = the user closed this session: its process is stopped and it lives in the sidebar "Closed" section until reopened. A process that merely exits stays open (not closed). */
  readonly closedAt?: number
  /** True = never auto-sleep this session (the idle timer skips it; a manual Sleep still works). Absent = false. */
  readonly keepAwake?: boolean
  /** D151 (#31): no desktop notice and no attention sound for this session (its bell and badges stay). */
  readonly muted?: boolean
  /**
   * D137: True = keep the agent's prompt cache warm: never auto-sleep, and after the agent-specific idle
   * window send a no-op keep-cache prompt. Absent = false. Plain shell (no cliAgent) ignores the flag.
   */
  readonly keepCache?: boolean
  /** Free-text notes for this session (max 20000 chars). Absent = none. */
  readonly notes?: string
  /** D148: one-line Next step shown at the top of the Notes panel and on the card tooltip; absent = none. */
  readonly nextStep?: string
  /** D148: link chips shown in the Notes panel (ticket, MR/PR, doc, CI, preview, log, file); absent or empty = none. */
  readonly noteLinks?: readonly NoteLink[]
  /** D148: epoch ms of the last notes / next step / links write. Absent = never recorded. */
  readonly notesUpdatedAt?: number
  /** D148: who made that write (the Notes panel = user, Jarvis / an outside MCP agent = agent). Absent = unknown. */
  readonly notesUpdatedBy?: NoteAuthor
  /** D86: short labels the user put on this session (max SESSION_TAGS_MAX, each up to SESSION_TAG_MAX_LENGTH chars, case-insensitively unique). Absent or empty = none. */
  readonly tags?: readonly string[]
  /** Work-in-progress checklist (max 100 items). Absent or empty = none. */
  readonly checklist?: readonly ChecklistItem[]
  /** Prompts typed in one by one as turns finish (D47; max QUEUE_MAX_ITEMS). Absent or empty = none. */
  readonly queue?: readonly QueuedPrompt[]
  /** Code mode (D31): the worktree this session runs in (its cwd is the worktree path). Absent = an Ops session. */
  readonly worktreeId?: Id
  /** D53: 'jarvis' = the one session that controls the app (pinned in the sidebar, gets SessionDeck's MCP tools). Absent = a normal session. */
  readonly role?: SessionRole
  /** D101: the Office role this session plays (BA, SA, Tech Lead, DBA or Developer). Main sets it; absent = not an Office session. */
  readonly officeRole?: OfficeRole
  /** D61: epoch ms of the last prompt, finished turn or typing in this session (main sets it, throttled). Absent = never seen active; sorts by `createdAt`. */
  readonly lastActiveAt?: number
}


/** Persisted document (JSON on disk). Runtime-only data (run state, attention) is NOT persisted. */
/** One match in a past conversation (D52 conversation search). */
export interface ConversationHit {
  readonly sessionId: Id
  readonly role: 'user' | 'assistant'
  /** A short excerpt around the match, whitespace collapsed. */
  readonly snippet: string
  /** Where the match starts in `snippet`, and its length. */
  readonly matchStart: number
  readonly matchLength: number
  /** Epoch ms of the message, null when the transcript has no timestamp. */
  readonly at: number | null
}


export interface ConversationSearchResult {
  /** Newest first. */
  readonly hits: readonly ConversationHit[]
  /** True when more matches existed than were returned. */
  readonly truncated: boolean
  /** How many session transcripts were read. */
  readonly searchedSessions: number
}


/** A saved New Session form (D49): one click starts a session with these values. */
export interface SessionPreset {
  readonly id: Id
  /** 1..PRESET_NAME_MAX chars, trimmed. */
  readonly name: string
  readonly cwd: string
  readonly agent: AgentKind
  /** OpenCode only: "provider/model". Absent = OpenCode's own default. */
  readonly model?: string
  /** Claude only (includes --remote-control when chosen). */
  readonly claudeArgs: readonly string[]
  /** A group or status deleted later is simply left out when the preset is used. */
  readonly groupId: Id | null
  readonly statusId: Id | null
}


export const PRESET_MAX = 30

export const PRESET_NAME_MAX = 60


export interface RuntimeState {
  readonly sessionId: Id
  readonly run: SessionRun
  readonly exitCode: number | null
  readonly attention: AttentionReason | null // cleared on focus or user input
  /** Epoch ms when the current attention was raised; absent while attention is null. */
  readonly attentionAt?: number
  /** What Claude is doing right now (from Claude Code hooks). Absent/null = unknown (no hook seen yet). */
  readonly activity?: SessionActivity | null
  /** Text of the last permission/notification request (hook payload message, max 300 chars) while needs-input. */
  readonly activityMessage?: string | null
  /** Epoch ms of the last activity change. */
  readonly activityAt?: number
  /** True while the session is asleep: its Claude process was stopped to free memory and CPU; opening it resumes the same conversation. */
  readonly sleeping?: boolean
  /** True while the running Claude process has Remote Control active (claude.ai/code or the phone app can drive it). */
  readonly remoteControl?: boolean
  /**
   * OpenCode only (D79): health of the injected plugin. Absent = not known yet (still starting); 'ok' = at least one
   * plugin event arrived; 'missing' = silence past the grace window, so the session's status cannot be trusted.
   */
  readonly opencodePlugin?: 'ok' | 'missing'
}


export interface CreateSessionInput {
  readonly cwd: string
  readonly name?: string
  readonly groupId?: Id | null
  readonly statusId?: Id | null
  readonly claudeArgs?: readonly string[]
  /** Defaults to AppSettings.agents.defaultAgent in the renderer; absent = 'claude'. */
  readonly agent?: AgentKind
  /** OpenCode only: "provider/model". */
  readonly model?: string
  /** OpenCode only (D79): 'yolo' (default when absent) or 'ask' (use the user's own OpenCode permission rules). */
  readonly opencodePermissions?: OpencodePermissions
  /** D92: with agent 'shell', run this extra agent CLI (registry id) in the terminal instead of a shell program. */
  readonly cliAgent?: string
  /** Code mode: start the session inside this worktree. Main then uses the worktree path as cwd (input.cwd is ignored). */
  readonly worktreeId?: Id
  /** D53: main only (the IPC validation rejects this key); set when SessionDeck creates the Jarvis session. */
  readonly role?: SessionRole
  /** D101: main only (the IPC validation rejects this key); the Office role of the new session. */
  readonly officeRole?: OfficeRole
}


export interface HookEvent {
  readonly sessionId: Id
  readonly event: 'Notification' | 'Stop' | 'UserPromptSubmit' | 'AgentSession' | 'CursorAnswer'
  /** Notification text; for 'AgentSession' it is the OpenCode session id the plugin reports. */
  readonly message?: string
  /** UserPromptSubmit only: the start of the user's prompt (trimmed, max TIMELINE_PROMPT_MAX chars). Absent = unknown. */
  readonly prompt?: string
  /** Per-process id the OpenCode plugins report (the owner process vs its child workers). Absent for Claude hooks. */
  readonly proc?: string
  /** Cursor hooks only (D81): the `conversation_id` of the hook payload (the chat id `agent --resume` takes). */
  readonly chatId?: string
  /** 'CursorAnswer' only: the agent's final reply text (Cursor's `afterAgentResponse` hook), capped. */
  readonly answer?: string
}


export const DEFAULT_STATUSES: readonly StatusDef[] = [
  { id: 'todo', name: 'Todo', color: '#9e9e9e' },
  { id: 'working', name: 'Working', color: '#42a5f5' },
  { id: 'waiting', name: 'Waiting', color: '#ffb300' },
  { id: 'review', name: 'Review', color: '#ab47bc' },
  { id: 'done', name: 'Done', color: '#66bb6a' }
]


export const SESSION_TAGS_MAX = 10

export const SESSION_TAG_MAX_LENGTH = 24
