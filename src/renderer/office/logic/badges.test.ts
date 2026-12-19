// Office mode (D104, D105, D119, D120, D143): unit tests for the task card's badges and the money format.

import { describe, expect, it } from 'vitest'
import {
  badgeAction,
  costText,
  formatCost,
  prBadge,
  prChecksLabel,
  taskBadges,
  todayCostText
} from './badges'
import { defaultRepoChoice } from './repos'
import { formatTime } from './timeline'
import { makeTask } from './testHelpers'

describe('taskBadges', () => {
  it('has no badge for a plain task', () => {
    expect(taskBadges(makeTask())).toEqual([])
  })

  it('shows the block count, the waiting plan, the landing and the cost in order', () => {
    const badges = taskBadges(
      makeTask({
        blockedBy: ['a', 'b'],
        plan: { text: 'Do it', at: 1, status: 'waiting' },
        landed: { at: 2, message: 'Merged.' },
        costUsd: 1.234
      })
    )
    expect(badges.map((badge) => badge.id)).toEqual(['blocked', 'plan', 'landed', 'cost'])
    expect(badges.find((badge) => badge.id === 'blocked')?.label).toBe('Blocked by 2')
    expect(badges.find((badge) => badge.id === 'plan')).toMatchObject({ label: 'Plan waiting', tone: 'amber' })
    expect(badges.find((badge) => badge.id === 'landed')).toMatchObject({ label: 'Landed', tone: 'done' })
    expect(badges.find((badge) => badge.id === 'cost')).toMatchObject({
      label: '$1.23',
      title: 'Developer turns on this task'
    })
  })

  it('keeps a zero cost (it is known) and skips an unusable one', () => {
    expect(taskBadges(makeTask({ costUsd: 0 })).map((badge) => badge.label)).toEqual(['$0.00'])
    expect(taskBadges(makeTask({ costUsd: Number.NaN }))).toEqual([])
  })

  it('marks the hold-without-questions badge as the release action', () => {
    const badges = taskBadges(makeTask({ holdWithoutQuestions: true }))
    expect(badges).toHaveLength(1)
    expect(badges[0]).toMatchObject({
      id: 'hold',
      label: 'No open questions: release the hold',
      actionable: true
    })
  })

  it('does not call an approved or changed plan "waiting"', () => {
    for (const status of ['approved', 'changes-requested'] as const) {
      expect(taskBadges(makeTask({ plan: { text: 'Plan', at: 1, status } }))).toEqual([])
    }
  })

  it('D105: names the pause reason', () => {
    expect(taskBadges(makeTask({ paused: { reason: 'restart', at: 1 } }))).toEqual([
      { id: 'paused', label: 'Paused: app restart', tone: 'amber' }
    ])
    expect(taskBadges(makeTask({ paused: { reason: 'quota', at: 1 } }))[0]?.label).toBe('Paused: quota limit')
    expect(taskBadges(makeTask({ paused: { reason: 'budget', at: 1 } }))[0]?.label).toBe('Paused: budget reached')
  })

  it('shows a stuck adviser badge with failure count and message', () => {
    const badges = taskBadges(makeTask({ stuck: { role: 'sa', message: 'timed out at 300 s', at: 1, count: 2 } }))
    expect(badges[0]).toMatchObject({
      id: 'stuck',
      label: 'Stuck: sa (2)',
      tone: 'amber',
      title: 'timed out at 300 s'
    })
  })

  it('says when the watchdog tries next, and "needs you" once it reached the person (D143)', () => {
    const at = new Date(2026, 11, 12, 14, 5).getTime()
    const next = taskBadges(makeTask({ stuck: { role: 'ba', message: 'No progress for 6m; nudged the owner', at: 1, count: 1 }, autoCheckAt: at }))
    expect(next[0]?.label).toBe('Stuck: ba (1) · next try 14:05')
    const left = taskBadges(makeTask({ stuck: { role: 'pm', message: 'No progress for 20m; left for the person', at: 1, count: 3 } }))
    expect(left[0]?.label).toBe('Stuck: needs you')
    expect(left[0]?.title).toContain('left for the person')
  })

  it('shows a Blocked badge from a BLOCKED: note when stuck is not set', () => {
    const badges = taskBadges(makeTask({ notes: ['Earlier note', 'BLOCKED: Nothing on staging.'] }))
    expect(badges[0]).toMatchObject({
      id: 'blocked-note',
      label: 'Blocked',
      tone: 'amber',
      title: 'BLOCKED: Nothing on staging.'
    })
  })

  it('does not duplicate Blocked when stuck is already set', () => {
    const badges = taskBadges(
      makeTask({
        notes: ['BLOCKED: Waiting on person.'],
        stuck: { role: 'tester', message: 'Waiting on person.', at: 1, count: 1 }
      })
    )
    expect(badges.map((badge) => badge.id)).toEqual(['stuck'])
  })

  it('shows the current owner after PM handoff', () => {
    expect(taskBadges(makeTask({ ownerRole: 'techlead' }))[0]).toMatchObject({
      id: 'owner',
      label: 'Owner: techlead',
      tone: 'muted'
    })
  })

  it('D105: shows a stale test, the review and the priority', () => {
    const badges = taskBadges(
      makeTask({ testStale: true, reviewed: { at: 1 }, priority: 2, costUsd: 0 })
    )
    expect(badges.map((badge) => badge.id)).toEqual(['stale', 'reviewed', 'priority', 'cost'])
    expect(badges.find((badge) => badge.id === 'stale')).toMatchObject({ label: 'Test again', tone: 'amber' })
    expect(badges.find((badge) => badge.id === 'reviewed')).toMatchObject({ label: 'Reviewed', tone: 'done' })
    expect(badges.find((badge) => badge.id === 'priority')).toMatchObject({ label: 'Normal', tone: 'muted' })
  })

  it('D105: gives a high priority an amber badge and hides priority 0', () => {
    expect(taskBadges(makeTask({ priority: 3 }))[0]).toMatchObject({ label: 'High', tone: 'amber' })
    expect(taskBadges(makeTask({ priority: 1 }))[0]).toMatchObject({ label: 'Low', tone: 'muted' })
    expect(taskBadges(makeTask({ priority: 0 }))).toEqual([])
  })

  it('D105: links the imported GitHub issue', () => {
    const badges = taskBadges(
      makeTask({ issue: { number: 42, url: 'https://github.com/acme/app/issues/42' } })
    )
    expect(badges).toEqual([
      {
        id: 'issue',
        label: '#42',
        tone: 'muted',
        title: 'https://github.com/acme/app/issues/42',
        href: 'https://github.com/acme/app/issues/42'
      }
    ])
  })

  it('D105: shows the cap beside the cost when the task has one', () => {
    expect(taskBadges(makeTask({ costUsd: 1.2, budgetCapUsd: 5 }))).toEqual([
      {
        id: 'cost',
        label: '$1.20 / $5.00',
        tone: 'muted',
        title: 'Developer turns on this task'
      }
    ])
    expect(taskBadges(makeTask({ costUsd: 1.2, budgetCapUsd: 0 }))[0]?.label).toBe('$1.20')
  })

  it('D119: shows the branch, tag or commit a test-only task tests', () => {
    expect(taskBadges(makeTask({ testRef: 'feature/login' }))).toEqual([
      {
        id: 'test-ref',
        label: 'Test: feature/login',
        tone: 'muted',
        title: 'Branch, tag or commit this task tests'
      }
    ])
    expect(taskBadges(makeTask({ testRef: '   ' }))).toEqual([])
  })

  it('D119: gives a done task that still needs a merge an amber, clickable badge', () => {
    const badges = taskBadges(makeTask({ status: 'done', needsMerge: true }))
    expect(badges).toHaveLength(1)
    expect(badges[0]).toEqual({
      id: 'needs-merge',
      label: 'Needs merge',
      tone: 'amber',
      title: 'The branch was not merged into its base yet',
      actionable: true
    })
    expect(taskBadges(makeTask({ status: 'done', needsMerge: false }))).toEqual([])
  })

  it('D119: maps an actionable badge to the action its click runs', () => {
    expect(badgeAction('needs-merge')).toBe('land')
    expect(badgeAction('hold')).toBe('release')
    expect(badgeAction('paused')).toBeNull()
    expect(badgeAction('landed')).toBeNull()
  })
})

