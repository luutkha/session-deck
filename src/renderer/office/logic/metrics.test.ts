// Office mode (D122): unit tests for the Metrics view's formatting.

import { describe, expect, it } from 'vitest'
import { METRIC_UNKNOWN, formatMinutes, formatPercent, formatUsd } from './metrics'

describe('D122: metrics formatting', () => {
  it('shows a share as a whole percent, and an unknown one as a dash', () => {
    expect(formatPercent(0)).toBe('0%')
    expect(formatPercent(0.726)).toBe('73%')
    expect(formatPercent(1)).toBe('100%')
    expect(formatPercent(undefined)).toBe(METRIC_UNKNOWN)
    expect(formatPercent(Number.NaN)).toBe(METRIC_UNKNOWN)
  })

  it('shows minutes under an hour, then hours and minutes', () => {
    expect(formatMinutes(0)).toBe('<1 min')
    expect(formatMinutes(0.4)).toBe('<1 min')
    expect(formatMinutes(12.4)).toBe('12 min')
    expect(formatMinutes(59.6)).toBe('1 h')
    expect(formatMinutes(90)).toBe('1 h 30 min')
    expect(formatMinutes(120)).toBe('2 h')
  })

  it('blanks an absent or unusable length', () => {
    expect(formatMinutes(undefined)).toBe(METRIC_UNKNOWN)
    expect(formatMinutes(-1)).toBe(METRIC_UNKNOWN)
    expect(formatMinutes(Number.NaN)).toBe(METRIC_UNKNOWN)
  })

  it('shows USD with two decimals, and an absent cost as a dash', () => {
    expect(formatUsd(0)).toBe('$0.00')
    expect(formatUsd(1.206)).toBe('$1.21')
    expect(formatUsd(undefined)).toBe(METRIC_UNKNOWN)
    expect(formatUsd(Number.NaN)).toBe(METRIC_UNKNOWN)
  })
})
