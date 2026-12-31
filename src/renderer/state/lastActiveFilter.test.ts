import { describe, expect, it } from 'vitest'
import type { Session } from '../../shared/types'
import { activeWithin, filterSectionsByLastActive, isLastActiveWindow, lastActiveWindowLabel, lastActiveWindowMs } from './lastActiveFilter'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-12-31T12:00:00Z')
const s = (id: string, ago: number | null, createdAgo = 100 * DAY): Session =>
  ({ id, name: id, cwd: '/w', groupId: null, statusId: null, order: 0, createdAt: NOW - createdAgo, claudeArgs: [], ...(ago === null ? {} : { lastActiveAt: NOW - ago }) } as Session)

describe('last active filter (D154)', () => {
  it('maps each window to its span (a month is 30 days) and a label', () => {
    expect(lastActiveWindowMs('any')).toBeNull()
    expect(lastActiveWindowMs('1d')).toBe(DAY)
    expect(lastActiveWindowMs('3d')).toBe(3 * DAY)
    expect(lastActiveWindowMs('1w')).toBe(7 * DAY)
    expect(lastActiveWindowMs('1m')).toBe(30 * DAY)
    expect(lastActiveWindowLabel('1w')).toBe('Last week')
    expect(isLastActiveWindow('3d')).toBe(true)
    expect(isLastActiveWindow('2d')).toBe(false)
  })

  it('counts a session active inside the window, at the edge included; created time when never active', () => {
    expect(activeWithin(s('a', DAY - 1), '1d', NOW)).toBe(true)
    expect(activeWithin(s('a', DAY), '1d', NOW)).toBe(true)
    expect(activeWithin(s('a', DAY + 1), '1d', NOW)).toBe(false)
    expect(activeWithin(s('new', null, 2 * DAY), '3d', NOW)).toBe(true)
    expect(activeWithin(s('old', null, 40 * DAY), '1m', NOW)).toBe(false)
    expect(activeWithin(s('old', null, 400 * DAY), 'any', NOW)).toBe(true)
  })

  it('filters every section and keeps its other fields; any returns the same array', () => {
    const sections = [{ key: 'g1', sessions: [s('today', DAY / 2), s('lastweek', 6 * DAY), s('old', 60 * DAY)] }]
    expect(filterSectionsByLastActive(sections, 'any', NOW)).toBe(sections)
    const week = filterSectionsByLastActive(sections, '1w', NOW)
    expect(week[0].key).toBe('g1')
    expect(week[0].sessions.map((x) => x.id)).toEqual(['today', 'lastweek'])
    expect(filterSectionsByLastActive(sections, '1d', NOW)[0].sessions.map((x) => x.id)).toEqual(['today'])
  })
})
