import { describe, expect, it } from 'vitest'
import { decideAppShortcut } from './appShortcuts'
import type { ShortcutContext, ShortcutKeyEvent } from './openTabsLogic'

const free: ShortcutContext = { dialogOpen: false, inputFocused: false, terminalFocused: false }
const typing: ShortcutContext = { dialogOpen: false, inputFocused: true, terminalFocused: false }
const dialog: ShortcutContext = { dialogOpen: true, inputFocused: false, terminalFocused: false }

function key(partial: Partial<ShortcutKeyEvent> & Pick<ShortcutKeyEvent, 'key'>): ShortcutKeyEvent {
  return {
    ctrlKey: true,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    ...partial
  }
}

describe('decideAppShortcut (D132)', () => {
  it('maps the layout and search chords', () => {
    expect(decideAppShortcut(key({ key: 'b' }), free)).toBe('toggle-sidebar')
    expect(decideAppShortcut(key({ key: 'e', shiftKey: true }), free)).toBe('toggle-notes')
    expect(decideAppShortcut(key({ key: 'm', shiftKey: true }), free)).toBe('cycle-mode')
    expect(decideAppShortcut(key({ key: 'e' }), free)).toBe('focus-sidebar-search')
    expect(decideAppShortcut(key({ key: 'h', shiftKey: true }), free)).toBe('search-conversations')
    expect(decideAppShortcut(key({ key: 'u', shiftKey: true }), free)).toBe('toggle-hub')
    expect(decideAppShortcut(key({ key: 'g', shiftKey: true }), free)).toBe('toggle-grid')
    expect(decideAppShortcut(key({ key: ',' }), free)).toBe('open-settings')
  })

  it('maps session and file chords', () => {
    expect(decideAppShortcut(key({ key: 's', shiftKey: true }), free)).toBe('sleep-session')
    expect(decideAppShortcut(key({ key: 'y', shiftKey: true }), free)).toBe('wake-session')
    expect(decideAppShortcut(key({ key: 'o', shiftKey: true }), free)).toBe('preview-file')
    expect(decideAppShortcut(key({ key: 'r', shiftKey: true }), free)).toBe('show-costs')
    expect(decideAppShortcut(key({ key: 't', shiftKey: true }), free)).toBe('new-worktree')
    expect(decideAppShortcut(key({ key: 'i', shiftKey: true }), free)).toBe('import-file')
  })

  it('accepts Cmd instead of Ctrl', () => {
    expect(decideAppShortcut(key({ key: 'b', ctrlKey: false, metaKey: true }), free)).toBe('toggle-sidebar')
    expect(decideAppShortcut(key({ key: 'm', ctrlKey: false, metaKey: true, shiftKey: true }), free)).toBe('cycle-mode')
  })

  it('ignores dialogs, Alt, and plain letters while typing', () => {
    expect(decideAppShortcut(key({ key: 'b' }), dialog)).toBeNull()
    expect(decideAppShortcut(key({ key: 'b', altKey: true }), free)).toBeNull()
    expect(decideAppShortcut(key({ key: 'b' }), typing)).toBeNull()
    expect(decideAppShortcut(key({ key: 'e', shiftKey: true }), typing)).toBe('toggle-notes')
    expect(decideAppShortcut(key({ key: ',' }), typing)).toBe('open-settings')
  })

  it('opens the shortcuts sheet with Ctrl+/ outside the terminal and Ctrl+Shift+/ anywhere (D142)', () => {
    expect(decideAppShortcut(key({ key: '/' }), free)).toBe('show-shortcuts')
    expect(decideAppShortcut(key({ key: '/' }), typing)).toBeNull()
    expect(decideAppShortcut(key({ key: '/' }), { ...free, terminalFocused: true })).toBeNull()
    expect(decideAppShortcut(key({ key: '?', shiftKey: true }), { ...free, terminalFocused: true })).toBe('show-shortcuts')
    expect(decideAppShortcut(key({ key: '?', shiftKey: true }), typing)).toBe('show-shortcuts')
    expect(decideAppShortcut(key({ key: '/' }), dialog)).toBeNull()
  })
})
