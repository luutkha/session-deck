// D151 (#3): the detached Changes window has no session of its own; it lets the person pick which session of the
// worktree its comments, reviews and fixes go to. Pure rules, plus the per-worktree remembered choice.
import type { Id, RuntimeState, Session, StoreData } from '../../../shared/types'
import type { ChangesTarget } from './ChangesPanel'

const KEY_PREFIX = 'sessiondeck.changes.target.'

/** Agent sessions of the worktree that can take a prompt (not closed, not Jarvis, not a Shell), most recent first. */
export function targetSessions(data: StoreData | null, worktreeId: Id): readonly Session[] {
  if (data === null) return []
  return data.sessions
    .filter((s) => s.worktreeId === worktreeId && s.closedAt === undefined && s.role !== 'jarvis' && (s.agent ?? 'claude') !== 'shell')
    .sort((a, b) => (b.lastActiveAt ?? b.createdAt) - (a.lastActiveAt ?? a.createdAt))
}

/** The remembered session when it is still offered, else the most recent one. */
export function pickTarget(sessions: readonly Session[], remembered: Id | null): Session | null {
  return sessions.find((s) => s.id === remembered) ?? sessions[0] ?? null
}

export function toTarget(session: Session, runtime: readonly RuntimeState[]): ChangesTarget {
  const state = runtime.find((r) => r.sessionId === session.id)
  return { sessionId: session.id, agent: session.agent ?? 'claude', active: state?.run === 'running' && state.sleeping !== true, name: session.name }
}

export function readRememberedTarget(worktreeId: Id): Id | null {
  try {
    return localStorage.getItem(KEY_PREFIX + worktreeId)
  } catch {
    return null
  }
}

export function rememberTarget(worktreeId: Id, sessionId: Id): void {
  try {
    localStorage.setItem(KEY_PREFIX + worktreeId, sessionId)
  } catch {
    // Blocked storage: the choice lasts for this window only.
  }
}
