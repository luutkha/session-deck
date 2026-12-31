// The folder-trust and "Adding a new directory" auto-answers of a session's terminal (W6, D101, D122), moved out of
// sessionController (D151 Wave 5). Armed per process start; reads the output, types Down then Enter once per question.
import type { AppSettings, Id, Session } from '../../shared/types'
import {
  appendTrustBuffer,
  isAddDirPrompt,
  isTrustPrompt,
  shouldAnswerAddDirPrompt,
  shouldAnswerTrustPrompt,
  TRUST_ANSWER_DELAY_MS,
  TRUST_ANSWER_KEYS,
  TRUST_KEY_GAP_MS
} from './trustPrompt'

export interface TrustAnswererDeps {
  readonly pty: { isRunning(id: Id): boolean; write(id: Id, data: string): void }
  readonly findSession: (id: Id) => Session | undefined
  readonly isClosed: (id: Id) => boolean
  readonly getSettings: () => AppSettings
  readonly onError: (where: string, error: unknown) => void
}

export interface TrustAnswerer {
  /** This process started a fresh conversation (or an Office session): its menus may be answered. */
  arm(id: Id): void
  /** The process ended or restarted: forget everything about it. */
  forget(id: Id): void
  onOutput(id: Id, data: string): void
  /** The trust menu of this process was answered. */
  answered(id: Id): boolean
}

export function createTrustAnswerer(deps: TrustAnswererDeps): TrustAnswerer {
  const { pty, findSession, isClosed } = deps
  const logError = deps.onError
  // W6 trust auto-answer: armed only for a pty started with a FRESH conversation in a Code worktree. The buffer keeps
  // enough recent output for the menu to be recognised even when the TUI splits it across writes.
  const trustFirstStart = new Set<Id>()
  const trustAnswered = new Set<Id>()
  const trustBuffer = new Map<Id, string>()

  // D122: the "Adding a new directory" question of an Office session's --add-dir folders, answered once per question.
  const addDirBuffer = new Map<Id, string>()
  const addDirAnswers = new Map<Id, number>()
  const addDirAnswering = new Set<Id>()

  function forget(id: Id): void {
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
        logError('add-dir prompt auto-answer', error)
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
      enabled: deps.getSettings().code.autoTrustWorktrees,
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
        logError('trust prompt auto-answer', error)
        return
      }
      pressTrustKey(id, index + 1)
    }, index === 0 ? TRUST_ANSWER_DELAY_MS : TRUST_KEY_GAP_MS)
  }

  return {
    arm: (id) => { trustFirstStart.add(id) },
    forget,
    onOutput: maybeAutoAnswerTrustPrompt,
    answered: (id) => trustAnswered.has(id)
  }
}
