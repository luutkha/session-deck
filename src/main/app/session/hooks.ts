// The hook events of a session (D79, D81): the activity of the turn, the auto status that follows it, the OpenCode
// conversation id and the Cursor chat id and its last reply.

import type { HookEvent, Id, Session } from '../../../shared/types'
import { activityFromHook, type ActivitySnapshot } from '../activity'
import { isCursorChatId } from '../../store/cursorValues'
import type { SessionControllerContext } from './context'
import type { OpencodeHealthCapability } from './opencodeHealth'
import type { SignalCapability } from './signals'

/** The hook events of one session. */
export interface HookCapability {
  /** A Claude Code / Cursor hook event: updates the activity and, on a change, the auto status. Never throws. */
  readonly handleHookEvent: (event: HookEvent) => void
  /** D81: the text of the last Cursor reply, or null when none arrived this run. */
  readonly lastCursorAnswer: (id: Id) => string | null
  /** Forgets the last Cursor reply of a session (it is removed or closed for good). */
  readonly forgetCursorAnswer: (id: Id) => void
}

/** Builds the hook capability. */
export function createHookHandler(
  context: SessionControllerContext,
  health: OpencodeHealthCapability,
  signals: SignalCapability
): HookCapability {
  const { store, runtime, attention, reportError, findSession, applyAutoStatus, cursorAnswers } = context

  /** D81: stores a Cursor chat id a hook reported (never throws; a rejected id is only logged). */
  function syncCursorChatId(session: Session, chatId: string | undefined): void {
    if (chatId === undefined || !isCursorChatId(chatId) || session.cursorChatId === chatId) return
    try {
      store.setCursorChatId(session.id, chatId)
    } catch (error) {
      reportError(`cursor chat id ${session.id}`, error)
    }
  }

  /** Stores the OpenCode conversation id the plugin reported; nothing else (no activity, no auto status). */
  function handleAgentSessionEvent(event: HookEvent): void {
    const message = event.message
    if (message === undefined) return
    const session = findSession(event.sessionId)
    if (!session || session.agent !== 'opencode') return
    if (session.opencodeSessionId === message) return
    store.setOpencodeSessionId(session.id, message)
  }

  /** Forgets the last Cursor reply of a session (dropped when the session is removed or closed for good). */
  function forgetCursorAnswer(id: Id): void {
    cursorAnswers.delete(id)
  }

  return {
    handleHookEvent(event: HookEvent): void {
      try {
        const session = findSession(event.sessionId)
        if (!session) return
        // D81: a Cursor hook carries its chat id (conversation_id); its answer text is kept for Jarvis and stops here,
        // so a reply never moves the activity, the auto status or the attention.
        if (session.agent === 'cursor') {
          syncCursorChatId(session, event.chatId)
          if (event.event === 'CursorAnswer') {
            if (typeof event.answer === 'string') cursorAnswers.set(event.sessionId, event.answer)
            return
          }
        }
        // D79: any hook from the injected plugin proves it loaded.
        if (session.agent === 'opencode') health.noteOpencodePluginEvent(event.sessionId)
        if (event.event === 'AgentSession') {
          handleAgentSessionEvent(event)
          return
        }
        const current = runtime.get(event.sessionId)
        const previous: ActivitySnapshot = {
          activity: current?.activity ?? null,
          message: current?.activityMessage ?? null
        }
        // A prompt means someone is at the keyboard (here or via Remote Control): drop any pending ping.
        if (event.event === 'UserPromptSubmit') {
          attention.clear(event.sessionId)
          // A new turn starts a new limit occurrence: the old screen tail must not be matched again.
          if (session.agent === 'opencode') signals.resetOpencodeLimitScan(event.sessionId)
          // Only a turn submitted in this process can be cut off by the limit: arm the edge trigger (not for shells).
          if (session.agent !== 'shell') signals.armTurn(event.sessionId)
        }
        const next = activityFromHook(event, previous)
        runtime.setActivity(event.sessionId, next.activity, next.message, Date.now())
        // Auto status follows activity CHANGES only, so repeated events never move a session the user placed.
        if (next.activity !== null && next.activity !== previous.activity) {
          applyAutoStatus(event.sessionId, next.activity)
        }
      } catch (error) {
        reportError(`hook event ${event.event}`, error)
      }
    },
    lastCursorAnswer(id: Id): string | null {
      return cursorAnswers.get(id) ?? null
    },
    forgetCursorAnswer
  }
}