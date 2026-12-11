// Pure decision for the command palette shortcut. No React, no DOM.
import type { ShortcutContext, ShortcutKeyEvent } from '../shell/openTabsLogic'
import { hasPrimaryMod } from '../shell/primaryMod'

const PALETTE_KEY = 'k'

/**
 * Ctrl/Cmd+Shift+K opens the palette everywhere (except over an open dialog).
 * Plain Ctrl/Cmd+K opens it only outside the terminal and outside text inputs, because in the
 * terminal Ctrl+K is Claude's delete-to-end-of-line and must reach the program (Cmd+K follows the same rule).
 */
export function decidePaletteShortcut(
  event: ShortcutKeyEvent,
  context: ShortcutContext
): 'open' | null {
  if (context.dialogOpen || !hasPrimaryMod(event)) {
    return null
  }
  if (event.key.toLowerCase() !== PALETTE_KEY) {
    return null
  }
  if (event.shiftKey) {
    return 'open'
  }
  // Plain Ctrl+K in the terminal is kill-line; plain Cmd+K is kept out too so the two modifiers stay parallel.
  const typing = context.inputFocused || context.terminalFocused === true
  return typing ? null : 'open'
}
