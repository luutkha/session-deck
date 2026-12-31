/**
 * Pure keyboard/clipboard decision logic for terminal panes.
 *
 * The host maps the returned decision onto xterm's
 * `attachCustomKeyEventHandler`: 'copy' and 'paste' are performed by us and
 * the event is swallowed (handler returns false); 'allow' returns true so the
 * event keeps its default behaviour — xterm handles it (e.g. Ctrl+C without a
 * selection sends ^C) and it still bubbles to app-level shortcut handlers
 * (Ctrl+N, F2, Ctrl+Tab).
 */

/** Minimal, DOM-free view of a KeyboardEvent so this stays unit-testable. */
export interface KeyInfo {
  readonly type: string
  readonly key: string
  readonly ctrlKey: boolean
  readonly shiftKey: boolean
  readonly altKey: boolean
  readonly metaKey: boolean
}

export type KeyDecision =
  | 'copy'
  | 'paste'
  | 'select-all'
  | 'allow'
  | 'app-shortcut'
  | 'search'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'

export type ContextMenuDecision = 'copy' | 'paste'

const KEY_DOWN = 'keydown'

/** Single-character keys are compared case-insensitively (Shift uppercases). */
function normalizeKey(key: string): string {
  return key.length === 1 ? key.toLowerCase() : key
}

export function decideKeyAction(event: KeyInfo, hasSelection: boolean): KeyDecision {
  // Only keydown may trigger clipboard actions; keyup/keypress pass through so
  // a held key cannot double-fire copy/paste.
  if (event.type !== KEY_DOWN) {
    return 'allow'
  }
  // Alt combos belong to the OS or the program (Claude's Alt+V image paste must reach the pty).
  if (event.altKey) {
    return 'allow'
  }

  const key = normalizeKey(event.key)

  // Mac (D124–D127): Cmd is the primary modifier. Cmd+C never means SIGINT; Cmd+Tab is not ours.
  if (event.metaKey && !event.ctrlKey) {
    if (key === 'v') {
      return 'paste'
    }
    if (key === 'c' && (hasSelection || event.shiftKey)) {
      return 'copy'
    }
    if (key === 'a') {
      return 'select-all'
    }
    if (event.shiftKey && key === 'n') {
      return 'app-shortcut'
    }
    // Cmd+F and Cmd+Shift+F open find (Mac standard). Plain Ctrl+F stays with the program.
    if (key === 'f') {
      return 'search'
    }
    if (key === '=' || key === '+') {
      return 'zoom-in'
    }
    if (key === '-' || key === '_') {
      return 'zoom-out'
    }
    if (key === '0') {
      return 'zoom-reset'
    }
    return 'allow'
  }
  if (event.metaKey) {
    return 'allow'
  }

  if (event.ctrlKey && !event.shiftKey && key === 'c') {
    // With a selection: copy it. Without: allow -> xterm sends ^C (SIGINT).
    return hasSelection ? 'copy' : 'allow'
  }
  if (event.ctrlKey && event.shiftKey && key === 'c') {
    return 'copy'
  }
  if (event.ctrlKey && key === 'v') {
    // Covers both Ctrl+V and Ctrl+Shift+V.
    return 'paste'
  }
  // Ctrl+Shift+N is the app's "new session" shortcut: keep xterm from sending ^N to the program, but let the
  // event bubble to the window-level handler.
  if (event.ctrlKey && event.shiftKey && key === 'n') {
    return 'app-shortcut'
  }
  // Ctrl+Shift+F opens terminal search. The window-level handler opens it (capture phase); swallowing the key here
  // keeps a ^F from reaching the program when the terminal itself sees the event first.
  if (event.ctrlKey && event.shiftKey && key === 'f') {
    return 'search'
  }
  // Terminal comfort: Ctrl+= (and its Shift variant, i.e. '+'), Ctrl+- and Ctrl+0 zoom every pane.
  if (event.ctrlKey && (key === '=' || key === '+')) {
    return 'zoom-in'
  }
  if (event.ctrlKey && (key === '-' || key === '_')) {
    return 'zoom-out'
  }
  if (event.ctrlKey && key === '0') {
    return 'zoom-reset'
  }
  // Everything else — Ctrl+Backspace, Shift+Enter, plain Ctrl+N (readline history), F2, Ctrl+Tab —
  // is allowed through untouched.
  return 'allow'
}

/**
 * D155: Alt+Left / Alt+Right jump a word, as they did with xterm 5, which rewrote them itself: ESC b / ESC f on macOS
 * (readline's word keys, what Option+arrow does in Terminal.app) and Ctrl+arrow's `ESC [1;5D` / `ESC [1;5C`
 * elsewhere (PowerShell and bash bind those to word moves). xterm 6 dropped that rewrite and would send the plain
 * Alt sequences, which PowerShell and most shells ignore. Only bare Alt+arrow (no Shift/Ctrl/Meta) on keydown;
 * null = leave the key to xterm.
 */
export function altWordJumpSequence(event: KeyInfo, platform: string): string | null {
  if (event.type !== KEY_DOWN || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null
  const mac = platform === 'darwin'
  if (event.key === 'ArrowLeft') return mac ? '\x1bb' : '\x1b[1;5D'
  if (event.key === 'ArrowRight') return mac ? '\x1bf' : '\x1b[1;5C'
  return null
}

const RIGHT_MOUSE_BUTTON = 2

/** The right button is SessionDeck's (copy/paste); it is never reported to the app running in the pane. */
export function isRightButton(button: number): boolean {
  return button === RIGHT_MOUSE_BUTTON
}

/** Right-click inside a pane: copy the selection when there is one, else paste. */
export function decideContextMenuAction(hasSelection: boolean): ContextMenuDecision {
  return hasSelection ? 'copy' : 'paste'
}

/** What a right-click does (D59): Orca's menu, or the quick copy-or-paste of D21. */
export type RightClickMode = 'menu' | 'paste'

/**
 * Right-click inside a pane (D59, like Orca): 'menu' opens the terminal menu; 'paste' copies the selection or pastes,
 * and Ctrl+right-click still opens the menu. Either way the button is never reported to the program (D21).
 */
export function decideRightClick(
  mode: RightClickMode,
  ctrlKey: boolean,
  hasSelection: boolean,
  metaKey: boolean = false
): ContextMenuDecision | 'menu' {
  // Ctrl or Cmd + right-click forces the menu in "Copy / paste" mode (D59 / D125).
  if (mode === 'menu' || ctrlKey || metaKey) return 'menu'
  return decideContextMenuAction(hasSelection)
}
