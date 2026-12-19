// Shared contract: the primitive types every domain speaks (ids, agent kinds, UI modes, attention reasons).
// Split out of the old single-file contract; this file is re-exported by ../types.ts, so every caller keeps
// the same import path.


export type Id = string


export type SessionRun = 'running' | 'exited'


/** Which coding agent a session runs. Absent on a stored session = 'claude'. */
export type AgentKind = 'claude' | 'opencode' | 'cursor' | 'shell'


/**
 * OpenCode tool-permission policy (D79, D10): 'yolo' merges `permission: {"*": "allow"}` into the session's own
 * config content and is the default; 'ask' leaves the user's own OpenCode permission rules untouched.
 */
export type OpencodePermissions = 'yolo' | 'ask'


/** Which UI a session belongs to (D31). 'code' = it lives in a git worktree (Session.worktreeId present). */
export type UiMode = 'ops' | 'code' | 'office'


/** D53: a special session kind. Only 'jarvis' exists. */
export type SessionRole = 'jarvis'


/** unread = the user flagged the session themselves (Mark as unread): silent, never a sound or notification. */
export type AttentionReason = 'permission' | 'idle' | 'done' | 'bell' | 'unread'


/** working = a turn is running; needs-input = Claude is asking for permission/input; finished = the turn ended. */
export type SessionActivity = 'working' | 'needs-input' | 'finished'



/** Sounds can also be played for quota warnings, which are not tied to a session. */
/** D102: 'office-question' = new questions in the Office Question hub; 'office-report' = a task's completion report. */
export type SoundEvent = Exclude<AttentionReason, 'unread'> | 'quota' | 'office-question' | 'office-report'
