import { afterEach, describe, expect, it } from 'vitest'
import {
  comboFromEvent, comboProblem, currentBindings, defaultBindings, formatCombo, isUsableCombo, parseOverrides,
  resolveBindings, shortcutFires, writeOverrides
} from './shortcutRegistry'
import { decidePaletteShortcut } from '../palette/paletteShortcut'
import { decideTabShortcut } from '../shell/openTabsLogic'

const ev = (key: string, mods: Partial<{ ctrl: boolean; shift: boolean; alt: boolean; meta: boolean }> = {}) => ({
  key, ctrlKey: mods.ctrl === true, shiftKey: mods.shift === true, altKey: mods.alt === true, metaKey: mods.meta === true
})
const free = { dialogOpen: false, inputFocused: false, terminalFocused: false }

afterEach(() => writeOverrides({}))

describe('shortcut registry (D123 #30)', () => {
  it('turns a key press into a combo string in a fixed order', () => {
    expect(comboFromEvent(ev('K', { ctrl: true, shift: true }))).toBe('Ctrl+Shift+K')
    expect(comboFromEvent(ev('k', { meta: true }))).toBe('Cmd+K')
    expect(comboFromEvent(ev('ArrowDown', { ctrl: true, alt: true, shift: true, meta: true }))).toBe('Ctrl+Alt+Cmd+Shift+ArrowDown')
    expect(comboFromEvent(ev('Shift', { shift: true }))).toBeNull()
    expect(comboFromEvent(ev('+', { ctrl: true }))).toBe('Ctrl+=')
    expect(formatCombo('Cmd+Shift+ArrowUp')).toBe('Cmd+Shift+Up')
    expect(comboFromEvent(ev('K', { meta: true, shift: true }))).toBe('Cmd+Shift+K')
    // Option on macOS: key is "π" but the physical key is P.
    expect(comboFromEvent({ ...ev('π', { ctrl: true, alt: true }), code: 'KeyP' })).toBe('Ctrl+Alt+P')
    expect(comboFromEvent({ ...ev('!', { ctrl: true, shift: true }), code: 'Digit1' })).toBe('Ctrl+Shift+1')
  })

  it('defaults: Cmd on macOS, Ctrl elsewhere; tabs cycle with Ctrl+Tab on both', () => {
    expect(defaultBindings('darwin').palette).toEqual({ anywhere: 'Cmd+Shift+K', outsideTerminal: 'Cmd+K' })
    expect(defaultBindings('win32').palette).toEqual({ anywhere: 'Ctrl+Shift+K', outsideTerminal: 'Ctrl+K' })
    expect(defaultBindings('darwin').nextTab.anywhere).toBe('Ctrl+Tab')
  })

  it('a usable combo has Ctrl, Alt or Cmd (or is a function key)', () => {
    expect(isUsableCombo('Shift+K')).toBe(false)
    expect(isUsableCombo('K')).toBe(false)
    expect(isUsableCombo('F6')).toBe(true)
    expect(isUsableCombo('Alt+P')).toBe(true)
  })

  it('refuses a combo another command uses, a reserved one, or one without a modifier', () => {
    const b = defaultBindings('linux')
    expect(comboProblem('Ctrl+Shift+J', { id: 'palette', slot: 'anywhere' }, b, 'linux')).toBe('Ctrl+Shift+J is already "Show or hide Jarvis".')
    expect(comboProblem('Ctrl+C', { id: 'palette', slot: 'anywhere' }, b, 'linux')).toContain('kept for copy, paste or the system')
    expect(comboProblem('Cmd+Q', { id: 'palette', slot: 'anywhere' }, defaultBindings('darwin'), 'darwin')).toContain('kept for')
    expect(comboProblem('Shift+P', { id: 'palette', slot: 'anywhere' }, b, 'linux')).toContain('needs Ctrl, Alt')
    expect(comboProblem('Ctrl+Shift+K', { id: 'palette', slot: 'anywhere' }, b, 'linux')).toBeNull()
    expect(comboProblem('Ctrl+Alt+P', { id: 'palette', slot: 'anywhere' }, b, 'linux')).toBeNull()
  })

  it('reads overrides defensively and lays them over the defaults; null clears a slot', () => {
    expect(parseOverrides('not json')).toEqual({})
    expect(parseOverrides(JSON.stringify({ palette: { anywhere: 'Ctrl+Alt+P', outsideTerminal: 5 }, bogus: { anywhere: 'x' } }))).toEqual({ palette: { anywhere: 'Ctrl+Alt+P' } })
    const b = resolveBindings('linux', { palette: { outsideTerminal: null } })
    expect(b.palette).toEqual({ anywhere: 'Ctrl+Shift+K', outsideTerminal: null })
  })

  it('the live bindings follow a saved change, and the decisions use them', () => {
    expect(decidePaletteShortcut(ev('K', { ctrl: true, shift: true }), free)).toBe('open')
    writeOverrides({ palette: { anywhere: 'Ctrl+Alt+P', outsideTerminal: null } })
    expect(currentBindings('linux').palette.anywhere).toBe('Ctrl+Alt+P')
    expect(decidePaletteShortcut(ev('K', { ctrl: true, shift: true }), free)).toBeNull()
    expect(decidePaletteShortcut(ev('k', { ctrl: true }), free)).toBeNull()
    expect(decidePaletteShortcut(ev('p', { ctrl: true, alt: true }), { ...free, terminalFocused: true })).toBe('open')
    writeOverrides({ closeTab: { outsideTerminal: 'Ctrl+Alt+W' } })
    expect(decideTabShortcut(ev('w', { ctrl: true }), free)).toBeNull()
    expect(decideTabShortcut(ev('w', { ctrl: true, alt: true }), free)).toBe('close-active')
    expect(decideTabShortcut(ev('w', { ctrl: true, alt: true }), { ...free, terminalFocused: true })).toBeNull()
  })

  it('shortcutFires: anywhere wins; outside-terminal waits for the terminal and text boxes', () => {
    const b = { anywhere: 'Ctrl+Shift+K', outsideTerminal: 'Ctrl+K' }
    expect(shortcutFires(ev('k', { ctrl: true }), b, { ...free, terminalFocused: true })).toBe(false)
    expect(shortcutFires(ev('k', { ctrl: true }), b, free)).toBe(true)
    expect(shortcutFires(ev('K', { ctrl: true, shift: true }), b, { ...free, inputFocused: true })).toBe(true)
    expect(shortcutFires(ev('K', { ctrl: true, shift: true }), b, { ...free, dialogOpen: true })).toBe(false)
  })
})
