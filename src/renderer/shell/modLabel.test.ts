import { describe, expect, it } from 'vitest'
import { modChord, primaryModName } from './modLabel'

describe('modLabel (D127)', () => {
  it('uses Cmd on darwin and Ctrl elsewhere', () => {
    expect(primaryModName('darwin')).toBe('Cmd')
    expect(primaryModName('win32')).toBe('Ctrl')
    expect(primaryModName('linux')).toBe('Ctrl')
    expect(modChord('Shift+F', 'darwin')).toBe('Cmd+Shift+F')
    expect(modChord('Enter', 'win32')).toBe('Ctrl+Enter')
  })
})
