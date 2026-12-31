// Claude's folder-trust menu (W6, D101) and the "--add-dir" question of an Office session (D122): the answers are
// typed one key at a time, and only for a session this process may answer.

import type { Id } from '../../../shared/types'
import {
  appendTrustBuffer,
  isAddDirPrompt,
  isTrustPrompt,
  shouldAnswerAddDirPrompt,
  shouldAnswerTrustPrompt,
  TRUST_ANSWER_DELAY_MS,
  TRUST_ANSWER_KEYS,
  TRUST_KEY_GAP_MS
} from '../trustPrompt'
import type { SessionControllerContext } from './context'

/** The trust prompts of one session. */
export interface TrustPromptCapability {
  /** Watches the screen of a session for the folder-trust menu and the "--add-dir" question. */
  readonly maybeAutoAnswerTrustPrompt: (id: Id, data: string) => void
  /** Forgets the trust state of a session (a new process, a close, a removal). */
  readonly forgetTrustPrompt: (id: Id) => void
  /** Arms the watcher of a session (a fresh conversation, or every start of an Office session). */
  readonly armTrustFirstStart: (id: Id) => void
  /** True after the watcher committed to answering this process's folder-trust menu. */
  readonly wasTrustAnswered: (id: Id) => boolean
}

/** Builds the trust-prompt capability. */
export function createTrustPromptHandler(context: SessionControllerContext): TrustPromptCapability {
  const {
    store,
    pty,
    findSession,
    isClosed,
    reportError,
    trustFirstStart,
    trustAnswered,
    trustBuffer,
    addDirBuffer,
    addDirAnswers,
    addDirAnswering
  } = context

  // W6 trust auto-answer: armed only for a pty started with a FRESH conversation in a Code worktree. The buffer keeps
  // enough recent output for the menu to be recognised even when the TUI splits it across writes.

  /** Arms the watcher of a session: its trust menu may be answered in this process. */
  function armTrustFirstStart(id: Id): void {
    trustFirstStart.add(id)
  }

  /** True after this process committed to answering the session's folder-trust menu. */
  function wasTrustAnswered(id: Id): boolean {
    return trustAnswered.has(id)
  }

  function forgetTrustPrompt(id: Id): void {
    trustFirstStart.delete(id)
    trustAnswered.delete(id)
    trustBuffer.delete(id)
    addDirBuffer.delete(id)
    addDirAnswers.delete(id)
    addDirAnswering.delete(id)
  }

  function maybeAutoAnswerAddDirPrompt(id: Id, data: string): void {
    if (addDirAnswering.has(id)) return
    const buffer = appendTrustBuffer(addDirBuffer.get(id) ?? '', data)
    addDirBuffer.set(id, buffer)
    if (!isAddDirPrompt(buffer)) return
    const session = findSession(id)
    if (!session || isClosed(id)) return
    const answers = addDirAnswers.get(id) ?? 0
    if (!shouldAnswerAddDirPrompt({ agent: session.agent, office: session.officeRole !== undefined, firstStart: true, answers })) {
      return
    }
    addDirAnswers.set(id, answers + 1)
    addDirAnswering.add(id)
    // A new question for the next folder must be read from fresh output, never from this one's text.
    addDirBuffer.set(id, '')
    pressAddDirKey(id, 0)
  }

  /** Down then Enter, like the folder-trust answer; the next question can be watched once both keys are typed. */
  function pressAddDirKey(id: Id, index: number): void {
    const key = TRUST_ANSWER_KEYS[index]
    if (key === undefined) {
      addDirBuffer.set(id, '')
      addDirAnswering.delete(id)
      return
    }
    setTimeout(() => {
      if (!addDirAnswering.has(id) || !pty.isRunning(id)) {
        addDirAnswering.delete(id)
        return
      }
      try {
        pty.write(id, key)
      } catch (error) {
        reportError('add-dir prompt auto-answer', error)
        addDirAnswering.delete(id)
        return
      }
      pressAddDirKey(id, index + 1)
    }, index === 0 ? TRUST_ANSWER_DELAY_MS : TRUST_KEY_GAP_MS)
  }

  function maybeAutoAnswerTrustPrompt(id: Id, data: string): void {
    if (!trustFirstStart.has(id)) return
    maybeAutoAnswerAddDirPrompt(id, data)
    const buffer = appendTrustBuffer(trustBuffer.get(id) ?? '', data)
    trustBuffer.set(id, buffer)
    if (trustAnswered.has(id)) return
    const session = findSession(id)
    if (!session || isClosed(id) || !isTrustPrompt(buffer)) return
    const allowed = shouldAnswerTrustPrompt({
      enabled: store.getSettings().code.autoTrustWorktrees,
      agent: session.agent,
      worktreeId: session.worktreeId,
      jarvis: session.role === 'jarvis',
      office: session.officeRole !== undefined,
      firstStart: true,
      answered: false
    })
    if (!allowed) return
    trustAnswered.add(id)
    pressTrustKey(id, 0)
  }

  /** Types the answer one key at a time; stops when the process ended or restarted (its trust state was cleared). */
  function pressTrustKey(id: Id, index: number): void {
    const key = TRUST_ANSWER_KEYS[index]
    if (key === undefined) return
    setTimeout(() => {
      if (!trustAnswered.has(id) || !pty.isRunning(id)) return
      try {
        pty.write(id, key)
      } catch (error) {
        reportError('trust prompt auto-answer', error)
        return
      }
      pressTrustKey(id, index + 1)
    }, index === 0 ? TRUST_ANSWER_DELAY_MS : TRUST_KEY_GAP_MS)
  }

  return {
    maybeAutoAnswerTrustPrompt,
    forgetTrustPrompt,
    armTrustFirstStart,
    wasTrustAnswered
  }
}