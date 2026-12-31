// The assembler of the session controller (D01): it builds the shared kernel, asks every capability for its
// operations and wires the pty events. The public names live in sessionController.ts.

import type { AttentionReason, CreateSessionInput, Id, Session } from '../../../shared/types'
import { validateCwd } from '../startOptions'
import { createAutoStatusApplier } from '../../automation/applyAutoStatus'
import { OPENCODE_PLUGIN_HEALTH_GRACE_MS } from '../../opencode/health'
import { logMainError } from '../errorLog'
import { defaultOpencodeRun } from './opencodeRunner'
import { createSignalReader } from './signals'
import { createTrustPromptHandler } from './trustPrompt'
import { createOpencodeHealth } from './opencodeHealth'
import { createStartup } from './startup'
import { createHookHandler } from './hooks'
import { createLifecycle } from './lifecycle'
import { createFork } from './fork'
import { createModelCapability } from './model'
import { createCliActivity } from '../cliActivity'
import type { SessionControllerContext } from './context'
import type { SessionController, SessionControllerDeps } from './types'

/** Builds the session controller: the shared kernel, the capabilities and the pty wiring. */
export function createSessionController(deps: SessionControllerDeps): SessionController {
  const { store, pty, attention, runtime, sendPtyData, userDataDir } = deps

  let activeId: Id | null = null
  let noticeHandler: ((message: string) => void) | null = null

  function notice(message: string): void {
    try {
      noticeHandler?.(message)
    } catch (error) {
      logMainError(userDataDir, 'session notice', error)
    }
  }

  const runOpencode = deps.runOpencode ?? defaultOpencodeRun
  const healthGraceMs =
    deps.opencodeHealthGraceMs !== undefined && Number.isFinite(deps.opencodeHealthGraceMs) && deps.opencodeHealthGraceMs >= 0
      ? deps.opencodeHealthGraceMs
      : OPENCODE_PLUGIN_HEALTH_GRACE_MS

  const applyAutoStatus = createAutoStatusApplier({
    store,
    onError: (where, error) => logMainError(userDataDir, where, error)
  })

  const context: SessionControllerContext = {
    deps,
    store,
    pty,
    attention,
    runtime,
    userDataDir,
    sendPtyData,
    findSession: (id: Id): Session | undefined => store.get().sessions.find((s) => s.id === id),
    isClosed: (id: Id): boolean => store.get().sessions.find((s) => s.id === id)?.closedAt !== undefined,
    activeSession: {
      get: (): Id | null => activeId,
      set: (id: Id | null): void => {
        activeId = id
      }
    },
    startState: new Map(),
    restoredWithoutClaudeSessionId: new Set(),
    wakeAfterExit: new Set(),
    limitArmed: new Set(),
    errorArmed: new Set(),
    trustFirstStart: new Set(),
    trustAnswered: new Set(),
    trustBuffer: new Map(),
    addDirBuffer: new Map(),
    addDirAnswers: new Map(),
    addDirAnswering: new Set(),
    opencodeHealth: new Map(),
    opencodeLimitTail: new Map(),
    opencodeLimitSeen: new Map(),
    opencodeErrorSeen: new Map(),
    cursorAnswers: new Map(),
    notice,
    applyAutoStatus,
    reportError: (where: string, error: unknown): void => {
      logMainError(userDataDir, where, error)
    },
    runOpencode,
    healthGraceMs
  }

  const { findSession, isClosed, startState, wakeAfterExit } = context

  const signals = createSignalReader(context)
  const trust = createTrustPromptHandler(context)
  const health = createOpencodeHealth(context, signals)
  const startup = createStartup(context, trust, health, signals)
  const hooks = createHookHandler(context, health, signals)
  const lifecycle = createLifecycle(context, startup, trust, health, hooks, signals)
  const fork = createFork(context, startup)
  const model = createModelCapability(context, lifecycle)

  // D151 (D92 phase 2): turns of the extra agent CLIs, read from their terminal and reported as hook events.
  const cliActivity = createCliActivity({
    isCliSession: (id) => { const s = store.get().sessions.find((x) => x.id === id); return s !== undefined && s.agent === 'shell' && s.cliAgent !== undefined },
    emit: (event) => attention.injectHook(event),
    now: () => Date.now(),
    setTimer: (callback, ms) => setTimeout(callback, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>)
  })

  pty.onData((id: Id, data: string, seq: number) => {
    attention.noteOutput(id)
    cliActivity.noteOutput(id)
    try {
      signals.readScreenSignals(id, data)
    } catch (error) {
      logMainError(userDataDir, 'screen signals', error)
    }
    try {
      trust.maybeAutoAnswerTrustPrompt(id, data)
    } catch (error) {
      logMainError(userDataDir, 'trust prompt auto-answer', error)
    }
    sendPtyData(id, data, seq)
  })

  pty.onExit((id: Id, code: number | null) => {
    // The next process has no turn of its own until a prompt is submitted.
    signals.disarmTurn(id)
    trust.forgetTrustPrompt(id)
    health.clearOpencodeHealth(id)
    // A session removed from the store must not get a runtime entry or event back.
    if (!findSession(id)) {
      startState.delete(id)
      return
    }
    // A closed session stays "exited" with a null code (set by closeSession); its exit is not reported.
    if (isClosed(id)) return
    // A session put to sleep was killed on purpose: its exit is not a crash or a failed resume and must not
    // overwrite the sleeping state. The sleep path already cleared the start state, so nothing is resumed here.
    if (runtime.get(id)?.sleeping) {
      startState.delete(id)
      // The user opened it while the old process was still shutting down: wake it now that it is gone.
      if (wakeAfterExit.delete(id)) startup.tryAutoStartSession(id)
      return
    }

    runtime.markExited(id, code)

    const state = startState.get(id)
    if (!state) return

    const startTime = state.startTime
    const runMs = startTime ? Date.now() - startTime : 0
    let fallbackHandled = false
    try {
      fallbackHandled = startup.handleExitWithFallback(id, runMs, code)
    } catch (error) {
      // The automatic restart failed: the session stays exited and the error is recorded, not thrown into pty.
      startState.delete(id)
      runtime.markExited(id, null)
      logMainError(userDataDir, `automatic restart of session ${id}`, error)
      return
    }
    if (!fallbackHandled) {
      startState.delete(id)
    }
  })

  attention.onChange((id: Id, reason: string | null) => {
    runtime.setAttention(id, reason as AttentionReason | null)
  })

  return {
    createSession(input: CreateSessionInput): Session {
      // A session in a worktree always runs in the worktree folder; input.cwd is ignored then.
      const worktree = input.worktreeId !== undefined ? store.getWorktree(input.worktreeId) : undefined
      if (input.worktreeId !== undefined && worktree === undefined) {
        throw new Error('Worktree not found')
      }
      const request: CreateSessionInput = worktree ? { ...input, cwd: worktree.path } : input
      // Validate before storing so a rejected request leaves no session behind.
      validateCwd(request.cwd)
      const session = store.createSession(request)
      try {
        startup.startSession(session, 'new')
      } catch (error) {
        store.removeSession(session.id)
        startState.delete(session.id)
        runtime.forget(session.id)
        throw error
      }
      return session
    },

    moveToWorktree: lifecycle.moveToWorktree,
    moveToOps: lifecycle.moveToOps,
    forkSession: fork.forkSession,
    setOpencodeModel: model.setOpencodeModel,
    removeSession: lifecycle.removeSession,
    removeWorktree: lifecycle.removeWorktree,
    removeRepo: lifecycle.removeRepo,
    closeSession: lifecycle.closeSession,
    reopenSession: lifecycle.reopenSession,
    restartSession: lifecycle.restartSession,

    writeToPty(id: Id, data: string): void {
      if (!findSession(id)) return
      attention.noteInput(id)
      if (!pty.isRunning(id)) return
      cliActivity.noteInput(id, data)
      pty.write(id, data)
    },

    resizePty(id: Id, cols: number, rows: number): void {
      if (!findSession(id) || !pty.isRunning(id)) return
      pty.resize(id, cols, rows)
    },

    sleepSession: lifecycle.sleepSession,
    wakeSession: lifecycle.wakeSession,
    resumeInBackground: startup.resumeInBackground,

    setActiveSession(id: Id | null): void {
      // A closed session is never activated or auto-started; it must be reopened explicitly.
      if (id !== null && isClosed(id)) return
      activeId = id
      if (id !== null) {
        startup.tryAutoStartSession(id)
      }
    },

    getActiveSessionId(): Id | null {
      return activeId
    },

    handleHookEvent: hooks.handleHookEvent,
    lastCursorAnswer: hooks.lastCursorAnswer,
    wasTrustAnswered: trust.wasTrustAnswered,

    setNoticeHandler(handler: (message: string) => void): void {
      noticeHandler = handler
    },

    initializeRestoredSessions: startup.initializeRestoredSessions
  }
}