describe('formatTime, formatCost and defaultRepoChoice', () => {
  it('formats a local time and blanks an unusable one', () => {
    expect(formatTime(Date.UTC(2026, 10, 29, 12, 5))).toMatch(/\d{1,2}:\d{2}/)
    expect(formatTime(Number.NaN)).toBe('')
  })

  it('formats money with two decimals', () => {
    expect(formatCost(0)).toBe('$0.00')
    expect(formatCost(1.2)).toBe('$1.20')
    expect(formatCost(12.345)).toBe('$12.35')
  })

  it('D105: adds the cap to the cost only when there is one', () => {
    expect(costText(1.2, 5)).toBe('$1.20 / $5.00')
    expect(costText(1.2, undefined)).toBe('$1.20')
    expect(costText(1.2, 0)).toBe('$1.20')
    expect(costText(0, Number.NaN)).toBe('$0.00')
  })

  it('D105: the header line shows the day cap only when one is set', () => {
    expect(todayCostText(3.5, 0)).toBe('Today $3.50')
    expect(todayCostText(3.5, 20)).toBe('Today $3.50 / $20.00')
  })

  it('starts with the first repository when there is at least one', () => {
    expect(defaultRepoChoice([])).toBeNull()
    expect(defaultRepoChoice([{ id: 'r1', name: 'One', path: 'C:\\one' }])).toBe('r1')
    expect(
      defaultRepoChoice([
        { id: 'r1', name: 'One', path: 'C:\\one' },
        { id: 'r2', name: 'Two', path: 'C:\\two' }
      ])
    ).toBe('r1')
  })
})

