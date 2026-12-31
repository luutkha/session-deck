// The life of a running session (D04, D14, D50, D88): closing and reopening it, putting it to sleep and waking it
// again, restarting it and moving it to a worktree. The start itself lives in startup.ts.

import type { Id, Session } from '../../../shared/types'
import { validateCwd } from '../startOptions'
import { STOPPING_ERROR_PREFIX } from '../retryWhileStopping'
import type { SessionControllerContext, SessionStartState } from './context'
import type { StartupCapability } from './startup'
import type { TrustPromptCapability } from './trustPrompt'
import type { OpencodeHealthCapability } from './opencodeHealth'
import type { HookCapability } from './hooks'
import type { SignalCapability } from './signals'

/** The life-cycle operations of one session. */
export interface LifecycleCapability {
  /** D88: moves a session into a Code-mode worktree (same card, new folder, fresh conversation). */
  readonly moveToWorktree: (id: Id, worktreeId: Id) => Session
  /** D88: the reverse (Jarvis's undo): a Code session goes back to a plain folder and group. */
  readonly moveToOps: (id: Id, cwd: string, groupId: Id | null) => Session
  /** Stops the process and forgets the session for good. */
  readonly removeSession: (id: Id) => void
  /** Code mode: stops and removes every session of the worktree, then the worktree. */
  readonly removeWorktree: (id: Id) => void
  /** Code mode: removes each worktree of the repo (with its sessions), then the repo itself. */
  readonly removeRepo: (id: Id) => void
  /** Stops the process, marks the session closed (keeps the conversation id). */
  readonly closeSession: (id: Id) => void
  /** Clears closed and starts the session with --resume. */
  readonly reopenSession: (id: Id) => void
  /** Starts the session again on the same conversation. */
  readonly restartSession: (id: Id) => Promise<void>
  /** Puts a running session to sleep: stops its process, keeps the card and conversation. */
  readonly sleepSession: (id: Id) => void
  /** Starts a sleeping session again the way activation does. */
  readonly wakeSession: (id: Id) => boolean
  /** Puts a running session to sleep (the same path, for the model change). */
  readonly sleepNow: (id: Id) => void
  /** Starts a sleeping session again (the same path, for the model change). */
  readonly wakeNow: (id: Id) => boolean
}

