// D156: the sessions picked with Ctrl/Shift+click in this window, readable outside React (the quick-prompt wheel sends
// to all of them). Each multi-select (the sidebar, the Hub) publishes its own list; the one changed last that is not
// empty wins, since only one of them is in use at a time.
import type { Id } from '../../shared/types'

const lists = new Map<string, { readonly ids: readonly Id[]; readonly at: number }>()
let clock = 0

export function publishSelection(owner: string, ids: readonly Id[]): void {
  if (ids.length === 0) lists.delete(owner)
  else lists.set(owner, { ids, at: ++clock })
}

/** The latest non-empty selection, in view order; empty when nothing is picked. */
export function currentSelection(): readonly Id[] {
  let best: { readonly ids: readonly Id[]; readonly at: number } | null = null
  for (const entry of lists.values()) if (best === null || entry.at > best.at) best = entry
  return best?.ids ?? []
}

/** Test helper. */
export function resetSelectionBus(): void {
  lists.clear()
}
