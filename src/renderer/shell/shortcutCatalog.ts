// D142: the keyboard shortcuts sheet (Ctrl+/). One list of what the app's hotkeys do, shown grouped and searchable.
// Every app hotkey action (appShortcuts.ts) must appear here; shortcutCatalog.test.ts fails when one is missing.
import type { AppShortcutAction } from './appShortcuts'
import { primaryModName } from './modLabel'

export type ShortcutGroup = 'General' | 'Sessions and tabs' | 'Views and panels' | 'Terminal' | 'Sidebar'

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = ['General', 'Sessions and tabs', 'Views and panels', 'Terminal', 'Sidebar']

export interface ShortcutEntry {
  readonly keys: string
  readonly label: string
  readonly group: ShortcutGroup
  /** Where it works, when that is not "anywhere". */
  readonly where?: string
  /** The app hotkey action this row documents (used by the completeness test). */
  readonly action?: AppShortcutAction
}

export function shortcutCatalog(platform?: NodeJS.Platform): readonly ShortcutEntry[] {
  const mod = primaryModName(platform)
  const m = (rest: string): string => `${mod}+${rest}`
  return [
    { keys: m('/'), label: 'Keyboard shortcuts (this list)', group: 'General', where: 'Outside the terminal; Shift+/ works everywhere', action: 'show-shortcuts' },
    { keys: m('K'), label: 'Command palette', group: 'General', where: `Outside the terminal; ${m('Shift+K')} works everywhere` },
    { keys: m(','), label: 'Open Settings', group: 'General', action: 'open-settings' },
    { keys: m('Shift+J'), label: 'Open or close Jarvis', group: 'General' },
    { keys: m('Shift+M'), label: 'Switch mode (Ops, Code, Office)', group: 'General', action: 'cycle-mode' },
    { keys: m('Shift+H'), label: 'Search conversations', group: 'General', action: 'search-conversations' },
    { keys: m('Shift+R'), label: 'Cost report', group: 'General', action: 'show-costs' },

    { keys: m('Shift+N'), label: 'New session', group: 'Sessions and tabs' },
    { keys: m('Shift+T'), label: 'New worktree', group: 'Sessions and tabs', where: 'Code mode', action: 'new-worktree' },
    { keys: m('Shift+W'), label: 'Close the active tab', group: 'Sessions and tabs', where: `${m('W')} outside the terminal` },
    { keys: 'Ctrl+Tab / Ctrl+Shift+Tab', label: 'Next / previous tab', group: 'Sessions and tabs' },
    { keys: m('Shift+Down / Up'), label: 'Next / previous session that needs you', group: 'Sessions and tabs' },
    { keys: m('Shift+S'), label: 'Sleep the active session', group: 'Sessions and tabs', action: 'sleep-session' },
    { keys: m('Shift+Y'), label: 'Wake or reopen the active session', group: 'Sessions and tabs', action: 'wake-session' },
    { keys: 'F2', label: 'Rename the selected session or group', group: 'Sessions and tabs', where: 'Sidebar' },

    { keys: m('B'), label: 'Show or hide the sidebar', group: 'Views and panels', action: 'toggle-sidebar' },
    { keys: m('Shift+E'), label: 'Show or hide Notes / side panel', group: 'Views and panels', action: 'toggle-notes' },
    { keys: m('Shift+U'), label: 'Hub board', group: 'Views and panels', action: 'toggle-hub' },
    { keys: m('Shift+G'), label: 'Grid view', group: 'Views and panels', action: 'toggle-grid' },
    { keys: m('Shift+O'), label: 'Preview a file', group: 'Views and panels', where: 'A session on screen', action: 'preview-file' },

    { keys: m('Shift+F'), label: 'Find in the terminal', group: 'Terminal' },
    { keys: m('Shift+I'), label: 'Import a file into the prompt', group: 'Terminal', action: 'import-file' },
    { keys: `${m('=')} / ${m('-')} / ${m('0')}`, label: 'Zoom the terminal in / out / reset', group: 'Terminal' },
    { keys: mod === 'Cmd' ? 'Cmd+C / Cmd+V' : 'Ctrl+C / Ctrl+V', label: 'Copy (with a selection) / paste', group: 'Terminal' },

    { keys: m('E'), label: 'Search the sidebar', group: 'Sidebar', action: 'focus-sidebar-search' },
    { keys: 'Up / Down, Enter, Delete', label: 'Move, open, remove', group: 'Sidebar', where: 'Sidebar focused' },
    { keys: `${m('click')} / Shift+click`, label: 'Select several sessions', group: 'Sidebar' },
    { keys: 'Esc', label: 'Clear the selection', group: 'Sidebar' }
  ]
}

/** Rows whose keys, label, group or place contain every word of the query (case-insensitive). */
export function filterShortcuts(entries: readonly ShortcutEntry[], query: string): readonly ShortcutEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter((word) => word.length > 0)
  if (words.length === 0) return entries
  return entries.filter((entry) => {
    const text = `${entry.keys} ${entry.label} ${entry.group} ${entry.where ?? ''}`.toLowerCase()
    return words.every((word) => text.includes(word))
  })
}