/** Builds the life-cycle capability. */
export function createLifecycle(
  context: SessionControllerContext,
  startup: StartupCapability,
  trust: TrustPromptCapability,
  health: OpencodeHealthCapability,
  hooks: HookCapability,
  signals: SignalCapability
): LifecycleCapability {
  const {
    deps,
    store,
    pty,
    attention,
    runtime,
    reportError,
    findSession,
    isClosed,
    activeSession,
    startState,
    restoredWithoutClaudeSessionId,
    opencodeHealth
  } = context

  /** Stops and forgets one session (process, attention, runtime, store). Shared by removeSession and worktree removal. */
  function removeSessionNow(id: Id): void {
    if (pty.isRunning(id)) {
      pty.kill(id)
    }
    // The session is gone for good: free its replay buffer (an exited-but-still-listed session keeps its own).
    pty.forget(id)
    trust.forgetTrustPrompt(id)
    attention.forget(id)
    runtime.forget(id)
    store.removeSession(id)
    startState.delete(id)
    health.clearOpencodeHealth(id)
    hooks.forgetCursorAnswer(id)
    if (activeSession.get() === id) {
      activeSession.set(null)
    }
    // The removed session must not stay a window's "on screen" id (a ghost feeding isSessionOnScreen/sleep checks).
    deps.activeSessions?.remove(id)
  }

  /** Removes every session of a worktree, then the worktree. Unknown id = nothing to remove. */
  function removeWorktreeNow(id: Id): void {
    for (const session of store.get().sessions) {
      if (session.worktreeId === id) removeSessionNow(session.id)
    }
    store.removeWorktree(id)
  }

  /** Puts a running session to sleep: stops its process, keeps the card and conversation. No-op otherwise. */
  function sleepNow(id: Id): void {
    const session = findSession(id)
    if (!session) return
    if (isClosed(id)) return
    const state = runtime.get(id)
    if (!state || state.run !== 'running' || state.sleeping) return

    // The kill is intentional: drop the start state so the next activation auto-resumes with --resume, and mark
    // the runtime asleep BEFORE killing so the pty exit handler ignores the exit instead of treating it as a crash.
    startState.delete(id)
    health.clearOpencodeHealth(id)
    // Sleep keeps the bell (reason and time) so the user sees what finished or needs them on return.
    attention.suspend(id)
    runtime.markSleeping(id)
    if (pty.isRunning(id)) {
      pty.kill(id)
    }
  }

  /** Starts a sleeping session again the way activation does. False when it is not sleeping or could not start. */
  function wakeNow(id: Id): boolean {
    const session = findSession(id)
    if (!session || isClosed(id)) return false
    if (runtime.get(id)?.sleeping !== true) return false
    try {
      // Same path as activation, but the active session is left alone.
      startup.tryAutoStartSession(id)
    } catch (error) {
      reportError(`wake session ${id}`, error)
      return false
    }
    return true
  }

  /** D88: after a session's folder changed: a new Claude conversation starts with --session-id (never --resume of a dropped id); a running one is restarted. */
  function restartRetargeted(session: Session, wasRunning: boolean): Session {
    if ((session.agent ?? 'claude') === 'claude') restoredWithoutClaudeSessionId.add(session.id)
    if (wasRunning) {
      sleepNow(session.id)
      if (!wakeNow(session.id)) reportError(`restart session ${session.id} after a move`, new Error('restart failed'))
    }
    return findSession(session.id) ?? session
  }

  return {
    moveToWorktree(id: Id, worktreeId: Id): Session {
      const session = findSession(id)
      if (!session) throw new Error(`Unknown session: ${id}`)
      const worktree = store.getWorktree(worktreeId)
      if (!worktree) throw new Error('Worktree not found')
      validateCwd(worktree.path)
      const state = runtime.get(id)
      const wasRunning = !isClosed(id) && pty.isRunning(id) && state?.run === 'running' && state.sleeping !== true
      // Throws (and changes nothing) for Jarvis or a session already in this worktree.
      store.moveSessionToWorktree(id, worktreeId)
      return restartRetargeted(session, wasRunning)
    },
    moveToOps(id: Id, cwd: string, groupId: Id | null): Session {
      const session = findSession(id)
      if (!session) throw new Error(`Unknown session: ${id}`)
      validateCwd(cwd)
      const state = runtime.get(id)
      const wasRunning = !isClosed(id) && pty.isRunning(id) && state?.run === 'running' && state.sleeping !== true
      store.moveSessionToOps(id, cwd, groupId)
      return restartRetargeted(session, wasRunning)
    },
    removeSession(id: Id): void {
      removeSessionNow(id)
    },
    removeWorktree(id: Id): void {
      removeWorktreeNow(id)
    },
    removeRepo(id: Id): void {
      for (const worktree of store.get().worktrees ?? []) {
        if (worktree.repoId === id) removeWorktreeNow(worktree.id)
      }
      store.removeRepo(id)
    },
    closeSession(id: Id): void {
      store.closeSession(id)
      startState.delete(id)
      trust.forgetTrustPrompt(id)
      health.clearOpencodeHealth(id)
      hooks.forgetCursorAnswer(id)
      if (pty.isRunning(id)) {
        pty.kill(id)
      }
      attention.forget(id)
      runtime.markExited(id, null)
      if (activeSession.get() === id) {
        activeSession.set(null)
      }
    },
    reopenSession(id: Id): void {
      const current = findSession(id)
      if (!current) {
        throw new Error(`Unknown session: ${id}`)
      }
      if (pty.isRunning(id)) {
        if (current.closedAt === undefined) return
        // The old process has been killed but has not exited yet; retry once it has.
        throw new Error(`${STOPPING_ERROR_PREFIX}: ${id}`)
      }

      store.reopenSession(id)
      const reopened = findSession(id)
      if (!reopened) {
        throw new Error(`Unknown session: ${id}`)
      }

      const mode = restoredWithoutClaudeSessionId.has(id) ? 'new' : 'resume'
      startup.startSession(reopened, mode)
    },
    async restartSession(id: Id): Promise<void> {
      const session = findSession(id)
      if (!session) {
        throw new Error(`Session not found: ${id}`)
      }
      if (session.closedAt !== undefined) {
        throw new Error(`Session is closed: ${id}`)
      }
      validateCwd(session.cwd)

      const sessionWithId = startup.ensureClaudeSessionId(session)
      signals.disarmTurn(id)
      trust.forgetTrustPrompt(id)
      const previousState = startState.get(id)
      const state: SessionStartState = {
        everStartedThisRun: true,
        fallbackAttempts: 0,
        startTime: Date.now()
      }
      startState.set(id, state)

      try {
        pty.restart(startup.startOptions(sessionWithId, true))
      } catch (error) {
        // Put back the previous start state so a stale "everStarted" does not block a later start.
        if (previousState) {
          startState.set(id, previousState)
        } else {
          startState.delete(id)
        }
        throw error
      }
      runtime.markRunning(id)
      if (sessionWithId.agent === 'opencode') {
        health.beginOpencodeHealth(id, state.startTime ?? Date.now())
        if (sessionWithId.opencodeSessionId === undefined) {
          const track = opencodeHealth.get(id)
          if (track !== undefined) void health.recoverOpencodeSessionId(id, track)
        }
      }
    },
    sleepSession(id: Id): void {
      sleepNow(id)
    },
    wakeSession(id: Id): boolean {
      return wakeNow(id)
    },
    sleepNow,
    wakeNow
  }
}