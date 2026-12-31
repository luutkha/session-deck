import { describe, expect, it } from 'vitest'
import { expandPrompt, usedPlaceholders } from './quickPromptTemplate'

describe('quick prompt placeholders (D156)', () => {
  it('finds the known placeholders once each, in a fixed order; other braces are not placeholders', () => {
    expect(usedPlaceholders('{folder} {selection} {selection} {nope} {Session}')).toEqual(['selection', 'folder'])
    expect(usedPlaceholders('plain text')).toEqual([])
  })

  it('fills every occurrence, trimmed, and leaves unknown braces as typed', () => {
    expect(expandPrompt('A {selection} B {selection} {other}', { selection: '  x  ' })).toEqual({ ok: true, text: 'A x B x {other}' })
    expect(expandPrompt('no placeholders', {})).toEqual({ ok: true, text: 'no placeholders' })
  })

  it('refuses a used placeholder with no value or only blanks, naming it and what to do', () => {
    expect(expandPrompt('Explain {selection}', { selection: '   ' }, '"Explain"')).toEqual({ ok: false, reason: '"Explain" uses {selection}: select some text in the terminal first.' })
    expect(expandPrompt('{clipboard}', {})).toEqual({ ok: false, reason: 'This prompt uses {clipboard}: copy some text first.' })
  })

  it('refuses a result over the 4000-character prompt limit', () => {
    const result = expandPrompt('Look: {selection}', { selection: 'x'.repeat(4000) })
    expect(result.ok).toBe(false)
    expect(!result.ok && result.reason).toContain('too long once filled in (4006 characters, at most 4000)')
  })
})
