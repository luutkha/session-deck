// Office mode (D120): unit tests for the New task form's intent guess and acceptance criteria.

import { describe, expect, it } from 'vitest'
import { detectTaskIntent, parseAcceptance, validateAcceptance } from './intent'

describe('detectTaskIntent', () => {
  it('detects testing intent from common QA keywords', () => {
    const detected = detectTaskIntent('Please retest signup', 'Run qa regression for SHGHL-1 before release.')
    expect(detected.intent).toBe('test')
    expect(detected.confidence).toBe('high')
  })

  it('defaults to build when test keywords are absent', () => {
    const detected = detectTaskIntent('Build campaign settings page', 'Add filters and persist form values.')
    expect(detected.intent).toBe('build')
    expect(detected.confidence).toBe('low')
  })

  it('D120: a lone test, qa or verify word is only a low-confidence hint', () => {
    for (const text of ['Add a test for the form', 'Check qa notes', 'Verify the layout']) {
      const detected = detectTaskIntent(text, '')
      expect(detected.intent).toBe('test')
      expect(detected.confidence).toBe('low')
    }
  })

  it('D120: a testing phrase is high confidence', () => {
    for (const text of [
      'Test only the login page',
      'Testing only: signup',
      'QA only for this ticket',
      'Only test the checkout',
      'Just test the export',
      'Retest signup',
      'Run a regression test',
      'Verify ticket ABC-123',
      'Verify the fix'
    ]) {
      expect(detectTaskIntent(text, '').confidence).toBe('high')
    }
  })
})

describe('D120: acceptance criteria parsing', () => {
  it('trims, drops blank lines and keeps the order', () => {
    expect(parseAcceptance('  Login works  \n\n Errors show in red \r\n')).toEqual([
      'Login works',
      'Errors show in red'
    ])
  })

  it('accepts at most 20 criteria of 300 characters', () => {
    expect(validateAcceptance('')).toBeNull()
    expect(validateAcceptance(Array.from({ length: 20 }, (_, i) => `criterion ${String(i)}`).join('\n'))).toBeNull()
    expect(validateAcceptance(Array.from({ length: 21 }, (_, i) => `criterion ${String(i)}`).join('\n'))).toContain(
      '20 acceptance criteria'
    )
    expect(validateAcceptance('x'.repeat(301))).toContain('300 characters')
  })
})
