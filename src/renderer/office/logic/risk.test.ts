// Office mode (D122): unit tests for the extra risky paths.

import { describe, expect, it } from 'vitest'
import {
  OFFICE_RISK_PATTERN_MAX,
  OFFICE_RISK_PATTERNS_MAX,
  parseRiskPatterns,
  riskPatternsProblem
} from './risk'

describe('D122: extra risky paths', () => {
  it('reads one glob per line, trimmed, blanks dropped and duplicates collapsed', () => {
    expect(parseRiskPatterns('db/**\r\n\r\n  infra/**  \ndb/**\n')).toEqual(['db/**', 'infra/**'])
    expect(parseRiskPatterns('')).toEqual([])
  })

  it('accepts up to the limits and names the first one broken', () => {
    expect(riskPatternsProblem('a/**\nb/**')).toBeNull()
    const thirty = Array.from({ length: OFFICE_RISK_PATTERNS_MAX }, (_value, index) => `p${String(index)}/**`)
    expect(riskPatternsProblem(thirty.join('\n'))).toBeNull()
    expect(riskPatternsProblem([...thirty, 'one-too-many/**'].join('\n'))).toContain(
      `${String(OFFICE_RISK_PATTERNS_MAX)} extra paths`
    )
    expect(riskPatternsProblem('x'.repeat(OFFICE_RISK_PATTERN_MAX + 1))).toContain(
      `${String(OFFICE_RISK_PATTERN_MAX)} characters`
    )
  })
})
