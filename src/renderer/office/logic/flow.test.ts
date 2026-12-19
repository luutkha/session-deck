// Office mode (D120): unit tests for the board header's flow helpers.

import { describe, expect, it } from 'vitest'
import {
  dayCapWarningText,
  developerSlotsText,
  formatAgo,
  landAllConfirmText,
  landAllGroups,
  restartPausedCount
} from './flow'
import { makeTask } from './testHelpers'

describe('formatAgo', () => {
  const now = 1_000_000_000

  it('reads a fresh or future timestamp as just now', () => {
    expect(formatAgo(now, now)).toBe('just now')
    expect(formatAgo(now, now - 59_000)).toBe('just now')
    expect(formatAgo(now, now + 5_000)).toBe('just now')
    expect(formatAgo(Number.NaN, now)).toBe('just now')
  })

  it('uses minutes under an hour', () => {
    expect(formatAgo(now, now - 60_000)).toBe('1 min ago')
    expect(formatAgo(now, now - 5 * 60_000)).toBe('5 min ago')
    expect(formatAgo(now, now - 59 * 60_000)).toBe('59 min ago')
  })

  it('uses hours under a day', () => {
    expect(formatAgo(now, now - 60 * 60_000)).toBe('1 h ago')
    expect(formatAgo(now, now - 2 * 60 * 60_000)).toBe('2 h ago')
    expect(formatAgo(now, now - 23 * 60 * 60_000)).toBe('23 h ago')
  })

  it('uses days from 24 hours on', () => {
    expect(formatAgo(now, now - 24 * 60 * 60_000)).toBe('1 d ago')
    expect(formatAgo(now, now - 3 * 24 * 60 * 60_000)).toBe('3 d ago')
  })
})

describe('D120: board header counts', () => {
  it('counts only live tasks paused by an app restart', () => {
    expect(
      restartPausedCount([
        makeTask({ status: 'in-progress', paused: { reason: 'restart', at: 1 } }),
        makeTask({ status: 'done', paused: { reason: 'restart', at: 1 } }),
        makeTask({ status: 'planning', paused: { reason: 'budget', at: 1 } }),
        makeTask({ status: 'assigned' })
      ])
    ).toBe(1)
  })

  it('groups needs-merge tasks by repo, named and alphabetically', () => {
    const groups = landAllGroups(
      [
        makeTask({ status: 'done', needsMerge: true, repoId: 'site' }),
        makeTask({ status: 'done', needsMerge: true, repoId: 'app' }),
        makeTask({ status: 'done', needsMerge: true, repoId: 'app' }),
        makeTask({ status: 'done', repoId: 'app' })
      ],
      { app: 'App', site: 'Site' }
    )
    expect(groups).toEqual([
      { repoId: 'app', name: 'App', count: 2 },
      { repoId: 'site', name: 'Site', count: 1 }
    ])
  })

  it('names the count and the land mode in the confirm', () => {
    expect(landAllConfirmText(2, 'merge')).toContain('2 tasks')
    expect(landAllConfirmText(2, 'merge')).toContain('merged into the base branch locally')
    expect(landAllConfirmText(1, 'pr')).toContain('1 task')
    expect(landAllConfirmText(1, 'pr')).toContain('pull requests')
  })

  it('shows developer slots only with a cap', () => {
    expect(developerSlotsText(undefined)).toBeNull()
    expect(developerSlotsText({ running: 1, max: 0, queued: 0 })).toBeNull()
    expect(developerSlotsText({ running: 2, max: 4, queued: 1 })).toBe('Developers 2/4 · 1 queued')
  })

  it('warns at 80% of the day cap and only with a cap', () => {
    expect(dayCapWarningText(9, undefined)).toBeNull()
    expect(dayCapWarningText(7.9, 10)).toBeNull()
    expect(dayCapWarningText(8, 10)).toContain('80% of today')
  })
})
