import { describe, expect, it } from 'vitest'
import {
  asAcceptance,
  asJiraTicketIds,
  asReleaseDays,
  asSubmitOptions,
  asTaskPriority,
  parseTaskTemplates,
  serializeTaskTemplates
} from './inputs'

describe('asSubmitOptions', () => {
  it('reads null as no options and keeps the backlog flag and priority', () => {
    expect(asSubmitOptions(null)).toEqual({})
    expect(asSubmitOptions(undefined)).toEqual({})
    expect(asSubmitOptions({ backlog: true, priority: 2 })).toEqual({ backlog: true, priority: 2 })
    expect(asSubmitOptions({ backlog: false })).toEqual({ backlog: false })
    expect(asSubmitOptions({ intent: 'test' })).toEqual({ intent: 'test' })
  })

  it('refuses a non-object, an unknown key, a non-boolean backlog and a bad priority', () => {
    expect(() => asSubmitOptions('backlog')).toThrow(/object/)
    expect(() => asSubmitOptions({ backlog: true, urgent: true })).toThrow(/Unknown task options: urgent/)
    expect(() => asSubmitOptions({ backlog: 'yes' })).toThrow(/backlog option/)
    expect(() => asSubmitOptions({ priority: 4 })).toThrow(/priority/)
    expect(() => asSubmitOptions({ intent: 'qa' })).toThrow(/intent/)
  })

  it('D106: accepts 1 to 10 repo ids, trimmed and deduplicated', () => {
    expect(asSubmitOptions({ repoIds: [' r1 ', 'r2', 'r1'] })).toEqual({ repoIds: ['r1', 'r2'] })
    expect(asSubmitOptions({ backlog: true, repoIds: ['r1'] })).toEqual({ backlog: true, repoIds: ['r1'] })
    const ten = Array.from({ length: 10 }, (_, index) => `r${index}`)
    expect(asSubmitOptions({ repoIds: ten }).repoIds).toEqual(ten)
  })

  it('D106: refuses a broken repo list', () => {
    expect(() => asSubmitOptions({ repoIds: 'r1' })).toThrow(/repos/)
    expect(() => asSubmitOptions({ repoIds: [] })).toThrow(/1 to 10/)
    expect(() =>
      asSubmitOptions({ repoIds: Array.from({ length: 11 }, (_, index) => `r${index}`) })
    ).toThrow(/1 to 10/)
    expect(() => asSubmitOptions({ repoIds: ['r1', '  '] })).toThrow(/repo id/)
    expect(() => asSubmitOptions({ repoIds: [42] })).toThrow(/repo id/)
    expect(() => asSubmitOptions({ repoIds: ['x'.repeat(101)] })).toThrow(/repo id/)
  })

  it('D119: takes a test ref as a short ref without whitespace', () => {
    expect(asSubmitOptions({ testRef: '  release/1.2  ' })).toEqual({ testRef: 'release/1.2' })
    expect(asSubmitOptions({ testRef: '  ' })).toEqual({})
    expect(asSubmitOptions({ testRef: 'a'.repeat(200) }).testRef).toHaveLength(200)
    expect(() => asSubmitOptions({ testRef: 42 })).toThrow(/test ref must be text/)
    expect(() => asSubmitOptions({ testRef: 'a'.repeat(201) })).toThrow(/200 characters/)
    expect(() => asSubmitOptions({ testRef: 'release 1' })).toThrow(/whitespace/)
  })
})

describe('asTaskPriority / asReleaseDays', () => {
  it('accepts 0..3 and whole days 1..365', () => {
    for (const value of [0, 1, 2, 3] as const) expect(asTaskPriority(value)).toBe(value)
    expect(asReleaseDays(1)).toBe(1)
    expect(asReleaseDays(365)).toBe(365)
  })

  it('refuses fractional, out-of-range and non-number values', () => {
    for (const value of [4, -1, 1.5, '2', null]) expect(() => asTaskPriority(value)).toThrow(/0, 1, 2 or 3/)
    for (const value of [0, 366, 2.5, '7']) expect(() => asReleaseDays(value)).toThrow(/1 to 365/)
  })
})

