// The shared kernel of the session controller (D53, D79): the collaborators every capability needs, the state they
// share and the helpers they call. The collections live here, so no capability can silently drop another's bookkeeping.

import type { Id, Session, SessionActivity } from '../../../shared/types'
import type { SessionStore } from '../../store'
import type { PtyManager } from '../../pty/PtyManager'
import type { AttentionService } from '../../attention'
import type { RuntimeRegistry } from '../runtimeRegistry'
import { stripAnsi } from '../outputSignals'
import { REPLAY_TAIL_CHARS } from '../claudeLaunch'
import type { SessionControllerDeps } from './types'

export interface SessionStartState {
  readonly everStartedThisRun: boolean
  readonly fallbackAttempts: number
  readonly startTime?: number
}

/** D79: one entry per running OpenCode process (reset on every start). */
export interface OpencodeHealthTrack {
  readonly startedAtMs: number
  sawPluginEvent: boolean
  timer: ReturnType<typeof setTimeout> | null
  recovering: boolean
  ambiguousNotified: boolean
}

/** The session on screen (the active one). The lifecycle clears it when that session is closed or removed. */
export interface ActiveSessionRef {
  readonly get: () => Id | null
  readonly set: (id: Id | null) => void
}

/**
 * Everything a capability needs: the collaborators, the shared collections (each module names the one that owns it)
 * and the helpers that must behave the same everywhere.
 */
export interface SessionControllerContext {
  readonly deps: SessionControllerDeps
  readonly store: SessionStore
  readonly pty: PtyManager
  readonly attention: AttentionService
  readonly runtime: RuntimeRegistry
  readonly userDataDir: string
  readonly sendPtyData: (id: Id, data: string, seq: number) => void
  /** The session of an id, or undefined when it is gone (a removed session gets no event back). */
  readonly findSession: (id: Id) => Session | undefined
  /** True when the session was closed for good (its process is stopped, the card stays). */
  readonly isClosed: (id: Id) => boolean
  /** The session on screen (the active one). */
  readonly activeSession: ActiveSessionRef
  /** One entry per started session: the start bookkeeping (owned by startup.ts, cleared by the lifecycle). */
  readonly startState: Map<Id, SessionStartState>
  /** Sessions restored without a Claude conversation id: they start with --session-id, never --resume. */
  readonly restoredWithoutClaudeSessionId: Set<Id>
  /** Sleeping sessions whose old process was still exiting when the user opened them. */
  readonly wakeAfterExit: Set<Id>
  /** A submitted turn that has not reported the usage limit yet (edge trigger; owned by signals.ts). */
  readonly limitArmed: Set<Id>
  /** A submitted turn that has not shown a temporary API failure yet (edge trigger; owned by signals.ts). */
  readonly errorArmed: Set<Id>
  /** The trust menu of this process may still be answered (W6, D101; owned by trustPrompt.ts). */
  readonly trustFirstStart: Set<Id>
  /** The trust menu of this process was answered (D101; owned by trustPrompt.ts). */
  readonly trustAnswered: Set<Id>
  /** The recent output of a session, so the trust menu is recognised even when the TUI splits it. */
  readonly trustBuffer: Map<Id, string>
  /** D122: the recent output of a session, for the "--add-dir" question of an Office session. */
  readonly addDirBuffer: Map<Id, string>
  /** How many "--add-dir" questions were answered for a session (one per folder). */
  readonly addDirAnswers: Map<Id, number>
  /** A session whose "--add-dir" answer is being typed right now. */
  readonly addDirAnswering: Set<Id>
  /** D79: the plugin-health window of every running OpenCode process (owned by opencodeHealth.ts). */
  readonly opencodeHealth: Map<Id, OpencodeHealthTrack>
  /** D79: the last screen lines of an OpenCode session (owned by signals.ts). */
  readonly opencodeLimitTail: Map<Id, string>
  /** D79: the limit lines already reported for an OpenCode session (owned by signals.ts). */
  readonly opencodeLimitSeen: Map<Id, Set<string>>
  /** D143: the OpenCode failure lines already reported in this turn (owned by signals.ts). */
  readonly opencodeErrorSeen: Map<Id, Set<string>>
  /** D81: the last Cursor reply of a session (owned by hooks.ts). */
  readonly cursorAnswers: Map<Id, string>
  /** One-line notices for the app's banner (advisory, never errors). */
  readonly notice: (message: string) => void
  /** Applies the auto status that follows an activity change. */
  readonly applyAutoStatus: (id: Id, activity: SessionActivity) => void
  /** Records a failure in main-errors.log (it never throws). */
  readonly reportError: (where: string, error: unknown) => void
  /** Runs `opencode <args>` (the session list; the fork's export/import). */
  readonly runOpencode: (args: string[], cwd?: string) => Promise<string>
  /** How long an OpenCode process may stay silent before its plugin is reported missing. */
  readonly healthGraceMs: number
}

export function getOutputTail(pty: PtyManager, sessionId: Id): string {
  // Terminal escape codes can split the words of an error message, so match against the plain text.
  const text = stripAnsi(pty.replay(sessionId).data)
  return text.length <= REPLAY_TAIL_CHARS ? text : text.slice(-REPLAY_TAIL_CHARS)
}