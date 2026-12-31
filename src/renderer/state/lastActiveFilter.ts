// D154: the sidebar's "Last active" filter: only the sessions used within the last day, 3 days, week or month.
// "Last active" is the same moment the Recent sort uses (lastActiveAt, else when the session was created).
import type { Session } from '../../shared/types'
import { lastActiveOf } from './sessionSort'

export type LastActiveWindow = 'any' | '1d' | '3d' | '1w' | '1m'

export const LAST_ACTIVE_WINDOWS: readonly LastActiveWindow[] = ['any', '1d', '3d', '1w', '1m']

const DAY_MS = 24 * 60 * 60 * 1000

/** How far back each window reaches; null = no limit. A month is 30 days. */
export function lastActiveWindowMs(window: LastActiveWindow): number | null {
  switch (window) {
    case '1d': return DAY_MS
    case '3d': return 3 * DAY_MS
    case '1w': return 7 * DAY_MS
    case '1m': return 30 * DAY_MS
    default: return null
  }
}

export function lastActiveWindowLabel(window: LastActiveWindow): string {
  switch (window) {
    case '1d': return 'Last day'
    case '3d': return 'Last 3 days'
    case '1w': return 'Last week'
    case '1m': return 'Last month'
    default: return 'Any time'
  }
}

export function isLastActiveWindow(value: unknown): value is LastActiveWindow {
  return typeof value === 'string' && (LAST_ACTIVE_WINDOWS as readonly string[]).includes(value)
}

/** True when the session was active inside the window ending at `now`. */
export function activeWithin(session: Session, window: LastActiveWindow, now: number): boolean {
  const span = lastActiveWindowMs(window)
  return span === null || lastActiveOf(session) >= now - span
}

/** Keeps each section's shape (empty sections are dropped later, like the other filters); 'any' returns the input. */
export function filterSectionsByLastActive<T extends { readonly sessions: readonly Session[] }>(
  sections: readonly T[],
  window: LastActiveWindow,
  now: number
): readonly T[] {
  if (window === 'any') return sections
  return sections.map((section): T => ({ ...section, sessions: section.sessions.filter((s) => activeWithin(s, window, now)) }))
}
