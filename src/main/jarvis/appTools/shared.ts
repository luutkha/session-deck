// The pure helpers the app-wide Jarvis tool files share (D55): the name of a session and the "1", "2"... pick of
// an item. They hold no state of their own, so any of the tool files can use them.
import type { Id, Session } from '../../../shared/types'

export function nameOf(sessions: readonly Session[], id: Id): string {
  return sessions.find((s) => s.id === id)?.name ?? id
}

/** "1", "2"... (position, 1-based) or text that matches one item. */
export function pickIndex<T>(items: readonly T[], ref: unknown, label: (item: T) => string, kind: string): number {
  if (typeof ref === 'number' && Number.isInteger(ref)) {
    if (ref < 1 || ref > items.length) throw new Error(`There is no ${kind} number ${ref} (there are ${items.length}).`)
    return ref - 1
  }
  if (typeof ref !== 'string' || ref.trim().length === 0) throw new Error(`Say which ${kind} (its number or text).`)
  if (/^\d+$/.test(ref.trim())) return pickIndex(items, Number(ref.trim()), label, kind)
  const want = ref.trim().toLowerCase()
  const exact = items.map((item, i) => [item, i] as const).filter(([item]) => label(item).toLowerCase() === want)
  if (exact.length === 1) return exact[0][1]
  const partial = items.map((item, i) => [item, i] as const).filter(([item]) => label(item).toLowerCase().includes(want))
  if (partial.length === 1) return partial[0][1]
  if (partial.length === 0) throw new Error(`No ${kind} matches "${ref}".`)
  throw new Error(`"${ref}" matches ${partial.length} ${kind}s; use its number.`)
}
