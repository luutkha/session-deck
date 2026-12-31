// The start of a session (D03, D50, D88): starting it, resuming it, the fallback when a resume fails and the
// Claude conversation id (D01) every Claude session is tracked by.

import type { Id, Session } from '../../../shared/types'
import { resolveShellProgram, type ShellProgram } from '../shellProgram'
import { randomUUID } from 'node:crypto'
import { shouldFallbackToNew, shouldRotateSessionId } from '../claudeLaunch'
import { transcriptExists } from '../transcript'
import { buildStartOptions, validateCwd } from '../startOptions'
import type { StartOptions } from '../../pty/PtyManager'
import { getOutputTail, type SessionControllerContext, type SessionStartState } from './context'
import type { TrustPromptCapability } from './trustPrompt'
import type { OpencodeHealthCapability } from './opencodeHealth'
import type { SignalCapability } from './signals'

const MAX_FALLBACK_ATTEMPTS = 1

/** The start operations of one session. */
export interface StartupCapability {
  /** Starts a session: 'new' for a fresh conversation, 'resume' for a known one. */
  readonly startSession: (session: Session, mode: 'new' | 'resume', forkFrom?: string) => void
  /** Starts a session on activation (the same path as the resume in the background). */
  readonly tryAutoStartSession: (sessionId: Id) => void
  /** Gives a Claude session its conversation id (never for OpenCode, Cursor or shell sessions). */
  readonly ensureClaudeSessionId: (session: Session) => Session
  /** The launch options of a session, with the extra arguments of D53 (Jarvis). */
  readonly startOptions: (session: Session, everStarted: boolean, forkFrom?: string) => StartOptions
  /** Gives every restored Claude session a conversation id, once per run. */
  readonly initializeRestoredSessions: () => void
  /** A resumed Claude process exited early: retry once under a fresh id or as a new conversation. */
  readonly handleExitWithFallback: (sessionId: Id, runMs: number, exitCode: number | null) => boolean
  /** D50: starts an open, stopped session in the background without changing the active session. */
  readonly resumeInBackground: (id: Id) => boolean
}

