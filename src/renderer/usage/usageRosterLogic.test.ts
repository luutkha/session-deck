import { describe, expect, it } from 'vitest'
import type { AccountUsage } from '../../shared/types'
import {
  compactSummary,
  nextResetAt,
  parseUsageRosterMode,
  rosterResetLabel,
  rosterUpdatedLabel,
  windowsOfAccount
} from './usageRosterLogic'

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

function account(partial: Partial<AccountUsage> = {}): AccountUsage {
  return {
    provider: 'claude',
    fiveHour: { usedPercentage: 40, resetsAt: 1_700_000_000 },
    sevenDay: { usedPercentage: 20, resetsAt: 1_700_500_000 },
    updatedAt: 1_699_000_000_000,
    ...partial
  }
}

describe('windowsOfAccount', () => {
  it('lists present windows in 5h → week → month order', () => {
    const rows = windowsOfAccount(
      account({
        provider: 'opencode-go',
        monthly: { usedPercentage: 5, resetsAt: null }
      })
    )
    expect(rows.map((row) => row.key)).toEqual(['fiveHour', 'sevenDay', 'monthly'])
    expect(rows[0]?.label).toBe('5h rolling')
  })

  it('skips null windows', () => {
    expect(
      windowsOfAccount(account({ fiveHour: null, sevenDay: null, monthly: null })).length
    ).toBe(0)
  })
})

describe('compactSummary', () => {
  it('picks the busiest window label and percent', () => {
    expect(compactSummary(account({ fiveHour: { usedPercentage: 10, resetsAt: null }, sevenDay: { usedPercentage: 88, resetsAt: null } }))).toBe(
      'Week 88%'
    )
  })

  it('is empty with no windows', () => {
    expect(compactSummary(account({ fiveHour: null, sevenDay: null }))).toBe('')
  })
})

describe('nextResetAt / rosterResetLabel', () => {
  it('returns the soonest finite reset', () => {
    expect(
      nextResetAt(
        account({
          fiveHour: { usedPercentage: 1, resetsAt: 200 },
          sevenDay: { usedPercentage: 1, resetsAt: 100 },
          monthly: { usedPercentage: 1, resetsAt: 300 }
        })
      )
    ).toBe(100)
  })

  it('formats reset countdown without the resets-in prefix', () => {
    const now = 1_000_000
    expect(rosterResetLabel(now, (now + 2 * HOUR + 10 * MINUTE) / SECOND)).toBe('2h 10m')
    expect(rosterResetLabel(now, now / SECOND)).toBe('now')
    expect(rosterResetLabel(now, null)).toBe('')
  })
})

describe('rosterUpdatedLabel', () => {
  it('prefixes the shared ago label', () => {
    const now = 1_000_000
    expect(rosterUpdatedLabel(now, now - 3 * MINUTE)).toBe('Updated 3m ago')
    expect(rosterUpdatedLabel(Number.NaN, now)).toBe('')
  })
})

describe('parseUsageRosterMode', () => {
  it('accepts verbose and compact', () => {
    expect(parseUsageRosterMode('verbose')).toBe('verbose')
    expect(parseUsageRosterMode('compact')).toBe('compact')
  })

  it('defaults unknown values to verbose', () => {
    expect(parseUsageRosterMode(null)).toBe('verbose')
    expect(parseUsageRosterMode('')).toBe('verbose')
    expect(parseUsageRosterMode('nope')).toBe('verbose')
  })
})
