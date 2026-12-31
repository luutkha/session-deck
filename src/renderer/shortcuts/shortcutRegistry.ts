// D151 (#30): the app's keyboard shortcuts in one place. Each command has two slots: "anywhere" (also inside the
// terminal) and "outside the terminal" (a key the terminal program needs, like Ctrl+K or Ctrl+W, only works outside
// it). Defaults depend on the system (Cmd on macOS, Ctrl elsewhere); the person's changes are kept per viewer
// (localStorage) and every window follows them. Terminal keys (copy, paste, zoom, find) are fixed and listed only.
import { rendererPlatform, type DesktopPlatform } from '../platform'

export interface ShortcutKeyLike {
  readonly key: string
  readonly ctrlKey: boolean
  readonly shiftKey: boolean
  readonly altKey: boolean
  readonly metaKey: boolean
  /** The physical key (KeyK, Digit1): letters and digits are read from it, because Option on macOS changes `key` (Option+P = "π"). */
  readonly code?: string
}

export type ShortcutId = 'palette' | 'newSession' | 'closeTab' | 'nextTab' | 'previousTab' | 'jarvis' | 'nextAttention' | 'previousAttention'

export interface ShortcutBindings {
  /** Works everywhere, the terminal included. null = none. */
  readonly anywhere: string | null
  /** Works only outside the terminal and text boxes. null = none. */
  readonly outsideTerminal: string | null
}

export interface ShortcutCommand {
  readonly id: ShortcutId
  readonly label: string
}

export const SHORTCUT_COMMANDS: readonly ShortcutCommand[] = [
  { id: 'palette', label: 'Open the command palette' },
  { id: 'newSession', label: 'New session' },
  { id: 'closeTab', label: 'Close the active tab' },
  { id: 'nextTab', label: 'Next tab' },
  { id: 'previousTab', label: 'Previous tab' },
  { id: 'jarvis', label: 'Show or hide Jarvis' },
  { id: 'nextAttention', label: 'Next session that needs you' },
  { id: 'previousAttention', label: 'Previous session that needs you' }
]

/** Keys of the terminal itself and of the system: shown read-only, never assignable. */
export const FIXED_KEYS: readonly (readonly [string, string])[] = [
  ['Copy (with a selection) / interrupt', 'Ctrl+C'],
  ['Copy', 'Ctrl+Shift+C'],
  ['Paste', 'Ctrl+V'],
  ['Find in the terminal', 'Ctrl+Shift+F'],
  ['Quick-prompt wheel (Settings, Quick prompts)', 'Hold G'],
  ['Terminal font bigger / smaller / reset', 'Ctrl+= / Ctrl+- / Ctrl+0'],
  ['Previous / next file in Changes', 'Alt+Up / Alt+Down']
]

const RESERVED_MAC = ['Cmd+C', 'Cmd+V', 'Cmd+X', 'Cmd+A', 'Cmd+Z', 'Cmd+Shift+Z', 'Cmd+Q', 'Cmd+H', 'Cmd+M', 'Cmd+Tab']
const RESERVED_OTHER = ['Ctrl+C', 'Ctrl+V', 'Ctrl+X', 'Ctrl+A', 'Ctrl+Z', 'Ctrl+Y', 'Alt+F4', 'Ctrl+Shift+C', 'Ctrl+Shift+V', 'Ctrl+Shift+F']

export function defaultBindings(platform: DesktopPlatform): Readonly<Record<ShortcutId, ShortcutBindings>> {
  const mod = platform === 'darwin' ? 'Cmd' : 'Ctrl'
  return {
    palette: { anywhere: `${mod}+Shift+K`, outsideTerminal: `${mod}+K` },
    newSession: { anywhere: `${mod}+Shift+N`, outsideTerminal: `${mod}+N` },
    closeTab: { anywhere: `${mod}+Shift+W`, outsideTerminal: `${mod}+W` },
    // Cmd+Tab belongs to macOS, so tabs cycle with Ctrl+Tab everywhere.
    nextTab: { anywhere: 'Ctrl+Tab', outsideTerminal: null },
    previousTab: { anywhere: 'Ctrl+Shift+Tab', outsideTerminal: null },
    jarvis: { anywhere: `${mod}+Shift+J`, outsideTerminal: null },
    nextAttention: { anywhere: `${mod}+Shift+ArrowDown`, outsideTerminal: null },
    previousAttention: { anywhere: `${mod}+Shift+ArrowUp`, outsideTerminal: null }
  }
}

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'OS', 'AltGraph', 'CapsLock'])