describe('D120 asAcceptance', () => {
  it('trims the criteria and drops the empty ones', () => {
    expect(asAcceptance(['  Login works  ', '', '   ', 'Errors are shown'])).toEqual(['Login works', 'Errors are shown'])
    expect(() => asAcceptance('nothing')).toThrow(/list of text/)
    expect(asAcceptance(null)).toBeUndefined()
    expect(asAcceptance(undefined)).toBeUndefined()
  })

  it('reads an all-empty list as no criteria and refuses a non-text entry', () => {
    expect(asAcceptance(['', '  '])).toBeUndefined()
    expect(asAcceptance([])).toBeUndefined()
    expect(() => asAcceptance(['ok', 42])).toThrow(/must be text/)
  })

  it('refuses too many criteria and one that is too long', () => {
    expect(asAcceptance(Array.from({ length: 20 }, (_, index) => `c${index}`))).toHaveLength(20)
    expect(() => asAcceptance(Array.from({ length: 21 }, (_, index) => `c${index}`))).toThrow(/at most 20/)
    expect(asAcceptance(['x'.repeat(300)])).toHaveLength(1)
    expect(() => asAcceptance(['x'.repeat(301)])).toThrow(/at most 300/)
  })
})

describe('D120 asJiraTicketIds', () => {
  it('keeps valid ticket keys, trimmed and deduplicated', () => {
    expect(asJiraTicketIds([' SHGHL-1 ', 'ABC-42', 'SHGHL-1'])).toEqual(['SHGHL-1', 'ABC-42'])
    expect(asJiraTicketIds(Array.from({ length: 50 }, (_, index) => `ABC-${index + 1}`))).toHaveLength(50)
  })

  it('refuses a bad id and more than 50 tickets', () => {
    expect(() => asJiraTicketIds(['not-a-ticket'])).toThrow(/ABC-123/)
    expect(() => asJiraTicketIds(['shghl-1'])).toThrow(/ABC-123/)
    expect(() => asJiraTicketIds([])).toThrow(/1 to 50/)
    expect(() => asJiraTicketIds(Array.from({ length: 51 }, (_, index) => `ABC-${index + 1}`))).toThrow(/1 to 50/)
  })
})

describe('parseTaskTemplates / serializeTaskTemplates', () => {
  const template = { id: 'tpl-1', title: 'Dark mode', description: 'Follow the system theme.', repoId: 'r1', priority: 2 as const }

  it('round-trips the templates and ends with a newline', () => {
    const text = serializeTaskTemplates([template])
    expect(text.endsWith('\n')).toBe(true)
    expect(parseTaskTemplates(JSON.parse(text))).toEqual([template])
  })

  it('drops a broken entry alone and keeps a template without repo or priority', () => {
    const parsed = parseTaskTemplates({
      version: 1,
      templates: [
        { id: 'ok', title: 'Plain', description: '' },
        { id: '', title: 'No id', description: '' },
        { id: 'no-title', title: '   ', description: '' },
        { id: 'no-body', title: 'T', description: 42 },
        { id: 'bad-priority', title: 'T', description: '', priority: 9 }
      ]
    })
    expect(parsed).toEqual([
      { id: 'ok', title: 'Plain', description: '' },
      { id: 'bad-priority', title: 'T', description: '' }
    ])
  })

  it('treats anything but the stored shape as no templates and keeps the newest 50', () => {
    expect(parseTaskTemplates(null)).toEqual([])
    expect(parseTaskTemplates({ version: 2, templates: [] })).toEqual([])
    expect(parseTaskTemplates({ version: 1, templates: {} })).toEqual([])
    const many = Array.from({ length: 60 }, (_, index) => ({ id: `t-${index}`, title: `T${index}`, description: '' }))
    const kept = parseTaskTemplates({ version: 1, templates: many })
    expect(kept).toHaveLength(50)
    expect(kept[0]?.id).toBe('t-10')
    expect(kept.at(-1)?.id).toBe('t-59')
  })
})
