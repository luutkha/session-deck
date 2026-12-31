import { describe, expect, it } from 'vitest'
import type { WorktreePr, WorktreePrStatus } from '../../../shared/types'
import { prLine, prPill } from './prStatusLogic'

const status = (pr: Partial<WorktreePr> | null): WorktreePrStatus => ({ worktreeId: 'w', checkedAt: 1, pr: pr === null ? null : { url: 'u', number: 12, state: 'open', checks: 'pass', checkedAt: 1, ...pr } })

describe('PR pill (D151)', () => {
  it('shows nothing without a PR', () => {
    expect(prPill(null)).toBeNull()
    expect(prPill(status(null))).toBeNull()
    expect(prLine(status(null))).toBeNull()
  })

  it('colours by CI state, and merged/closed win', () => {
    expect(prPill(status({}))?.tone).toBe('pass')
    expect(prPill(status({ checks: 'pending' }))?.tone).toBe('pending')
    expect(prPill(status({ checks: 'none' }))?.tone).toBe('neutral')
    expect(prPill(status({ state: 'merged', checks: 'fail' }))?.tone).toBe('merged')
    expect(prPill(status({ state: 'closed' }))?.tone).toBe('closed')
    const fail = prPill(status({ checks: 'fail', failing: ['lint', 'test'], title: 'Login', draft: true }))
    expect(fail).toEqual({ text: '#12', tone: 'fail', title: 'PR #12 · Login\nDraft · Checks failing: lint, test' })
  })

  it('the Changes line says the state in words', () => {
    expect(prLine(status({ checks: 'fail', failing: ['lint'] }))).toBe('PR #12 · Checks failing (lint)')
    expect(prLine(status({ draft: true, checks: 'pending' }))).toBe('PR #12 (draft) · Checks running')
    expect(prLine(status({ state: 'merged' }))).toBe('PR #12 · Merged')
  })
})
