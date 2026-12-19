// The public contract of the session controller (D01, D52): the dependencies it is built with and the operations
// it offers. `sessionController.ts` re-exports both, so every other module keeps importing from './sessionController'.

import type { CreateSessionInput, HookEvent, Id, Session } from '../../../shared/types'
import type { ActiveSessions } from '../activeSessions'
import type { SessionStore } from '../../store'
import type { PtyManager } from '../../pty/PtyManager'
import type { AttentionService } from '../../attention'
import type { RuntimeRegistry } from '../runtimeRegistry'
import type { LaunchExtras } from '../startOptions'
import type { OpencodeModelResult } from './model'

export interface SessionControllerDeps {
  readonly store: SessionStore
  readonly pty: PtyManager
  readonly attention: AttentionService
  readonly runtime: RuntimeRegistry
  readonly sendPtyData: (id: Id, data: string, seq: number) => void
  /** Directory of main-errors.log (see errorLog.ts). */
  readonly userDataDir: string
  /** Optional: the per-window "session on screen" map (index.ts). A removed session must not stay on screen. */
  readonly activeSessions?: Pick<ActiveSessions, 'remove'>
  /**
   * Called once per turn when a Claude session's screen shows Claude's usage-limit message. Only armed by a
   * UserPromptSubmit hook event in the running process, so a resumed session that redraws an old message is ignored.
   * D79: OpenCode sessions report through the same hook (the last screen lines are matched conservatively).
   */
  readonly onUsageLimit?: (id: Id) => void
  /**
   * D143: a turn ended on a temporary failure (overloaded API, 5xx, timeout, dropped connection), with the screen line
   * as the reason. Claude: once per submitted turn (armed like onUsageLimit); OpenCode: once per distinct line.
   */
  readonly onAgentError?: (id: Id, reason: string) => void
  /** D79: runs `opencode <args>` in `cwd` (session list; fork export/import); tests inject a fake so no CLI is spawned. */
  readonly runOpencode?: (args: string[], cwd?: string) => Promise<string>
  /** D79: how long an OpenCode process may stay silent before its plugin is reported missing (tests shorten it). */
  readonly opencodeHealthGraceMs?: number
  /** D53/D54: what a session adds to its launch (Jarvis: Claude arguments or OpenCode config keys). */
  readonly launchExtras?: (session: Session) => LaunchExtras
}

export interface SessionController {
  createSession(input: CreateSessionInput): Session
  /**
   * D52: a new session on a copy of this session's conversation (same folder, group, args and worktree; name +
   * " (fork)"). Claude uses Claude's own `--fork-session`; an OpenCode conversation is COPIED through
   * `session export` / `session import` (D79), so it says "copy" and takes a moment. Throws for a shell session or one
   * with no saved conversation, and leaves no session behind on any failure.
   */
  forkSession(id: Id): Promise<Session>
  /**
   * D88: moves a session into a Code-mode worktree: same card (name, notes, tags, status), folder = the worktree, out of
   * its Ops group. A running one is stopped and started again in the worktree on a FRESH conversation (agents keep a
   * conversation per folder, so the old one cannot follow); a sleeping, stopped or closed one only changes folder for its
   * next start. Throws for Jarvis, an unknown session or worktree, or a session already in that worktree.
   */
  moveToWorktree(id: Id, worktreeId: Id): Session
  /** D88: the reverse (Jarvis's undo): a Code session goes back to a plain folder and group, on a fresh conversation. */
  moveToOps(id: Id, cwd: string, groupId: Id | null): Session
  /**
   * D79/D81: changes the OpenCode or Cursor model of one session. A running conversation is put to sleep and woken on
   * the new model (OpenCode resumes with `-s`, Cursor with `--resume <chatId>`, so nothing is lost); a sleeping, stopped
   * or closed one, or one with no conversation id yet, only stores it for its next start. `undefined` clears it (the
   * agent's own default). Throws for a Claude, shell or unknown session, or a model the agent's rule refuses
   * (`provider/model` for OpenCode, a plain name for Cursor).
   */
  setOpencodeModel(id: Id, model: string | undefined): OpencodeModelResult
  removeSession(id: Id): void
  /** Code mode: stops and removes every session of the worktree, then the worktree (the folder is not touched). */
  removeWorktree(id: Id): void
  /** Code mode: removes each worktree of the repo (with its sessions), then the repo itself. */
  removeRepo(id: Id): void
  /** Stops the process, marks the session closed (keeps conversation id). */
  closeSession(id: Id): void
  /** Clears closed and starts the session with `--resume`. Throws if the folder is missing (session stays open, exited). */
  reopenSession(id: Id): void
  restartSession(id: Id): Promise<void>
  /** No-op for an unknown or non-running session. Input is recorded for attention only for known sessions. */
  writeToPty(id: Id, data: string): void
  /** No-op for an unknown or non-running session. */
  resizePty(id: Id, cols: number, rows: number): void
  /** Puts a running session to sleep: stops its process, keeps the card and conversation. No-op otherwise. */
  sleepSession(id: Id): void
  /**
   * Starts a sleeping session again the way activation does (same `--resume` path). Does not change the active session.
   * Returns true when the wake was started; false for an unknown, closed or non-sleeping session, or when the process
   * could not start (the error is logged).
   */
  wakeSession(id: Id): boolean
  /**
   * D50: starts an open, stopped session in the background (same `--resume` path as activation) without changing the
   * active session. Returns true when a start was attempted; false for an unknown, closed or already running session,
   * or when the start failed (logged).
   */
  resumeInBackground(id: Id): boolean
  setActiveSession(id: Id | null): void
  getActiveSessionId(): Id | null
  initializeRestoredSessions(): void
  /** A Claude Code / Cursor hook event: updates the session's activity and, on a change, its auto status. Never throws. */
  handleHookEvent(event: HookEvent): void
  /** D81: the text of the last Cursor reply (its `afterAgentResponse` hook), or null when none arrived this run. */
  lastCursorAnswer(id: Id): string | null
  /**
   * True after D101/W6 auto-trust has committed to answering this process's folder-trust menu.
   * Jarvis uses this so send_prompt does not keep refusing while the menu text is still in rawOutput.
   */
  wasTrustAnswered(id: Id): boolean
  /**
   * D79: where one-line notices go (the app's banner). The wiring sets it; notices are advisory and never errors.
   */
  setNoticeHandler(handler: (message: string) => void): void
}