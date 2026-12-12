import { describe, expect, it } from 'vitest'
import { BRIEF_LESSONS_MAX, lessonsForBrief } from './officeSimilar'
import { spendByRole } from './officeBudget'

describe('lessonsForBrief (D144)', () => {
  const task = { title: 'Dark mode toggle', description: 'Follow the system theme in settings.' }

  it('keeps lessons of the task repos (or general) that share a word with it, oldest first', () => {
    const lessons = [
      '2026-11-01 [shop] the theme lives in tokens.css',
      '2026-11-02 [blog] theme colours come from the CMS',
      '2026-11-03 [general] settings screens need an Esc close',
      '2026-11-04 [shop] invoices need a totals row'
    ]
    expect(lessonsForBrief(lessons, task, ['shop'])).toEqual([
      '2026-11-01 [shop] the theme lives in tokens.css',
      '2026-11-03 [general] settings screens need an Esc close'
    ])
    // A task with no repo reads every repo's lessons (the word rule still applies).
    expect(lessonsForBrief(lessons, task, [])).toHaveLength(3)
  })

  it('keeps the newest ones when more match, at most 8', () => {
    const lessons = Array.from({ length: 12 }, (_, index) => `2026-11-01 [general] theme note ${String(index)}`)
    const picked = lessonsForBrief(lessons, task, [])
    expect(picked).toHaveLength(BRIEF_LESSONS_MAX)
    expect(picked[0]).toContain('theme note 4')
    expect(picked.at(-1)).toContain('theme note 11')
  })

  it('reads a hand-written line without a repo tag as general, and an empty task gets none', () => {
    expect(lessonsForBrief(['the theme switch needs a test'], task, ['shop'])).toHaveLength(1)
    expect(lessonsForBrief(['the theme switch'], { title: '', description: '' }, [])).toEqual([])
  })
})

describe('spendByRole (D144)', () => {
  const turns: Record<string, { startedAt: number; costUsd: number | null }[]> = {
    pm: [{ startedAt: 1_000, costUsd: 0.5 }, { startedAt: 10, costUsd: 9 }],
    dev1: [{ startedAt: 2_000, costUsd: 0.25 }],
    dev2: [{ startedAt: 3_000, costUsd: 0.5 }, { startedAt: 3_500, costUsd: null }],
    shell: [{ startedAt: 2_000, costUsd: 5 }]
  }
  it('sums today per Office role, largest first, skipping other sessions and earlier days', () => {
    const sessions = [
      { id: 'pm', officeRole: 'pm' },
      { id: 'dev1', officeRole: 'developer' },
      { id: 'dev2', officeRole: 'developer' },
      { id: 'shell' }
    ]
    expect(spendByRole(sessions, (id) => turns[id] ?? [], 500, 5_000)).toEqual([
      { role: 'developer', costUsd: 0.75 },
      { role: 'pm', costUsd: 0.5 }
    ])
  })
})
