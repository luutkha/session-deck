// The main area of a workspace: the terminals, the grid, the Hub board or the Office screen (D101). Remembered per mode.
import type { UiMode } from '../../shared/types'
import { readStorageItem, writeStorageItem } from '../shell/shellPrefs'

export type MainView = 'terminal' | 'grid' | 'hub' | 'office'

/** The view a mode opens on when nothing is stored: Office mode shows the Office screen, the others show terminals. */
export function defaultViewFor(mode: UiMode): MainView {
  return mode === 'office' ? 'office' : 'terminal'
}

/** Every view the app knows. Office is in the list so an old or hand-edited value reads back, never as garbage. */
export function parseView(raw: string | null, fallback: MainView = 'terminal'): MainView {
  if (raw === 'terminal' || raw === 'grid' || raw === 'hub' || raw === 'office') {
    return raw
  }
  return fallback
}

/**
 * A stored view, guarded by its mode: Ops and Code never show the Office screen (they do not offer it either), so
 * an Office value left under their keys by a copy or an old build falls back to the terminals.
 */
export function resolveStoredView(raw: string | null, mode: UiMode): MainView {
  const view = parseView(raw, defaultViewFor(mode))
  if (view === 'office' && mode !== 'office') {
    return 'terminal'
  }
  return view
}

export function readStoredView(key: string, mode: UiMode): MainView {
  return resolveStoredView(readStorageItem(key), mode)
}

export function storeView(key: string, view: MainView): void {
  writeStorageItem(key, view)
}
