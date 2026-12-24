// D123 (#16): pure rules of the Closed section's search and bulk actions. No React.
import type { Session } from '../../shared/types'

/** The search box shows once the Closed list is longer than this. */
export const CLOSED_SEARCH_MIN = 5

/** Lower case, accents removed, spaces collapsed: "Bản Vẽ" and "ban ve" match. */
export function foldText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * The closed sessions a query keeps: every word of the query must appear in the session's name or folder path.
 * An empty query keeps them all, in the given order.
 */
export function filterClosed(sessions: readonly Session[], query: string): readonly Session[] {
  const words = foldText(query).split(' ').filter((word) => word.length > 0)
  if (words.length === 0) return sessions
  return sessions.filter((session) => {
    const haystack = foldText(`${session.name} ${session.cwd}`)
    return words.every((word) => haystack.includes(word))
  })
}

export type ClosedBulkAction = 'restore' | 'delete'

/** Title, message and button of the confirm for "Restore all" / "Delete all" of `count` shown sessions. */
export function closedBulkConfirm(
  action: ClosedBulkAction,
  count: number,
  filtered: boolean
): { readonly title: string; readonly message: string; readonly confirmLabel: string } {
  const noun = count === 1 ? 'session' : 'sessions'
  const which = filtered ? `the ${count} closed ${noun} that ${count === 1 ? 'matches' : 'match'} the search` : `all ${count} closed ${noun}`
  if (action === 'restore') {
    return {
      title: `Restore ${count} ${noun}`,
      message: `Reopen ${which}? Each one starts again and resumes its conversation.`,
      confirmLabel: 'Restore'
    }
  }
  return {
    title: `Delete ${count} ${noun}`,
    message: `Permanently delete ${which}? Their cards, notes and history in SessionDeck are removed. This cannot be undone.`,
    confirmLabel: 'Delete forever'
  }
}

/** Deletes the sessions one after another (one store change at a time); a failed one does not stop the rest. */
export async function removeInTurn(ids: readonly string[], remove: (id: string) => Promise<void>): Promise<void> {
  for (const id of ids) {
    try {
      await remove(id)
    } catch {
      // already gone or refused: go on with the next one
    }
  }
}