describe('D120: taskBadges for PR, queue, budget, review and acceptance', () => {
  it('shows the PR number, state and checks; failing checks are red and a merge is green', () => {
    const failing = prBadge({
      url: 'https://github.com/acme/app/pull/7',
      number: 7,
      state: 'open',
      checks: 'fail',
      failing: ['build', 'lint'],
      checkedAt: 1
    })
    expect(failing.label).toBe('PR #7 · open · checks failing')
    expect(failing.tone).toBe('danger')
    expect(failing.title).toContain('build, lint')

    expect(
      prBadge({ url: 'u', number: 8, state: 'merged', checks: 'pass', checkedAt: 1 }).tone
    ).toBe('done')
    expect(prChecksLabel('pending')).toBe('checks pending')
    expect(prChecksLabel('pass')).toBe('checks passing')
    expect(prChecksLabel('none')).toBeNull()
  })

  it('shows Queued, the 80% warning, a review verdict and the acceptance progress', () => {
    const task = makeTask({
      queuedDeveloper: { name: 'Ada', at: 1 },
      budgetWarn: true,
      review: { verdict: 'changes', summary: 'Needs work', at: 1, by: 'techlead' },
      test: {
        verdict: 'fail',
        summary: 'One failed',
        at: 1,
        criteria: [
          { index: 0, pass: true, note: '' },
          { index: 1, pass: false, note: 'Missing' },
          { index: 2, pass: true, note: '' },
          { index: 3, pass: false, note: 'Broken' }
        ]
      }
    })
    const badges = taskBadges(task)
    expect(badges.find((badge) => badge.id === 'queued')?.label).toBe('Queued')
    expect(badges.find((badge) => badge.id === 'budget-warn')).toMatchObject({
      label: '80% of budget',
      tone: 'amber'
    })
    expect(badges.find((badge) => badge.id === 'review-verdict')).toMatchObject({
      label: 'Changes requested',
      tone: 'amber'
    })
    expect(badges.find((badge) => badge.id === 'acceptance')?.label).toBe('2/4 criteria')
  })

  it('says Reviewed for an approving review', () => {
    const badge = taskBadges(
      makeTask({ review: { verdict: 'approve', summary: 'Looks good', at: 1, by: 'techlead' } })
    ).find((candidate) => candidate.id === 'review-verdict')
    expect(badge).toMatchObject({ label: 'Reviewed', tone: 'done' })
  })
})
