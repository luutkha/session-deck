// Office task parsing: the stored task file read back into safe tasks (D101-D106).
// A broken entry is dropped alone; the rest of the file stays usable.

import { describe, expect, it } from 'vitest'
import { parseTasks } from './parseTask'
import {
  TASK_CONSULTED_MAX,
  TASK_DEPENDS_MAX,
  TASK_DESCRIPTION_MAX,
  TASK_EVENTS_MAX,
  TASK_EVENT_TEXT_MAX,
  TASK_ID_MAX,
  TASK_ISSUE_URL_MAX,
  TASK_NOTE_MAX,
  TASK_NOTES_MAX,
  TASK_PLAN_TEXT_MAX,
  TASK_REPO_IDS_MAX,
  TASK_TEST_SUMMARY_MAX,
  TASK_TITLE_MAX,
  TASKS_MAX
} from './limits'
import { file, task } from './testHelpers'

describe('parseTasks', () => {
  it('returns [] for anything that is not the stored shape', () => {
    for (const raw of [null, undefined, 42, 'no', [], {}, { version: 2, tasks: [] }, { version: 1 }, { version: 1, tasks: {} }]) {
      expect(parseTasks(raw)).toEqual([])
    }
  })

  it('keeps valid entries and drops each invalid one', () => {
    const valid = task()
    const assigned = task({ id: 't2', status: 'assigned', developerSession: 'dev-1', notes: ['picked up'] })
    const invalid: unknown[] = [
      null,
      'entry',
      [],
      { ...task({ id: 'x1' }), id: '   ' },
      { ...task({ id: 'x2' }), id: 42 },
      { ...task({ id: 'x3' }), title: '   ' },
      { ...task({ id: 'x4' }), title: 7 },
      { ...task({ id: 'x5' }), description: 7 },
      { ...task({ id: 'x6' }), status: 'blocked' },
      { ...task({ id: 'x7' }), createdAt: 'yesterday' },
      { ...task({ id: 'x8' }), createdAt: Number.POSITIVE_INFINITY },
      { ...task({ id: 'x9' }), developerSession: 42 },
      { ...task({ id: 'x10' }), notes: 'log' },
      { ...task({ id: 'x11' }), notes: [1] }
    ]
    expect(parseTasks(file([...invalid, valid, assigned]))).toEqual([valid, assigned])
  })

  it('trims and truncates stored strings and keeps the newest notes', () => {
    const manyNotes = Array.from({ length: TASK_NOTES_MAX + 2 }, (_, index) => `  note ${index}  `)
    const parsed = parseTasks(
      file([
        {
          id: '  t1  ',
          title: `  ${'t'.repeat(TASK_TITLE_MAX + 10)}  `,
          description: `  ${'d'.repeat(TASK_DESCRIPTION_MAX + 10)}  `,
          status: 'in-progress',
          developerSession: '  dev-1  ',
          notes: [...manyNotes, '   ', `  ${'n'.repeat(TASK_NOTE_MAX + 10)}  `],
          createdAt: 3,
          updatedAt: 4
        }
      ])
    )

    expect(parsed).toHaveLength(1)
    const [stored] = parsed
    expect(stored).toMatchObject({ id: 't1', status: 'in-progress', developerSession: 'dev-1', createdAt: 3, updatedAt: 4 })
    expect(stored.title).toHaveLength(TASK_TITLE_MAX)
    expect(stored.title.startsWith('t')).toBe(true)
    expect(stored.description).toHaveLength(TASK_DESCRIPTION_MAX)
    expect(stored.description.startsWith('d')).toBe(true)
    expect(stored.notes).toHaveLength(TASK_NOTES_MAX)
    expect(stored.notes[0]).toBe('note 3')
    expect(stored.notes[stored.notes.length - 1]).toHaveLength(TASK_NOTE_MAX)
  })

  it('falls back to createdAt when updatedAt is missing or broken, and omits an empty developer', () => {
    const [parsed] = parseTasks(file([{ ...task(), updatedAt: 'later', developerSession: '   ', notes: undefined }]))
    expect(parsed).toEqual({ ...task(), updatedAt: 1 })
  })

  it('reads an old entry without origin as the person’s own task', () => {
    const [parsed] = parseTasks(
      file([{ id: 't1', title: 'old', description: '', status: 'planning', createdAt: 1 }])
    )
    expect(parsed).toEqual({ ...task({ title: 'old', description: '' }), updatedAt: 1 })
  })

  it('keeps the D102 fields, and drops a broken optional field instead of the task', () => {
    const [parsed] = parseTasks(
      file([
        {
          ...task({ id: 't1', status: 'pending-question' }),
          origin: 'techlead',
          parentId: ' t0 ',
          repoId: `  ${'r'.repeat(TASK_ID_MAX + 5)}  `,
          heldFrom: 'in-progress',
          lastStep: { sessionId: ' dev-1 ', label: ' Brief ', prompt: ' do it ', at: 5 },
          report: { summary: '  shipped  ', at: 6, read: true }
        }
      ])
    )
    expect(parsed).toMatchObject({
      origin: 'techlead',
      parentId: 't0',
      heldFrom: 'in-progress',
      lastStep: { sessionId: 'dev-1', label: 'Brief', prompt: ' do it ', at: 5 },
      report: { summary: 'shipped', at: 6, read: true }
    })
    expect(parsed.repoId).toHaveLength(TASK_ID_MAX)

    const [broken] = parseTasks(
      file([
        {
          ...task(),
          origin: 'ceo',
          repoId: 42,
          heldFrom: 'pending-question',
          lastStep: { sessionId: 'dev-1' },
          report: { summary: '   ', at: 6, read: true }
        }
      ])
    )
    expect(broken).toEqual(task())
  })

  it('keeps the D103 advisers and Tester verdict, dropping broken values instead of the task', () => {
    const many = Array.from({ length: TASK_CONSULTED_MAX + 5 }, (_, index) => `custom-a${index}`)
    const [parsed] = parseTasks(
      file([
        {
          ...task(),
          consulted: [' ba ', 'ba', 'developer', 'nope', 'tester', ...many],
          test: { verdict: 'fail', summary: `  ${'t'.repeat(TASK_TEST_SUMMARY_MAX + 20)}  `, at: 9 }
        }
      ])
    )
    expect(parsed.consulted).toHaveLength(TASK_CONSULTED_MAX)
    expect(parsed.consulted?.slice(0, 2)).toEqual(['ba', 'tester'])
    expect(parsed.consulted).not.toContain('developer')
    expect(parsed.consulted).not.toContain('nope')
    expect(parsed.test).toMatchObject({ verdict: 'fail', at: 9 })
    expect(parsed.test?.summary).toHaveLength(TASK_TEST_SUMMARY_MAX)

    const [broken, second, third] = parseTasks(
      file([
        {
          ...task(),
          consulted: ['developer', 'nope', 'ba', 'ba'],
          test: { verdict: 'maybe', summary: 'x', at: 1 }
        },
        { ...task({ id: 't2' }), consulted: 'ba', test: { verdict: 'pass', summary: '   ', at: 1 } },
        { ...task({ id: 't3' }), consulted: ['ba'], test: { verdict: 'pass', summary: 'ok', at: 'now' } }
      ])
    )
    expect(broken.consulted).toEqual(['ba'])
    expect(broken.test).toBeUndefined()
    expect(second).toEqual(task({ id: 't2' }))
    expect(third).toEqual(task({ id: 't3', consulted: ['ba'] }))
  })

  it('D104: parses the timeline, the dependencies, the plan and the landing record, dropping broken ones', () => {
    const [parsed, broken, third] = parseTasks(
      file([
        {
          ...task({ id: 't1' }),
          events: [
            { at: 2, text: '  Started  ' },
            { at: 'now', text: 'bad time' },
            { at: 3, text: '   ' },
            { at: 4, text: 7 },
            null,
            { at: 5, text: 'x'.repeat(TASK_EVENT_TEXT_MAX + 5) }
          ],
          dependsOn: [' t0 ', 't0', 't1', '', 3, ...Array.from({ length: TASK_DEPENDS_MAX + 5 }, (_, index) => `d${index}`)],
          plan: {
            text: `  ${'p'.repeat(TASK_PLAN_TEXT_MAX + 10)}  `,
            at: 1,
            status: 'changes-requested',
            feedback: '  split it  '
          },
          landed: { at: 6, message: '  Merged office-ada into main.  ' }
        },
        { ...task({ id: 't2' }), plan: { text: '', at: 1, status: 'waiting' }, landed: { at: 6, message: '   ' } },
        { ...task({ id: 't3' }), plan: { text: 'x', at: 1, status: 'done' }, landed: { at: 'now', message: 'x' } }
      ])
    )

    expect(parsed.events).toEqual([{ at: 2, text: 'Started' }, { at: 5, text: 'x'.repeat(TASK_EVENT_TEXT_MAX) }])
    expect(parsed.dependsOn).toHaveLength(TASK_DEPENDS_MAX)
    expect(parsed.dependsOn?.slice(0, 2)).toEqual(['t0', 'd0'])
    expect(parsed.dependsOn).not.toContain('t1')
    expect(parsed.plan?.text).toHaveLength(TASK_PLAN_TEXT_MAX)
    expect(parsed.plan).toMatchObject({ at: 1, status: 'changes-requested', feedback: 'split it' })
    expect(parsed.landed).toEqual({ at: 6, message: 'Merged office-ada into main.' })

    // A broken optional field is dropped; the task itself stays.
    expect(broken).toEqual(task({ id: 't2' }))
    expect(third).toEqual(task({ id: 't3' }))
  })

  it('D104: keeps the newest TASK_EVENTS_MAX timeline lines and no events field when there are none', () => {
    const many = Array.from({ length: TASK_EVENTS_MAX + 5 }, (_, index) => ({ at: index, text: `event ${index}` }))
    const [parsed, none] = parseTasks(file([{ ...task(), events: many }, { ...task({ id: 't2' }), events: [] }]))
    expect(parsed.events).toHaveLength(TASK_EVENTS_MAX)
    expect(parsed.events?.[0]).toEqual({ at: 5, text: 'event 5' })
    expect(parsed.events?.[TASK_EVENTS_MAX - 1]).toEqual({ at: TASK_EVENTS_MAX + 4, text: `event ${TASK_EVENTS_MAX + 4}` })
    expect(none.events).toBeUndefined()
  })

  it('D105: parses the pause, priority, issue, review mark, own cap and stale-test flag, dropping broken ones', () => {
    const [parsed] = parseTasks(
      file([
        {
          ...task({ id: 't1' }),
          paused: { reason: 'quota', at: 7 },
          priority: 3,
          issue: { number: 42, url: ' https://github.com/acme/app/issues/42 ' },
          reviewed: { at: 8 },
          budgetUsd: 2.5,
          testStale: true
        }
      ])
    )
    expect(parsed).toMatchObject({
      paused: { reason: 'quota', at: 7 },
      priority: 3,
      issue: { number: 42, url: 'https://github.com/acme/app/issues/42' },
      reviewed: { at: 8 },
      budgetUsd: 2.5,
      testStale: true
    })

    const [broken] = parseTasks(
      file([
        {
          ...task(),
          paused: { reason: 'sleep', at: 1 },
          priority: 4,
          issue: { number: 0, url: 'ftp://example.com/1' },
          reviewed: { at: 'now' },
          budgetUsd: -1,
          // Only true is a stale test; anything else is not stored.
          testStale: 'yes'
        }
      ])
    )
    expect(broken).toEqual(task())

    // Each broken value is dropped on its own; the task and its valid neighbours stay.
    const [partial] = parseTasks(
      file([{ ...task(), paused: { reason: 'budget', at: 'soon' }, priority: 0, budgetUsd: 0, issue: { number: 7 } }])
    )
    expect(partial).toMatchObject({ priority: 0, budgetUsd: 0 })
    expect(partial.paused).toBeUndefined()
    expect(partial.issue).toBeUndefined()

    const longUrl = `https://example.com/${'x'.repeat(TASK_ISSUE_URL_MAX)}`
    const [tooLong] = parseTasks(file([{ ...task(), issue: { number: 7, url: longUrl } }]))
    expect(tooLong.issue).toBeUndefined()

    // A finished task is not paused, whatever an old file says.
    const [finished] = parseTasks(file([{ ...task({ status: 'done' }), paused: { reason: 'quota', at: 1 } }]))
    expect(finished.paused).toBeUndefined()
  })

  it('D106: parses the extra repos, deduplicated and capped, with repoId as the first', () => {
    const many = Array.from({ length: TASK_REPO_IDS_MAX + 3 }, (_, index) => `p${index}`)
    const [multi, single, plain] = parseTasks(
      file([
        { ...task({ id: 't1' }), repoId: 'stale', repoIds: [' r1 ', 'r2', 'r1', '', 3, ...many] },
        { ...task({ id: 't2' }), repoId: 'r9', repoIds: ['r9'] },
        { ...task({ id: 't3' }), repoId: 'r7' }
      ])
    )
    expect(multi.repoIds).toHaveLength(TASK_REPO_IDS_MAX)
    expect(multi.repoIds?.slice(0, 2)).toEqual(['r1', 'r2'])
    expect(multi.repoId).toBe('r1')
    // One repo needs no list: repoId already says it.
    expect(single.repoIds).toBeUndefined()
    expect(single.repoId).toBe('r9')
    expect(plain.repoId).toBe('r7')
    expect(plain.repoIds).toBeUndefined()
  })

  it('caps an oversized file at TASKS_MAX, dropping the oldest finished tasks and never an active one', () => {
    const tasks = [
      task({ id: 't0' }),
      task({ id: 't1', status: 'done' }),
      task({ id: 't2', status: 'cancelled' }),
      ...Array.from({ length: TASKS_MAX - 1 }, (_, index) => task({ id: `p${index}` }))
    ]
    const parsed = parseTasks(file(tasks))
    expect(parsed).toHaveLength(TASKS_MAX)
    expect(parsed[0].id).toBe('t0')
    expect(parsed.map((item) => item.id)).not.toContain('t1')
    expect(parsed.map((item) => item.id)).not.toContain('t2')
  })
})