/** Builds the start capability. */
export function createStartup(
  context: SessionControllerContext,
  trust: TrustPromptCapability,
  health: OpencodeHealthCapability,
  signals: SignalCapability
): StartupCapability {
  const {
    deps,
    store,
    pty,
    attention,
    runtime,
    reportError,
    findSession,
    isClosed,
    startState,
    restoredWithoutClaudeSessionId,
    wakeAfterExit,
    opencodeHealth
  } = context

  let initialized = false

  /** Launch options of a session, with the extra arguments of D53 (Jarvis). */
  function startOptions(session: Session, everStarted: boolean, forkFrom?: string): StartOptions {
    return buildStartOptions(session, everStarted, attention, shellProgram(), forkFrom, deps.launchExtras?.(session) ?? {})
  }

  /** A resumed Claude process exited early: retry once under a fresh id or as a new conversation. True when retried. */
  function handleExitWithFallback(sessionId: Id, runMs: number, exitCode: number | null): boolean {
    const state = startState.get(sessionId)
    if (!state) return false

    const session = findSession(sessionId)
    // The "no conversation" fallback and resume args are Claude-only; OpenCode, Cursor and shell sessions stay exited.
    if (!session || session.agent === 'opencode' || session.agent === 'cursor' || session.agent === 'shell' || !session.claudeSessionId) return false

    const outputTail = getOutputTail(pty, sessionId)
    if (
      state.fallbackAttempts < MAX_FALLBACK_ATTEMPTS &&
      shouldRotateSessionId({ mode: 'resume', runMs, exitCode, outputTail, hasTranscript: transcriptExists(session.claudeSessionId) })
    ) {
      // Never prompted, so nothing is lost: continue under a fresh conversation id.
      startState.set(sessionId, { ...state, fallbackAttempts: state.fallbackAttempts + 1 })
      store.setClaudeSessionId(sessionId, randomUUID())
      const rotated = findSession(sessionId) ?? session
      pty.restart(startOptions(rotated, false))
      runtime.markRunning(sessionId)
      return true
    }
    const fallback = shouldFallbackToNew({ mode: 'resume', runMs, exitCode, outputTail })

    if (fallback && state.fallbackAttempts < MAX_FALLBACK_ATTEMPTS) {
      startState.set(sessionId, { ...state, fallbackAttempts: state.fallbackAttempts + 1 })
      pty.restart(startOptions(session, false))
      runtime.markRunning(session.id)
      return true
    }

    return false
  }

  /** The program a Shell session runs (Settings > Code), resolved for this system (D151). */
  function shellProgram(): ShellProgram {
    return resolveShellProgram(store.getSettings().code.shell, process.platform, process.env.SHELL)
  }

  function ensureClaudeSessionId(session: Session): Session {
    // The Claude `--session-id` bookkeeping never applies to OpenCode, Cursor or shell sessions.
    if (session.agent === 'opencode' || session.agent === 'cursor' || session.agent === 'shell' || session.claudeSessionId) {
      return session
    }
    const newId = randomUUID()
    store.setClaudeSessionId(session.id, newId)
    return { ...session, claudeSessionId: newId }
  }

  function startSession(session: Session, mode: 'new' | 'resume', forkFrom?: string): void {
    const sessionWithId = ensureClaudeSessionId(session)
    signals.disarmTurn(sessionWithId.id)
    trust.forgetTrustPrompt(sessionWithId.id)
    try {
      validateCwd(sessionWithId.cwd)
      // D81: install/refresh the Cursor hook bridge before the process starts. A failure (a broken hooks.json, a
      // read-only config folder) is logged and the session still starts: the hooks are a convenience, not a launch need.
      if (sessionWithId.agent === 'cursor') {
        try {
          attention.prepareCursor()
        } catch (error) {
          reportError('cursor hooks', error)
        }
      }
      const state: SessionStartState = {
        everStartedThisRun: true,
        fallbackAttempts: 0,
        startTime: Date.now()
      }
      startState.set(sessionWithId.id, state)
      const opts: StartOptions = startOptions(sessionWithId, mode === 'resume', forkFrom)
      pty.start(opts)
      runtime.markRunning(sessionWithId.id)
      // D101: an Office session is watched on EVERY start, resumes included. Its folder may never have been trusted
      // (a session resumed on launch, or revived by "Start team", asks again), and nobody sits at its terminal. The
      // watcher still only presses keys on a DETECTED trust menu, once per process.
      if (mode === 'new' || sessionWithId.officeRole !== undefined) trust.armTrustFirstStart(sessionWithId.id)
      if (sessionWithId.agent === 'opencode') {
        health.beginOpencodeHealth(sessionWithId.id, state.startTime ?? Date.now())
        // D79: a resumed conversation whose id was lost can be found again in `opencode session list`.
        if (mode === 'resume' && sessionWithId.opencodeSessionId === undefined) {
          const track = opencodeHealth.get(sessionWithId.id)
          if (track !== undefined) void health.recoverOpencodeSessionId(sessionWithId.id, track)
        }
      }
    } catch (error) {
      startState.delete(sessionWithId.id)
      trust.forgetTrustPrompt(sessionWithId.id)
      health.clearOpencodeHealth(sessionWithId.id)
      runtime.markExited(sessionWithId.id, null)
      throw error
    }
  }

  function initializeRestoredSessions(): void {
    if (initialized) return
    initialized = true

    const sessions = store.get().sessions
    for (const session of sessions) {
      if (session.agent === 'opencode' || session.agent === 'cursor' || session.agent === 'shell') {
        continue
      }
      if (!session.claudeSessionId) {
        restoredWithoutClaudeSessionId.add(session.id)
        ensureClaudeSessionId(session)
      }
    }
  }

  function tryAutoStartSession(sessionId: Id): void {
    const session = findSession(sessionId)
    if (!session) return

    const state = startState.get(sessionId)
    if (state?.everStartedThisRun) return

    if (pty.isRunning(sessionId)) {
      if (runtime.get(sessionId)?.sleeping) wakeAfterExit.add(sessionId)
      return
    }

    try {
      validateCwd(session.cwd)
    } catch {
      runtime.markExited(sessionId, null)
      return
    }

    const wasRestoredWithoutId = restoredWithoutClaudeSessionId.has(sessionId)
    const sessionWithId = ensureClaudeSessionId(session)
    startSession(sessionWithId, wasRestoredWithoutId ? 'new' : 'resume')
  }

  function resumeInBackground(id: Id): boolean {
    const session = findSession(id)
    if (!session || isClosed(id) || pty.isRunning(id)) return false
    try {
      tryAutoStartSession(id)
    } catch (error) {
      reportError(`resume session ${id} on launch`, error)
      return false
    }
    return true
  }

  return {
    startSession,
    tryAutoStartSession,
    ensureClaudeSessionId,
    startOptions,
    initializeRestoredSessions,
    handleExitWithFallback,
    resumeInBackground
  }
}