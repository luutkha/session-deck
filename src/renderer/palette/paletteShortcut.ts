// Pure decision for the command palette shortcut. No React, no DOM.
import type { ShortcutContext, ShortcutKeyEvent } from '../shell/openTabsLogic'
import { bindingsOf, matchesCombo, type ShortcutBindings } from '../shortcuts/shortcutRegistry'

/**
 * Ctrl/Cmd+Shift+K opens the palette everywhere (except over an open dialog).
 * Plain Ctrl/Cmd+K opens it only outside the terminal and outside text inputs, because in the
 * terminal Ctrl+K is Claude's delete-to-end-of-line and must reach the program (Cmd+K follows the same rule).
 */
export function decidePaletteShortcut(
  event: ShortcutKeyEvent,
  context: ShortcutContext,
  bindings: ShortcutBindings = bindingsOf('palette')
): 'open' | null {
  // D151 (#30): the keys come from the shortcut registry (Settings > Shortcuts); defaults as above, Cmd on macOS.
  if (context.dialogOpen) return null
  if (matchesCombo(event, bindings.anywhere)) return 'open'
  const typing = context.inputFocused || context.terminalFocused === true
  return !typing && matchesCombo(event, bindings.outsideTerminal) ? 'open' : null
}
