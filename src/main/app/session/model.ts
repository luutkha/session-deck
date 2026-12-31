// The model rule of a session (D79, D81): which model id an agent accepts, and what a model change does to a running
// conversation (it is put to sleep and woken on the new model, so nothing is lost).

import type { Id } from '../../../shared/types'
import { SESSION_MODEL_MAX, SESSION_MODEL_RE } from '../../../shared/types'
import { isCursorModel } from '../../store/cursorValues'
import type { SessionControllerContext } from './context'
import type { LifecycleCapability } from './lifecycle'

/** D79: what a model change needed: a restart of the live conversation, or only its next start. */
export type OpencodeModelResult = 'restarted' | 'next-start' | 'restart-failed'

/**
 * D79: null when `model` is a usable model id for one OpenCode session, otherwise a one-line reason. The rule is
 * narrower than the config-file rule (`isOpencodeModel`): a model given in a chat command is spelled plainly and can
 * never look like a CLI flag.
 */
export function sessionModelProblem(model: string): string | null {
  if (model.length === 0) return 'The model is empty: give provider/model, like opencode/deepseek-v4.1-flash-free.'
  if (model.startsWith('-')) return `"${model}" looks like a command flag, not a model. Give provider/model, like opencode/deepseek-v4.1-flash-free.`
  if (model.length > SESSION_MODEL_MAX) return `The model id is too long (max ${SESSION_MODEL_MAX} characters).`
  if (!SESSION_MODEL_RE.test(model)) {
    return `"${model}" is not a model id: only letters, digits, ".", "-", "_", "/" and ":" are allowed.`
  }
  return null
}

/** The model operations of one session. */
export interface ModelCapability {
  /** D79/D81: changes the OpenCode or Cursor model of one session; a running conversation is slept and woken. */
  readonly setOpencodeModel: (id: Id, model: string | undefined) => OpencodeModelResult
}

/** Builds the model capability: it needs the lifecycle to sleep and wake a running conversation. */
export function createModelCapability(
  context: SessionControllerContext,
  lifecycle: LifecycleCapability
): ModelCapability {
  const { store, runtime, pty, findSession, isClosed } = context
  const { sleepNow, wakeNow } = lifecycle

  return {
    setOpencodeModel(id: Id, model: string | undefined): OpencodeModelResult {
      const session = findSession(id)
      if (!session) throw new Error(`Unknown session: ${id}`)
      if (session.agent === 'shell') throw new Error(`"${session.name}" is a shell session: it has no model.`)
      const agent = session.agent ?? 'claude'
      if (agent === 'claude') {
        throw new Error(`"${session.name}" is a Claude session: its model is a launch setting (Settings > Agents), not a per-session one.`)
      }
      const trimmed = model === undefined ? undefined : model.trim()
      const next = trimmed === undefined || trimmed.length === 0 ? undefined : trimmed
      if (next !== undefined) {
        // D81: Cursor takes a plain model name on the command line, not OpenCode's provider/model.
        if (agent === 'cursor') {
          if (!isCursorModel(next)) {
            throw new Error(`"${next}" is not a Cursor model name: use letters, digits and . _ : / @ - only, like gpt-5 or sonnet-4-thinking.`)
          }
        } else {
          const problem = sessionModelProblem(next)
          if (problem !== null) throw new Error(problem)
        }
      }
      // The same model again: nothing to store and no reason to drop a running conversation.
      if (session.model === next) return 'next-start'
      store.setSessionModel(id, next)

      const state = runtime.get(id)
      const running = pty.isRunning(id) && state?.run === 'running' && state.sleeping !== true
      // Without a conversation id a restart would open a FRESH conversation, so a live one is left alone: it keeps
      // running the old model and the new one applies to its next start.
      const conversationId = agent === 'cursor' ? session.cursorChatId : session.opencodeSessionId
      if (!running || isClosed(id) || conversationId === undefined) return 'next-start'
      sleepNow(id)
      return wakeNow(id) ? 'restarted' : 'restart-failed'
    },
  }
}