/** The key part of a combo: one letter or digit upper-cased, or the key name (Tab, ArrowDown, F5, =, ...). */
function keyName(key: string): string | null {
  if (key.length === 0 || MODIFIER_KEYS.has(key)) return null
  if (key === ' ') return 'Space'
  if (key === '+') return '='
  return key.length === 1 ? key.toUpperCase() : key
}

/** "Ctrl+Alt+Cmd+Shift+K" order (the order the defaults are written in); null for a lone modifier. */
export function comboFromEvent(event: ShortcutKeyLike): string | null {
  const physical = event.code === undefined ? null : /^Key([A-Z])$/.exec(event.code)?.[1] ?? /^Digit([0-9])$/.exec(event.code)?.[1] ?? null
  const name = MODIFIER_KEYS.has(event.key) ? null : physical ?? keyName(event.key)
  if (name === null) return null
  return [event.ctrlKey ? 'Ctrl' : null, event.altKey ? 'Alt' : null, event.metaKey ? 'Cmd' : null, event.shiftKey ? 'Shift' : null, name]
    .filter((p): p is string => p !== null)
    .join('+')
}

/** A combo needs a modifier other than Shift, or is a function key (a bare letter would break typing). */
export function isUsableCombo(combo: string): boolean {
  const parts = combo.split('+')
  const key = parts[parts.length - 1] ?? ''
  const mods = parts.slice(0, -1)
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(key)) return true
  return mods.some((m) => m === 'Ctrl' || m === 'Alt' || m === 'Cmd')
}

export function reservedCombos(platform: DesktopPlatform): readonly string[] {
  return platform === 'darwin' ? RESERVED_MAC : RESERVED_OTHER
}

export function matchesCombo(event: ShortcutKeyLike, combo: string | null): boolean {
  return combo !== null && comboFromEvent(event) === combo
}

/**
 * D125 + D153: the "outside the terminal" key of New session and Close tab. A Cmd combo also fires while the terminal
 * has the focus (Cmd keys never reach the terminal program on macOS, like Cmd+N / Cmd+W in Mac apps); a Ctrl combo
 * leaves the terminal its own key (Ctrl+N, Ctrl+W).
 */
export function matchesOutsideKey(event: ShortcutKeyLike, combo: string | null, terminalFocused: boolean): boolean {
  if (!matchesCombo(event, combo)) return false
  return !terminalFocused || (combo as string).split('+').includes('Cmd')
}

/** "Cmd+Shift+K" shown with the arrow names shortened. */
export function formatCombo(combo: string | null): string {
  if (combo === null) return '—'
  return combo.replace('ArrowDown', 'Down').replace('ArrowUp', 'Up').replace('ArrowLeft', 'Left').replace('ArrowRight', 'Right')
}

export type ShortcutOverrides = Partial<Record<ShortcutId, Partial<ShortcutBindings>>>

export const SHORTCUTS_KEY = 'sessiondeck.shortcuts.v1'

function isComboValue(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && value.length > 0 && value.length <= 40)
}

export function parseOverrides(raw: string | null): ShortcutOverrides {
  if (raw === null) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return {}
    const out: ShortcutOverrides = {}
    for (const command of SHORTCUT_COMMANDS) {
      const entry = (parsed as Record<string, unknown>)[command.id]
      if (typeof entry !== 'object' || entry === null) continue
      const slots: { anywhere?: string | null; outsideTerminal?: string | null } = {}
      for (const slot of ['anywhere', 'outsideTerminal'] as const) {
        const value = (entry as Record<string, unknown>)[slot]
        if (value !== undefined && isComboValue(value)) slots[slot] = value
      }
      if (Object.keys(slots).length > 0) out[command.id] = slots
    }
    return out
  } catch {
    return {}
  }
}

export function resolveBindings(platform: DesktopPlatform, overrides: ShortcutOverrides): Readonly<Record<ShortcutId, ShortcutBindings>> {
  const base = defaultBindings(platform)
  const out = { ...base }
  for (const command of SHORTCUT_COMMANDS) {
    const o = overrides[command.id]
    if (o !== undefined) out[command.id] = { ...base[command.id], ...o }
  }
  return out
}

