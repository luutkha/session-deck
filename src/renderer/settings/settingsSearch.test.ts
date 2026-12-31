import { describe, expect, it } from 'vitest'
import { queryWords, rowsToShow, sectionMatches, textMatches } from './settingsSearch'

describe('settings search (D142)', () => {
  it('splits the query into lower-case words', () => {
    expect(queryWords('  Sleep  IDLE ')).toEqual(['sleep', 'idle'])
    expect(queryWords('')).toEqual([])
  })

  it('needs every word in the text', () => {
    expect(textMatches('Sleep idle sessions after 30 minutes', ['sleep', 'idle'])).toBe(true)
    expect(textMatches('Sleep idle sessions', ['sleep', 'quota'])).toBe(false)
    expect(textMatches('anything', [])).toBe(true)
  })

  it('shows the matching rows, or the whole section only when no row matches but the section does', () => {
    expect(rowsToShow([false, true, false], true)).toEqual([false, true, false])
    expect(rowsToShow([false, false], true)).toEqual([true, true])
    expect(rowsToShow([false, false], false)).toEqual([false, false])
  })

  it('matches a section by its name or keywords, never on an empty query', () => {
    expect(sectionMatches('quota', 'Quota', ['quota'])).toBe(true)
    expect(sectionMatches('quota', 'Quota', ['usage'])).toBe(true)
    expect(sectionMatches('diagnostics', 'Diagnostics', ['logs'])).toBe(true)
    expect(sectionMatches('sound', 'Sound', ['git'])).toBe(false)
    expect(sectionMatches('sound', 'Sound', [])).toBe(false)
  })
})
