// Pure rules for the three UI modes (D31, D101): which session belongs to which mode, the storage key of each
// mode, which mode a window shows, and where a focus request goes. No React, no DOM, no IPC.
import type { Id, RuntimeState, Session, StoreData, UiMode, WindowRole } from '../../shared/types'
import { needsYouItems } from '../attention/needsYou'
import { OPEN_TABS_STORAGE_KEY } from '../shell/openTabsLogic'
import { SPLIT_STORAGE_KEY } from '../split/splitLogic'
import { GRID_STORAGE_KEY } from '../grid/gridLogic'
import { SIDE_PANEL_TAB_KEY } from '../timeline/sidePanelTab'

export const MODE_STORAGE_KEY = 'sessiondeck.mode.v1'
export const DEFAULT_MODE: UiMode = 'ops'
export const VIEW_STORAGE_KEY = 'sessiondeck.view.v1'
export const NOTES_STORAGE_KEY = 'sessiondeck.notes.open.v1'
const CODE_KEY_SUFFIX = '.code'
const OFFICE_KEY_SUFFIX = '.office'

export type NeedsYouCounts = Readonly<Record<UiMode, number>>

/** The per-mode storage keys of one workspace. Ops keys are the historical keys, unchanged. */
export interface ModeStorageKeys {
  readonly tabs: string
  readonly split: string
  readonly grid: string
  readonly view: string
  readonly notes: string
  readonly sidePanel: string
}

/**
 * An Office role is always an Office session (D101 / D145), even when it has a worktree — Office-owned developer
 * worktrees stay out of Code mode. Otherwise a worktree is Code (D31); the rest are Ops.
 */
export function sessionMode(session: Pick<Session, 'worktreeId' | 'officeRole'>): UiMode {
  if (session.officeRole !== undefined) return 'office'
  if (session.worktreeId !== undefined) return 'code'
  return 'ops'
}

/** Worktree ids bound to an Office-role session (D145: hide these from Code mode). */
export function officeOwnedWorktreeIds(sessions: readonly Session[]): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const session of sessions) {
    if (session.officeRole !== undefined && session.worktreeId !== undefined) ids.add(session.worktreeId)
  }
  return ids
}

/**
 * The palette's one switch item: Ops <-> Code exactly as before; Office goes back to Ops (the three mode buttons
 * are the direct pick, so no existing user loses a step).
 */
export function switchTarget(mode: UiMode): UiMode {
  return mode === 'ops' ? 'code' : 'ops'
}

/** Hotkey cycle Ops → Code → Office → Ops (D132). */
export function cycleMode(mode: UiMode): UiMode {
  if (mode === 'ops') return 'code'
  if (mode === 'code') return 'office'
  return 'ops'
}

/**
 * The store as one mode sees it: every field kept, sessions limited to that mode. Jarvis (D53) belongs to no mode:
 * it lives in its own panel, so it is never a tab, a sidebar card, a Hub card or a needs-you item.
 * D145: Code mode also hides worktrees owned by Office developer sessions.
 */
export function dataForMode(data: StoreData, mode: UiMode): StoreData {
  const sessions = data.sessions.filter(
    (session: Session): boolean => session.role !== 'jarvis' && sessionMode(session) === mode
  )
  if (mode !== 'code') return { ...data, sessions }
  const officeTrees = officeOwnedWorktreeIds(data.sessions)
  if (officeTrees.size === 0) return { ...data, sessions }
  return {
    ...data,
    sessions,
    worktrees: (data.worktrees ?? []).filter((worktree) => !officeTrees.has(worktree.id))
  }
}

/** Ops keeps the base key (so existing users keep their state); Code and Office each get their own key. */
export function storageKeyFor(baseKey: string, mode: UiMode): string {
  if (mode === 'ops') return baseKey
  return `${baseKey}${mode === 'code' ? CODE_KEY_SUFFIX : OFFICE_KEY_SUFFIX}`
}

export function modeStorageKeys(mode: UiMode): ModeStorageKeys {
  return {
    tabs: storageKeyFor(OPEN_TABS_STORAGE_KEY, mode),
    split: storageKeyFor(SPLIT_STORAGE_KEY, mode),
    grid: storageKeyFor(GRID_STORAGE_KEY, mode),
    view: storageKeyFor(VIEW_STORAGE_KEY, mode),
    notes: storageKeyFor(NOTES_STORAGE_KEY, mode),
    sidePanel: storageKeyFor(SIDE_PANEL_TAB_KEY, mode)
  }
}

/** A stored 'code' or 'office' is read back; anything else (garbage, missing, old values) means Ops. */
export function parseStoredMode(raw: string | null): UiMode {
  if (raw === 'code' || raw === 'office') return raw
  return DEFAULT_MODE
}

/**
 * The mode on screen. The Code window always shows Code. The main window shows the stored mode, except that a
 * stored Code moves to Ops while Code is popped out (Code lives in the other window); a stored Office stays Office
 * (D101: the Office screen needs no other window).
 */
export function effectiveMode(role: WindowRole, stored: UiMode, codePoppedOut: boolean): UiMode {
  if (role === 'code') {
    return 'code'
  }
  if (codePoppedOut && stored === 'code') {
    return 'ops'
  }
  return stored
}

/** When the Code window docks back, the main window switches to Code. Null = no change. */
export function modeAfterDock(wasPopped: boolean, isPopped: boolean): UiMode | null {
  return wasPopped && !isPopped ? 'code' : null
}

export interface FocusDecision {
  /** Mode the window must switch to before it can show the session. */
  readonly switchTo?: UiMode
}

/**
 * A request to show a session. The main window switches mode for a session of another mode. With Code popped out,
 * a Code session is left to the Code window, and a window that already shows Code (the Code window) never leaves
 * it; an Office session still switches the main window while Code is popped out (D101: Office lives in the main
 * window). Every other pair is the main window, which switches.
 */
export function decideFocus(currentMode: UiMode, target: UiMode, codePoppedOut: boolean): FocusDecision {
  if (target === currentMode) {
    return {}
  }
  if (codePoppedOut && (currentMode === 'code' || target === 'code')) {
    return {}
  }
  return { switchTo: target }
}

/**
 * Needs-you bells per mode, for the badges on the mode switch. Sessions are partitioned in one pass:
 * `dataForMode` used to filter the whole store twice per call, on every runtime event.
 */
export function needsYouCounts(data: StoreData | null, runtime: ReadonlyMap<Id, RuntimeState>): NeedsYouCounts {
  if (data === null) return { ops: 0, code: 0, office: 0 }
  const byMode: Record<UiMode, Session[]> = { ops: [], code: [], office: [] }
  for (const session of data.sessions) {
    if (session.role === 'jarvis') continue
    byMode[sessionMode(session)].push(session)
  }
  return {
    ops: needsYouItems(byMode.ops, runtime).length,
    code: needsYouItems(byMode.code, runtime).length,
    office: needsYouItems(byMode.office, runtime).length
  }
}
