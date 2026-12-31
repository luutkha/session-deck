// D151 Wave 5 (M6): terminal output only goes to the windows that show that session. Each window says which sessions
// its terminal panes hold (pty:subscribe, the full list each time); a window that never said keeps getting everything
// (older code paths, tests). A closed window is forgotten.
import type { Id } from '../../shared/types'

export const PTY_SUBSCRIBE_MAX = 500

export interface PtyRouting {
  /** Replaces this window's list. */
  subscribe(webContentsId: number, sessionIds: readonly Id[]): void
  forget(webContentsId: number): void
  /** Should this window get this session's output? */
  wants(webContentsId: number, sessionId: Id): boolean
}

export function createPtyRouting(): PtyRouting {
  const lists = new Map<number, ReadonlySet<Id>>()
  return {
    subscribe(webContentsId, sessionIds) {
      lists.set(webContentsId, new Set(sessionIds.slice(0, PTY_SUBSCRIBE_MAX)))
    },
    forget(webContentsId) {
      lists.delete(webContentsId)
    },
    wants(webContentsId, sessionId) {
      const list = lists.get(webContentsId)
      return list === undefined || list.has(sessionId)
    }
  }
}

/** The IPC payload: an array of ids (strings, 1..200 chars), at most PTY_SUBSCRIBE_MAX; anything else is refused. */
export function asSessionIdList(raw: unknown): readonly Id[] {
  if (!Array.isArray(raw) || raw.length > PTY_SUBSCRIBE_MAX) throw new Error('session ids must be a list')
  return raw.map((id: unknown) => {
    if (typeof id !== 'string' || id.length === 0 || id.length > 200) throw new Error('session id must be a string')
    return id
  })
}
