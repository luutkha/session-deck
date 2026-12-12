import { describe, expect, it } from 'vitest'
import { decideAppShortcut, type AppShortcutAction } from './appShortcuts'
import { filterShortcuts, SHORTCUT_GROUPS, shortcutCatalog } from './shortcutCatalog'

// Every app hotkey action, typed so a new action added to the union fails to compile here until it is listed.
const ALL_ACTIONS: Record<AppShortcutAction, true> = {
  'toggle-sidebar': true,
  'toggle-notes': true,
  'cycle-mode': true,
  'focus-sidebar-search': true,
  'search-conversations': true,
  'toggle-hub': true,
  'toggle-grid': true,
  'open-settings': true,
  'sleep-session': true,
  'wake-session': true,
  'preview-file': true,
  'show-costs': true,
  'new-worktree': true,
  'import-file': true,
  'show-shortcuts': true
}

const outside = { dialogOpen: false, inputFocused: false, terminalFocused: false }

function keyEvent(keys: string): Parameters<typeof decideAppShortcut>[0] {
  // "Ctrl+Shift+E" -> the event that chord sends.
  const parts = keys.split('+')
  const key = parts[parts.length - 1] ?? ''
  return { key: key.toLowerCase(), ctrlKey: parts.includes('Ctrl'), metaKey: false, shiftKey: parts.includes('Shift'), altKey: false }
}

describe('shortcutCatalog (D142)', () => {
  const catalog = shortcutCatalog('win32')

  it('documents every app hotkey action', () => {
    const documented = new Set(catalog.map((entry) => entry.action).filter((a) => a !== undefined))
    for (const action of Object.keys(ALL_ACTIONS)) expect(documented, action).toContain(action)
  })

  it('shows the keys that really fire each documented action', () => {
    for (const entry of catalog) {
      if (entry.action === undefined) continue
      expect(decideAppShortcut(keyEvent(entry.keys), outside), entry.keys).toBe(entry.action)
    }
  })

  it('uses only known groups and names Cmd on a Mac', () => {
    for (const entry of catalog) expect(SHORTCUT_GROUPS).toContain(entry.group)
    expect(shortcutCatalog('darwin').find((e) => e.action === 'open-settings')?.keys).toBe('Cmd+,')
  })

  it('filters by every word of the query', () => {
    expect(filterShortcuts(catalog, '').length).toBe(catalog.length)
    expect(filterShortcuts(catalog, 'grid').map((e) => e.label)).toEqual(['Grid view'])
    expect(filterShortcuts(catalog, 'new worktree').map((e) => e.action)).toEqual(['new-worktree'])
    expect(filterShortcuts(catalog, 'nothing-like-this')).toEqual([])
  })
})
