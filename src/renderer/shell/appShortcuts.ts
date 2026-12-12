// Pure rules for the app hotkey pack (D132). No React / DOM.
import type { ShortcutContext, ShortcutKeyEvent } from './openTabsLogic'
import { hasPrimaryMod } from './primaryMod'

/** One global app action driven by a hotkey. */
export type AppShortcutAction =
  | 'toggle-sidebar'
  | 'toggle-notes'
  | 'cycle-mode'
  | 'focus-sidebar-search'
  | 'search-conversations'
  | 'toggle-hub'
  | 'toggle-grid'
  | 'open-settings'
  | 'sleep-session'
  | 'wake-session'
  | 'preview-file'
  | 'show-costs'
  | 'new-worktree'
  | 'import-file'
  | 'show-shortcuts'

function letter(event: ShortcutKeyEvent, expected: string): boolean {
  return event.key.toLowerCase() === expected
}

/**
 * Which app hotkey fired, or null. Ignored over dialogs and (except Shift chords that
 * already steal in the terminal) over text inputs. Capture-phase handlers call this.
 */
export function decideAppShortcut(event: ShortcutKeyEvent, ctx: ShortcutContext): AppShortcutAction | null {
  if (ctx.dialogOpen) return null
  // Typing in a real text field (not xterm): only allow chords that are not plain letters without Shift
  // for navigation — Settings (,) and Shift chords still win so Escape-style flows stay reachable.
  const primary = hasPrimaryMod(event)
  if (!primary || event.altKey) return null

  // Ctrl/Cmd+, → Settings (works in inputs too; Mac Settings convention).
  if (!event.shiftKey && event.key === ',') {
    return 'open-settings'
  }

  // D142: the shortcuts sheet. Shift+/ (the "?" key) works everywhere; plain Ctrl+/ stays with the terminal program
  // and text fields (readline undo).
  if (event.key === '/' || event.key === '?') {
    if (event.shiftKey) return 'show-shortcuts'
    return ctx.inputFocused || ctx.terminalFocused === true ? null : 'show-shortcuts'
  }

  if (ctx.inputFocused) {
    // Leave letter shortcuts to the field; Shift chords and , still work above/below.
    if (!event.shiftKey) return null
  }

  if (event.shiftKey) {
    if (letter(event, 'e')) return 'toggle-notes'
    if (letter(event, 'm')) return 'cycle-mode'
    if (letter(event, 'h')) return 'search-conversations'
    if (letter(event, 'u')) return 'toggle-hub'
    if (letter(event, 'g')) return 'toggle-grid'
    if (letter(event, 's')) return 'sleep-session'
    if (letter(event, 'y')) return 'wake-session'
    if (letter(event, 'o')) return 'preview-file'
    if (letter(event, 'r')) return 'show-costs'
    if (letter(event, 't')) return 'new-worktree'
    if (letter(event, 'i')) return 'import-file'
    return null
  }

  if (letter(event, 'b')) return 'toggle-sidebar'
  if (letter(event, 'e')) return 'focus-sidebar-search'
  return null
}
