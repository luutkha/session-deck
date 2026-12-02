// Office mode (D120): unit tests for the activity section's pure logic.
import { describe, expect, it } from 'vitest'
import type { OfficeActivityEntry } from '../../shared/officeTypes'
import { ACTIVITY_KIND_LABELS, activityCostTotal } from './officeActivityLogic'

function makeEntry(overrides: Partial<OfficeActivityEntry> = {}): OfficeActivityEntry {
  return {
    at: 1,
    taskId: 'task-1',
    actor: 'Ada',
    kind: 'tool',
    text: 'Read src/app.ts',
    ...overrides
  }
}

describe('activityCostTotal', () => {
  it('adds the turn costs only', () => {
    expect(
      activityCostTotal([
        makeEntry({ kind: 'turn', costUsd: 0.12 }),
        makeEntry({ kind: 'tool' }),
        makeEntry({ kind: 'turn', costUsd: 0.08 }),
        makeEntry({ kind: 'flow', costUsd: 9 })
      ])
    ).toBeCloseTo(0.2)
  })

  it('ignores a missing or unusable cost instead of producing NaN', () => {
    expect(activityCostTotal([makeEntry({ kind: 'turn' })])).toBe(0)
    expect(activityCostTotal([makeEntry({ kind: 'turn', costUsd: Number.NaN })])).toBe(0)
    expect(activityCostTotal([makeEntry({ kind: 'turn', costUsd: -1 })])).toBe(0)
  })

  it('is 0 for an empty log', () => {
    expect(activityCostTotal([])).toBe(0)
  })
})

describe('ACTIVITY_KIND_LABELS', () => {
  it('names every kind for the drawer', () => {
    expect(ACTIVITY_KIND_LABELS.tool).toBe('Tool')
    expect(ACTIVITY_KIND_LABELS.prompt).toBe('Prompt')
    expect(ACTIVITY_KIND_LABELS.answer).toBe('Answer')
    expect(ACTIVITY_KIND_LABELS.flow).toBe('Office')
    expect(ACTIVITY_KIND_LABELS.turn).toBe('Turn')
  })
})
