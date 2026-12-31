import { describe, expect, it } from 'vitest'
import { prChecksLabel, prChecksMark, prReviewLabel, prStateLabel, prStatusBadge, prStatusTitle, prTargetOf } from './prLink'
import type { NoteLinkStatus } from './prLink'

describe('prTargetOf', () => {
  it('recognises GitHub pull request URLs', () => {
    expect(prTargetOf('https://github.com/acme/app/pull/12')).toMatchObject({ provider: 'github', number: 12, label: 'PR #12' })
    expect(prTargetOf('https://www.github.com/acme/app/pull/12/files')).toMatchObject({ provider: 'github', number: 12 })
    expect(prTargetOf('https://github.com/acme/app/pull/12?w=1#checks')).toMatchObject({ provider: 'github', number: 12 })
  })

  it('recognises GitLab merge request URLs on gitlab.com and self-hosted hosts', () => {
    expect(prTargetOf('https://gitlab.com/acme/app/-/merge_requests/7')).toMatchObject({ provider: 'gitlab', number: 7, label: 'MR !7' })
    expect(prTargetOf('https://gitlab.acme.com/group/sub/app/-/merge_requests/42/diffs')).toMatchObject({ provider: 'gitlab', number: 42 })
  })

  it('ignores everything else', () => {
    expect(prTargetOf('https://github.com/acme/app/issues/12')).toBeNull()
    expect(prTargetOf('https://github.com/acme/app')).toBeNull()
    expect(prTargetOf('https://acme.atlassian.net/browse/JIRA-142')).toBeNull()
    expect(prTargetOf('https://github.com/acme/app/-/merge_requests/3')).toBeNull()
    expect(prTargetOf('src/app.ts:12')).toBeNull()
    expect(prTargetOf('')).toBeNull()
  })
})

describe('badge labels', () => {
  it('names states, checks and review', () => {
    expect(prStateLabel('open')).toBe('Open')
    expect(prStateLabel('draft')).toBe('Draft')
    expect(prStateLabel('merged')).toBe('Merged')
    expect(prStateLabel('closed')).toBe('Closed')
    expect(prChecksMark('passing')).toBe('✓')
    expect(prChecksMark('failing')).toBe('✗')
    expect(prChecksMark('pending')).toBe('…')
    expect(prChecksMark('none')).toBe('')
    expect(prChecksLabel('passing')).toBe('checks passing')
    expect(prChecksLabel('failing')).toBe('checks failing')
    expect(prChecksLabel('pending')).toBe('checks running')
    expect(prChecksLabel('none')).toBe('no checks')
    expect(prReviewLabel('approved')).toBe('approved')
    expect(prReviewLabel('changes')).toBe('changes requested')
    expect(prReviewLabel('required')).toBe('review required')
  })

  const status = (extra: Partial<NoteLinkStatus> = {}): NoteLinkStatus => ({
    url: 'https://github.com/acme/app/pull/12',
    ok: true,
    state: 'open',
    checks: 'passing',
    checkedAt: 1,
    ...extra
  })

  it('builds the chip badge text', () => {
    expect(prStatusBadge(status())).toBe('Open ✓')
    expect(prStatusBadge(status({ state: 'draft', checks: 'failing' }))).toBe('Draft ✗')
    expect(prStatusBadge(status({ state: 'merged', checks: 'none' }))).toBe('Merged')
    expect(prStatusBadge(status({ checks: 'pending' }))).toBe('Open …')
    expect(prStatusBadge(status({ ok: false, state: undefined }))).toBe('')
  })

  it('builds the tooltip title with state, checks, failing names and review', () => {
    expect(prStatusTitle(status({ review: 'approved' }))).toBe('PR #12: Open · checks passing · approved')
    expect(prStatusTitle(status({ checks: 'failing', failing: ['lint', 'test'] }))).toBe('PR #12: Open · checks failing (lint, test)')
    expect(prStatusTitle(status({ url: 'https://gitlab.com/acme/app/-/merge_requests/7', state: 'merged', checks: 'none' }))).toBe('MR !7: Merged · no checks')
    expect(prStatusTitle(status({ ok: false, state: undefined, reason: 'GitHub CLI (gh) is not installed.' }))).toBe('PR #12: status unavailable — GitHub CLI (gh) is not installed.')
  })
})
