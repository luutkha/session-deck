import type { Id, RuntimeState, Session } from '../../shared/types'

const BACKSLASH = String.fromCharCode(92)

/** How many session tabs the horizontal bar may show at once (D133). */
export const MAX_VISIBLE_TABS = 5

/** Folder identity for grouping: slash style, trailing slash and (Windows) case don't matter. */
export function folderKey(cwd: string): string {
  return cwd.split(BACKSLASH).join('/').replace(/\/+$/, '').toLowerCase()
}

/** D55: a session earns a tab on the bar only while its process runs and it is awake. */
export function isActiveSession(state: RuntimeState | undefined): boolean {
  return state !== undefined && state.run === 'running' && state.sleeping !== true
}

/** Recency for "top N tabs": lastActiveAt when known, else createdAt (D61 / D133). */
export function tabRecency(session: Session | undefined): number {
  if (session === undefined) return 0
  return session.lastActiveAt ?? session.createdAt
}

/**
 * Among candidate tab ids (already filtered), keep at most `limit` most-recent sessions.
 * The session on screen is always kept. Display order stays the open-tabs order (D133).
 */
export function takeRecentTabIds(
  candidates: readonly Id[],
  sessions: readonly Session[],
  activeId: Id | null,
  limit: number = MAX_VISIBLE_TABS
): readonly Id[] {
  if (candidates.length <= limit) return candidates
  const byId = new Map(sessions.map((session: Session): [Id, Session] => [session.id, session]))
  const ranked = [...candidates].sort((a: Id, b: Id): number => tabRecency(byId.get(b)) - tabRecency(byId.get(a)))
  const keep = new Set<Id>()
  if (activeId !== null && candidates.includes(activeId)) {
    keep.add(activeId)
  }
  for (const id of ranked) {
    if (keep.size >= limit) break
    keep.add(id)
  }
  return candidates.filter((id: Id): boolean => keep.has(id))
}

/**
 * The tabs worth showing next to the active one: open sessions that share its folder (D18) and are
 * running and awake (D55). The session on screen always keeps its tab, even asleep or exited.
 * A session alone in its folder gets a bar of one tab. With no active session, every active tab shows.
 * D133: at most MAX_VISIBLE_TABS most-recent sessions; the rest stay open but hidden from the bar.
 */
export function projectTabIds(
  ids: readonly Id[],
  sessions: readonly Session[],
  activeId: Id | null,
  runtime: ReadonlyMap<Id, RuntimeState>
): readonly Id[] {
  const live = (id: Id): boolean => id === activeId || isActiveSession(runtime.get(id))
  const active = sessions.find((s: Session): boolean => s.id === activeId)
  const candidates =
    active === undefined
      ? ids.filter(live)
      : (() => {
          const key = folderKey(active.cwd)
          const sameFolder = new Set(
            sessions.filter((s: Session): boolean => folderKey(s.cwd) === key).map((s: Session): Id => s.id)
          )
          return ids.filter((id: Id): boolean => sameFolder.has(id) && live(id))
        })()
  return takeRecentTabIds(candidates, sessions, activeId)
}