/** Why a combo cannot go into this slot, or null when it can (another command, a reserved key, no modifier). */
export function comboProblem(
  combo: string,
  target: { readonly id: ShortcutId; readonly slot: keyof ShortcutBindings },
  bindings: Readonly<Record<ShortcutId, ShortcutBindings>>,
  platform: DesktopPlatform
): string | null {
  if (!isUsableCombo(combo)) return `${formatCombo(combo)} needs Ctrl, Alt${platform === 'darwin' ? ' or Cmd' : ''} (or use a function key).`
  if (reservedCombos(platform).includes(combo)) return `${formatCombo(combo)} is kept for copy, paste or the system.`
  for (const command of SHORTCUT_COMMANDS) {
    for (const slot of ['anywhere', 'outsideTerminal'] as const) {
      if (command.id === target.id && slot === target.slot) continue
      if (bindings[command.id][slot] === combo) return `${formatCombo(combo)} is already "${command.label}".`
    }
  }
  return null
}

// ---- the live bindings of this window (localStorage + other windows through the storage event)

let cache: { readonly platform: DesktopPlatform; readonly raw: string | null; readonly bindings: Readonly<Record<ShortcutId, ShortcutBindings>> } | null = null
const listeners = new Set<() => void>()

/** The last written value, used when storage is blocked or missing (this window keeps the change). */
let memoryRaw: string | null = null

function readRaw(): string | null {
  try {
    if (typeof localStorage === 'undefined') return memoryRaw
    return localStorage.getItem(SHORTCUTS_KEY)
  } catch {
    return memoryRaw
  }
}

export function currentBindings(platform: DesktopPlatform = rendererPlatform()): Readonly<Record<ShortcutId, ShortcutBindings>> {
  const raw = readRaw()
  if (cache === null || cache.raw !== raw || cache.platform !== platform) {
    cache = { platform, raw, bindings: resolveBindings(platform, parseOverrides(raw)) }
  }
  return cache.bindings
}

export function bindingsOf(id: ShortcutId): ShortcutBindings {
  return currentBindings()[id]
}

export function writeOverrides(overrides: ShortcutOverrides): void {
  memoryRaw = Object.keys(overrides).length === 0 ? null : JSON.stringify(overrides)
  try {
    if (Object.keys(overrides).length === 0) localStorage.removeItem(SHORTCUTS_KEY)
    else localStorage.setItem(SHORTCUTS_KEY, JSON.stringify(overrides))
  } catch {
    // Blocked storage: the change lasts for this window only.
  }
  cache = null
  for (const listener of [...listeners]) listener()
}

export function readOverrides(): ShortcutOverrides {
  return parseOverrides(readRaw())
}

export function subscribeShortcuts(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (event: StorageEvent): void => {
    if (event.key === SHORTCUTS_KEY) {
      cache = null
      listener()
    }
  }
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage)
  return (): void => {
    listeners.delete(listener)
    if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage)
  }
}

/** D151 (#30): the key is some command's "anywhere" shortcut (the terminal must not send it to the program). */
export function isAnywhereShortcut(event: ShortcutKeyLike): boolean {
  const combo = comboFromEvent(event)
  if (combo === null) return false
  const bindings = currentBindings()
  return SHORTCUT_COMMANDS.some((command) => bindings[command.id].anywhere === combo)
}

/** The common check of every window-level shortcut: anywhere, or outside the terminal and text boxes. */
export function shortcutFires(
  event: ShortcutKeyLike,
  bindings: ShortcutBindings,
  context: { readonly dialogOpen: boolean; readonly inputFocused: boolean; readonly terminalFocused?: boolean | undefined }
): boolean {
  if (context.dialogOpen) return false
  if (matchesCombo(event, bindings.anywhere)) return true
  return !context.inputFocused && context.terminalFocused !== true && matchesCombo(event, bindings.outsideTerminal)
}

/** D151 (#30): the key a hint shows for a command (its "anywhere" key, else the other); null = none set. */
export function hintCombo(id: ShortcutId): string | null {
  const b = bindingsOf(id)
  return b.anywhere ?? b.outsideTerminal
}
