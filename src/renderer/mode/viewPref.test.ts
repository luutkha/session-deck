import { describe, expect, it } from 'vitest'
import { defaultViewFor, parseView, resolveStoredView } from './viewPref'

describe('parseView', () => {
  it('reads hub as the Hub board', () => {
    expect(parseView('hub')).toBe('hub')
  })

  it('reads terminal as the terminals', () => {
    expect(parseView('terminal')).toBe('terminal')
  })

  it('reads office as the Office screen (D101)', () => {
    expect(parseView('office')).toBe('office')
  })

  it('falls back to the terminals for a missing value', () => {
    expect(parseView(null)).toBe('terminal')
  })

  it('falls back to the terminals for garbage', () => {
    expect(parseView('HUB')).toBe('terminal')
    expect(parseView('{}')).toBe('terminal')
  })

  it('uses the fallback given by the caller when it knows its mode', () => {
    expect(parseView(null, 'office')).toBe('office')
    expect(parseView('nonsense', 'hub')).toBe('hub')
  })
})

describe('defaultViewFor', () => {
  it('opens Office mode on the Office screen when nothing is stored', () => {
    expect(defaultViewFor('office')).toBe('office')
  })

  it('never opens Ops or Code on the Office screen', () => {
    expect(defaultViewFor('ops')).toBe('terminal')
    expect(defaultViewFor('code')).toBe('terminal')
  })
})

describe('resolveStoredView', () => {
  it('shows the Office screen in Office mode by default', () => {
    expect(resolveStoredView(null, 'office')).toBe('office')
    expect(resolveStoredView('office', 'office')).toBe('office')
  })

  it('keeps a Hub or grid choice inside Office mode', () => {
    expect(resolveStoredView('hub', 'office')).toBe('hub')
    expect(resolveStoredView('grid', 'office')).toBe('grid')
  })

  it('drops an office value under the Ops or Code keys', () => {
    expect(resolveStoredView('office', 'ops')).toBe('terminal')
    expect(resolveStoredView('office', 'code')).toBe('terminal')
  })

  it('keeps the historical defaults of Ops and Code', () => {
    expect(resolveStoredView(null, 'ops')).toBe('terminal')
    expect(resolveStoredView(null, 'code')).toBe('terminal')
    expect(resolveStoredView('hub', 'code')).toBe('hub')
  })
})
