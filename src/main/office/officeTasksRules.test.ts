import { describe, expect, it } from 'vitest'
import type { OfficeFlowRoute } from '../../shared/officeTypes'
import type { OfficeTask, OfficeTaskStatus } from './officeContract'
import {
  activeTasks,
  addTask,
  blockedBy,
  isTaskStatus,
  parseTasks,
  patchTask,
  serializeTasks,
  TASK_DEPENDS_MAX,
  TASK_DESCRIPTION_MAX,
  TASK_CONSULTED_MAX,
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
} from './officeTasksRules'

function task(extra: Partial<OfficeTask> = {}): OfficeTask {
  return {
    id: 't1',
    title: 'task 1',
    description: 'do it',
    status: 'planning',
    notes: [],
    createdAt: 1,
    updatedAt: 1,
    origin: 'user',
    ...extra
  }
}

const file = (tasks: unknown[]): unknown => ({ version: 1, tasks })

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

describe('isTaskStatus', () => {
  it('accepts only the Office task statuses', () => {
    for (const status of ['backlog', 'planning', 'assigned', 'in-progress', 'pending-question', 'review', 'done', 'cancelled']) {
      expect(isTaskStatus(status)).toBe(true)
    }
    for (const value of ['blocked', 'DONE', '', null, 3, undefined]) {
      expect(isTaskStatus(value)).toBe(false)
    }
  })
})

describe('serializeTasks', () => {
  it('writes the versioned file with 2-space indent and a trailing newline', () => {
    const list = [task()]
    const text = serializeTasks(list)
    expect(text.endsWith('\n')).toBe(true)
    expect(text).toContain('\n  "version": 1')
    expect(JSON.parse(text)).toEqual({ version: 1, tasks: list })
    expect(parseTasks(JSON.parse(text))).toEqual(list)
  })
})

describe('addTask', () => {
  it('appends a normalised planning task and keeps the list', () => {
    const existing = [task()]
    const { list, task: added } = addTask(existing, { title: '  Build API  ', description: '  Do it  ' }, 't2', 99)

    expect(added).toEqual({
      id: 't2',
      title: 'Build API',
      description: 'Do it',
      status: 'planning',
      notes: [],
      createdAt: 99,
      updatedAt: 99,
      origin: 'techlead',
      events: [{ at: 99, text: 'Created' }]
    })
    expect(list).toEqual([existing[0], added])
    expect(existing).toHaveLength(1)
  })

  it('allows an empty description and truncates long fields', () => {
    const { task: added } = addTask(
      [],
      { title: 't'.repeat(TASK_TITLE_MAX + 3), description: `  ${'d'.repeat(TASK_DESCRIPTION_MAX + 3)}  ` },
      't1',
      0
    )
    expect(added.title).toHaveLength(TASK_TITLE_MAX)
    expect(added.description).toHaveLength(TASK_DESCRIPTION_MAX)

    const { task: empty } = addTask([], { title: 'only a title', description: '   ' }, 't2', 0)
    expect(empty.description).toBe('')
  })

  it('throws a plain error for a missing title', () => {
    expect(() => addTask([], { title: '   ', description: 'why?' }, 't1', 0)).toThrow('title')
    expect(() => addTask([], { title: 7 } as unknown as { title: string; description: string }, 't1', 0)).toThrow('title')
  })

  it('makes room by dropping the oldest finished task, not the oldest active one', () => {
    const list = Array.from({ length: TASKS_MAX }, (_, index) =>
      task({ id: `t${index}`, status: index === 5 ? 'done' : 'planning' })
    )
    const { list: next, task: added } = addTask(list, { title: 'new one', description: '' }, 'new', 5)

    expect(next).toHaveLength(TASKS_MAX)
    expect(next.map((item) => item.id)).not.toContain('t5')
    expect(next[0].id).toBe('t0')
    expect(next[next.length - 1]).toEqual(added)
  })

  it('refuses a new task when every task is active, without mutating the list', () => {
    const list = Array.from({ length: TASKS_MAX }, (_, index) => task({ id: `t${index}` }))
    expect(() => addTask(list, { title: 'one too many', description: '' }, 'new', 5)).toThrow('full')
    expect(list).toHaveLength(TASKS_MAX)
  })

  it('defaults the origin to techlead, and copies a parent and repo when given', () => {
    const { task: sub } = addTask(
      [],
      { title: 'sub', description: '', origin: 'techlead', parentId: ' t0 ', repoId: ' repo-1 ' },
      't1',
      0
    )
    expect(sub).toMatchObject({ origin: 'techlead', parentId: 't0', repoId: 'repo-1' })

    const { task: mine } = addTask([], { title: 'mine', description: '', origin: 'user' }, 't2', 0)
    expect(mine.origin).toBe('user')
    expect(mine.parentId).toBeUndefined()
    expect(mine.repoId).toBeUndefined()

    const { task: blank } = addTask([], { title: 'blank', description: '', parentId: '   ', repoId: '' }, 't3', 0)
    expect(blank.parentId).toBeUndefined()
    expect(blank.repoId).toBeUndefined()
  })

  it('D106: stores the repos a task spans and keeps the chosen repo first', () => {
    const { task: multi } = addTask([], { title: 'many', description: '', repoIds: [' r1 ', 'r2', 'r1'] }, 't1', 0)
    expect(multi.repoId).toBe('r1')
    expect(multi.repoIds).toEqual(['r1', 'r2'])

    // The person's repoId wins the first place, wherever it was in the list.
    const { task: chosen } = addTask(
      [],
      { title: 'chosen', description: '', repoId: ' r2 ', repoIds: ['r1', 'r2', 'r3'] },
      't2',
      0
    )
    expect(chosen.repoId).toBe('r2')
    expect(chosen.repoIds).toEqual(['r2', 'r1', 'r3'])

    // A repoId that is not in the list is still the one the task shows, and comes first.
    const { task: extra } = addTask([], { title: 'extra', description: '', repoId: 'r9', repoIds: ['r1', 'r2'] }, 't3', 0)
    expect(extra.repoId).toBe('r9')
    expect(extra.repoIds).toEqual(['r9', 'r1', 'r2'])

    const { task: single } = addTask([], { title: 'one', description: '', repoIds: [' r1 ', 'r1'] }, 't4', 0)
    expect(single.repoId).toBe('r1')
    expect(single.repoIds).toBeUndefined()

    const many = Array.from({ length: TASK_REPO_IDS_MAX }, (_, index) => `r${index}`)
    const { task: capped } = addTask([], { title: 'capped', description: '', repoId: 'first', repoIds: many }, 't5', 0)
    expect(capped.repoIds).toHaveLength(TASK_REPO_IDS_MAX)
    expect(capped.repoId).toBe('first')
    expect(capped.repoIds?.[0]).toBe('first')
  })

  it('D104: records who created the task and the dependencies it was given', () => {
    const { task: mine } = addTask([], { title: 'mine', description: '', origin: 'user' }, 't1', 5)
    expect(mine.events).toEqual([{ at: 5, text: 'Created by the user' }])

    const { task: lead } = addTask([], { title: 'lead', description: '' }, 't2', 6)
    expect(lead.events).toEqual([{ at: 6, text: 'Created' }])
    expect(lead.dependsOn).toBeUndefined()

    const many = Array.from({ length: TASK_DEPENDS_MAX + 5 }, (_, index) => `d${index}`)
    const { task: waiting } = addTask(
      [],
      { title: 'waiting', description: '', dependsOn: [' t0 ', 't0', '', 't1', ...many] },
      't3',
      7
    )
    expect(waiting.dependsOn).toHaveLength(TASK_DEPENDS_MAX)
    expect(waiting.dependsOn?.slice(0, 3)).toEqual(['t0', 't1', 'd0'])

    const { task: own } = addTask([], { title: 'own', description: '', dependsOn: ['own'] }, 'own', 8)
    expect(own.dependsOn).toBeUndefined()
  })

  it('D105: saves a backlog task with its priority and its imported issue', () => {
    const { task: saved } = addTask(
      [],
      {
        title: 'Later',
        description: 'not today',
        origin: 'user',
        backlog: true,
        priority: 2,
        issue: { number: 42, url: ' https://github.com/acme/app/issues/42 ' }
      },
      't1',
      9
    )
    expect(saved).toMatchObject({
      status: 'backlog',
      origin: 'user',
      priority: 2,
      issue: { number: 42, url: 'https://github.com/acme/app/issues/42' },
      events: [{ at: 9, text: 'Added to the backlog' }]
    })

    // 0 is a real priority (none), not a missing one.
    const { task: normal } = addTask([], { title: 'now', description: '', priority: 0 }, 't2', 10)
    expect(normal).toMatchObject({ status: 'planning', priority: 0 })
    expect(normal.issue).toBeUndefined()
    expect(normal.events).toEqual([{ at: 10, text: 'Created' }])
  })

  it('D105: refuses a broken priority or issue on create, without adding anything', () => {
    const list: readonly OfficeTask[] = []
    expect(() => addTask(list, { title: 'x', description: '', priority: 4 as never }, 't1', 0)).toThrow('priority')
    expect(() => addTask(list, { title: 'x', description: '', priority: 1.5 as never }, 't1', 0)).toThrow('priority')
    expect(() =>
      addTask(list, { title: 'x', description: '', issue: { number: 0, url: 'https://example.com/1' } }, 't1', 0)
    ).toThrow('issue')
    expect(() =>
      addTask(list, { title: 'x', description: '', issue: { number: 3, url: 'ftp://example.com/3' } }, 't1', 0)
    ).toThrow('issue')
    expect(() =>
      addTask(
        list,
        { title: 'x', description: '', issue: { number: 3, url: `https://e.com/${'x'.repeat(TASK_ISSUE_URL_MAX)}` } },
        't1',
        0
      )
    ).toThrow('issue')
    expect(list).toEqual([])
  })
})

describe('patchTask', () => {
  it('sets status, developer and appends a note with the new time', () => {
    const original = task()
    const { list, task: patched } = patchTask(
      [original],
      't1',
      { status: 'assigned', developerSession: '  dev-1  ', note: '  picked up  ' },
      42
    )

    expect(patched).toEqual({
      ...original,
      status: 'assigned',
      developerSession: 'dev-1',
      notes: ['picked up'],
      updatedAt: 42,
      events: [
        { at: 42, text: 'Status: planning → assigned' },
        { at: 42, text: 'picked up' }
      ]
    })
    expect(list).toEqual([patched])
    expect(original).toEqual(task())
  })

  it('keeps only the newest notes, truncating each one', () => {
    const notes = Array.from({ length: TASK_NOTES_MAX }, (_, index) => `note ${index}`)
    const { task: patched } = patchTask(
      [task({ notes })],
      't1',
      { note: `  ${'n'.repeat(TASK_NOTE_MAX + 10)}  ` },
      2
    )
    expect(patched.notes).toHaveLength(TASK_NOTES_MAX)
    expect(patched.notes[0]).toBe('note 1')
    expect(patched.notes[patched.notes.length - 1]).toHaveLength(TASK_NOTE_MAX)
  })

  it('ignores an empty note but still records the update', () => {
    const { task: patched } = patchTask([task({ notes: ['first'] })], 't1', { note: '   ' }, 7)
    expect(patched.notes).toEqual(['first'])
    expect(patched.updatedAt).toBe(7)
  })

  it('clears the developer session with a blank value and can set one alone', () => {
    const assigned = task({ developerSession: 'dev-1' })
    expect(patchTask([assigned], 't1', { developerSession: '   ' }, 2).task.developerSession).toBeUndefined()
    expect(patchTask([task()], 't1', { developerSession: 'dev-2' }, 2).task.developerSession).toBe('dev-2')
  })

  it('throws a plain error for an unknown id', () => {
    expect(() => patchTask([task()], 'nope', { note: 'why?' }, 0)).toThrow('No task with id nope')
  })

  it('validates the status', () => {
    const invalid = 'blocked' as unknown as OfficeTaskStatus
    expect(() => patchTask([task()], 't1', { status: invalid }, 0)).toThrow('Unknown task status blocked')
  })

  it('never reopens a finished task, but accepts the same status and a note', () => {
    const done = task({ id: 't1', status: 'done' })
    const cancelled = task({ id: 't2', status: 'cancelled' })
    const list = [done, cancelled]

    expect(() => patchTask(list, 't1', { status: 'planning' }, 2)).toThrow('cannot be reopened')
    expect(() => patchTask(list, 't2', { status: 'done' }, 2)).toThrow('cannot be reopened')

    const { task: stillDone } = patchTask(list, 't1', { status: 'done', note: ' shipped ' }, 3)
    expect(stillDone).toMatchObject({ status: 'done', notes: ['shipped'], updatedAt: 3 })
  })

  it('remembers the status a task was held from when it goes on hold', () => {
    const { task: held } = patchTask([task({ status: 'in-progress' })], 't1', { status: 'pending-question' }, 2)
    expect(held).toMatchObject({ status: 'pending-question', heldFrom: 'in-progress', updatedAt: 2 })

    const { task: explicit } = patchTask(
      [task({ status: 'in-progress' })],
      't1',
      { status: 'pending-question', heldFrom: 'assigned' },
      2
    )
    expect(explicit.heldFrom).toBe('assigned')

    const { task: kept } = patchTask(
      [task({ status: 'pending-question', heldFrom: 'review' })],
      't1',
      { status: 'pending-question' },
      3
    )
    expect(kept.heldFrom).toBe('review')

    const { task: restored } = patchTask(
      [task({ status: 'pending-question', heldFrom: 'review' })],
      't1',
      { status: 'review', heldFrom: null },
      3
    )
    expect(restored.status).toBe('review')
    expect(restored.heldFrom).toBeUndefined()
  })

  it('rejects an invalid hold status', () => {
    expect(() => patchTask([task()], 't1', { heldFrom: 'pending-question' }, 2)).toThrow('hold')
    expect(() => patchTask([task()], 't1', { heldFrom: 'blocked' as unknown as OfficeTaskStatus }, 2)).toThrow('hold')
  })

  it('records a last step and a report, and replaces or clears the repo', () => {
    const step = { sessionId: ' dev-1 ', label: ' Brief ', prompt: ' do it ', at: 5 }
    const { task: withStep } = patchTask([task({ origin: 'techlead', parentId: 't0' })], 't1', { lastStep: step }, 6)
    expect(withStep.lastStep).toEqual({ sessionId: 'dev-1', label: 'Brief', prompt: ' do it ', at: 5 })
    expect(withStep).toMatchObject({ origin: 'techlead', parentId: 't0' })
    expect(withStep.repoId).toBeUndefined()

    const { task: withReport } = patchTask(
      [withStep],
      't1',
      { report: { summary: ' done ', at: 7, read: false }, repoId: ' repo-1 ' },
      8
    )
    expect(withReport.report).toEqual({ summary: 'done', at: 7, read: false })
    expect(withReport.repoId).toBe('repo-1')
    expect(withReport.lastStep).toEqual(withStep.lastStep)

    expect(patchTask([withReport], 't1', { repoId: '   ' }, 9).task.repoId).toBeUndefined()
  })

  it('D106: a repoId patch changes the shown repo and leaves the repos the task spans alone', () => {
    const multi = task({ repoId: 'r1', repoIds: ['r1', 'r2'] })
    const { task: patched } = patchTask([multi], 't1', { repoId: '  r3  ' }, 2)
    expect(patched.repoId).toBe('r3')
    expect(patched.repoIds).toEqual(['r1', 'r2'])
  })

  it('throws for a broken step or report and keeps the task unchanged', () => {
    const list = [task()]
    expect(() =>
      patchTask(list, 't1', { lastStep: { sessionId: ' ', label: 'x', prompt: 'y', at: 1 } }, 2)
    ).toThrow('step')
    expect(() => patchTask(list, 't1', { report: { summary: '   ', at: 1, read: false } }, 2)).toThrow('report')
    expect(list).toEqual([task()])
  })

  it('appends a consulted adviser once, in order, and replaces the Tester verdict', () => {
    const { task: ba } = patchTask([task()], 't1', { consulted: 'ba' }, 2)
    expect(ba.consulted).toEqual(['ba'])

    const { task: again } = patchTask([ba], 't1', { consulted: 'ba' }, 3)
    expect(again.consulted).toEqual(['ba'])

    const { task: both } = patchTask([again], 't1', { consulted: 'tester' }, 4)
    expect(both.consulted).toEqual(['ba', 'tester'])

    const passed = patchTask([both], 't1', { test: { verdict: 'pass', summary: '  all green  ', at: 5 } }, 6).task
    expect(passed.test).toEqual({ verdict: 'pass', summary: 'all green', at: 5 })

    const failed = patchTask([passed], 't1', { test: { verdict: 'fail', summary: '  two red  ', at: 7 } }, 8).task
    expect(failed.test).toEqual({ verdict: 'fail', summary: 'two red', at: 7 })
    expect(failed.consulted).toEqual(['ba', 'tester'])
  })

  it('rejects an unknown consulted role or a broken test result', () => {
    const list = [task()]
    expect(() => patchTask(list, 't1', { consulted: 'developer' as never }, 2)).toThrow('adviser')
    expect(() =>
      patchTask(list, 't1', { test: { verdict: 'maybe', summary: 'x', at: 1 } as never }, 2)
    ).toThrow('test result')
    expect(list).toEqual([task()])
  })

  it('D104: adds a timeline line for each status change and each note, capped to the newest', () => {
    const created = task({ events: [{ at: 1, text: 'Created' }] })
    const { task: moved } = patchTask([created], 't1', { status: 'assigned', note: '  picked up  ' }, 2)
    expect(moved.events).toEqual([
      { at: 1, text: 'Created' },
      { at: 2, text: 'Status: planning → assigned' },
      { at: 2, text: 'picked up' }
    ])

    const { task: same } = patchTask([moved], 't1', { status: 'assigned' }, 3)
    expect(same.events).toHaveLength(3)

    const events = Array.from({ length: TASK_EVENTS_MAX }, (_, index) => ({ at: index, text: `event ${index}` }))
    const { task: capped } = patchTask([task({ events })], 't1', { note: 'latest' }, 500)
    expect(capped.events).toHaveLength(TASK_EVENTS_MAX)
    expect(capped.events?.[0]).toEqual({ at: 1, text: 'event 1' })
    expect(capped.events?.[TASK_EVENTS_MAX - 1]).toEqual({ at: 500, text: 'latest' })
  })

  it('D104: sets and validates the plan and the landing record', () => {
    const { task: planned } = patchTask([task()], 't1', { plan: { text: '  Step 1  ', at: 4, status: 'waiting' } }, 5)
    expect(planned.plan).toEqual({ text: 'Step 1', at: 4, status: 'waiting' })

    const { task: landed } = patchTask([planned], 't1', { landed: { at: 6, message: ' Merged. ' } }, 7)
    expect(landed.landed).toEqual({ at: 6, message: 'Merged.' })
    expect(landed.plan).toEqual(planned.plan)

    const list = [task()]
    expect(() => patchTask(list, 't1', { plan: { text: '   ', at: 1, status: 'waiting' } }, 2)).toThrow('plan')
    expect(() => patchTask(list, 't1', { landed: { at: 1, message: '' } }, 2)).toThrow('landing')
    expect(list).toEqual([task()])
  })

  it('D104: reopens a cancelled task to an active status, and never a done one', () => {
    const cancelled = task({ status: 'cancelled', events: [{ at: 1, text: 'Status: planning → cancelled' }] })
    const { task: reopened } = patchTask([cancelled], 't1', { status: 'planning', reopen: true }, 9)
    expect(reopened.status).toBe('planning')
    expect(reopened.events?.slice(-1)).toEqual([{ at: 9, text: 'Reopened: cancelled → planning' }])

    const done = task({ id: 't2', status: 'done' })
    expect(() => patchTask([done], 't2', { status: 'planning', reopen: true }, 2)).toThrow('cannot be reopened')
    expect(() => patchTask([task()], 't1', { status: 'planning', reopen: true }, 2)).toThrow('cancelled')
    expect(() => patchTask([cancelled], 't1', { reopen: true }, 2)).toThrow('needs the status')
    expect(() => patchTask([cancelled], 't1', { status: 'pending-question', reopen: true }, 2)).toThrow('reopened as')
    expect(() => patchTask([cancelled], 't1', { status: 'done', reopen: true }, 2)).toThrow('reopened as')
  })

  it('D105: a backlog task starts (planning) or is cancelled, and nothing moves into the backlog', () => {
    const saved = task({ status: 'backlog' })
    const { task: started } = patchTask([saved], 't1', { status: 'planning' }, 2)
    expect(started.status).toBe('planning')
    expect(started.events).toEqual([{ at: 2, text: 'Status: backlog → planning' }])
    expect(patchTask([saved], 't1', { status: 'cancelled' }, 2).task.status).toBe('cancelled')

    for (const status of ['assigned', 'in-progress', 'pending-question', 'review', 'done'] as const) {
      expect(() => patchTask([saved], 't1', { status }, 2)).toThrow('backlog')
    }
    // Only a new task starts in the backlog; an active, finished or reopened one never goes back into it.
    for (const from of ['planning', 'assigned', 'in-progress', 'done', 'cancelled'] as const) {
      expect(() => patchTask([task({ status: from })], 't1', { status: 'backlog' }, 2)).toThrow('backlog')
    }
    expect(() => patchTask([task({ status: 'cancelled' })], 't1', { status: 'backlog', reopen: true }, 2)).toThrow('backlog')
  })

  it('D105: sets and clears the pause with timeline lines, and a finished task is never paused', () => {
    const paused = patchTask([task()], 't1', { paused: { reason: 'restart', at: 5 } }, 6).task
    expect(paused.paused).toEqual({ reason: 'restart', at: 5 })
    expect(paused.events).toEqual([{ at: 6, text: 'Paused: restart' }])

    const resumed = patchTask([paused], 't1', { paused: null }, 7).task
    expect(resumed.paused).toBeUndefined()
    expect(resumed.events?.slice(-1)).toEqual([{ at: 7, text: 'Resumed' }])

    // Clearing a pause the task never had writes no line.
    expect(patchTask([task()], 't1', { paused: null }, 7).task.events).toBeUndefined()

    // A budget pause reads the same way.
    const budget = patchTask([task()], 't1', { paused: { reason: 'budget', at: 5 } }, 6).task
    expect(budget.events).toEqual([{ at: 6, text: 'Paused: budget' }])

    // Done and cancelled end a pause on their own: nothing would ever continue it.
    for (const status of ['done', 'cancelled'] as const) {
      const finished = patchTask([paused], 't1', { status }, 8).task
      expect(finished.paused).toBeUndefined()
      expect(finished.events?.slice(-1)).toEqual([{ at: 8, text: `Status: planning → ${status}` }])
    }

    expect(() => patchTask([task()], 't1', { paused: { reason: 'sleep', at: 1 } as never }, 2)).toThrow('pause')
    expect(() => patchTask([task()], 't1', { paused: { reason: 'quota', at: Number.NaN } as never }, 2)).toThrow('pause')
  })

  it('D105: patches the priority, the review mark and the task’s own spend cap, refusing broken values', () => {
    const patched = patchTask([task()], 't1', { priority: 0, reviewed: { at: 3 }, budgetUsd: 0 }, 4).task
    expect(patched).toMatchObject({ priority: 0, reviewed: { at: 3 }, budgetUsd: 0 })

    const kept = patchTask([patched], 't1', { budgetUsd: 2.25 }, 5).task
    expect(kept).toMatchObject({ priority: 0, reviewed: { at: 3 }, budgetUsd: 2.25 })

    const list = [task()]
    for (const priority of [4, -1, 1.5, Number.NaN]) {
      expect(() => patchTask(list, 't1', { priority: priority as never }, 2)).toThrow('priority')
    }
    expect(() => patchTask(list, 't1', { reviewed: { at: Number.NaN } as never }, 2)).toThrow('review')
    for (const budgetUsd of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => patchTask(list, 't1', { budgetUsd }, 2)).toThrow('budget')
    }
    expect(list).toEqual([task()])
  })

  it('D105: keeps testStale only as true, clears it with false, and a new verdict clears it', () => {
    const stale = patchTask(
      [task({ test: { verdict: 'pass', summary: 'ok', at: 1 }, testStale: true })],
      't1',
      { note: 'another branch landed' },
      2
    ).task
    expect(stale.testStale).toBe(true)

    expect(patchTask([stale], 't1', { testStale: false }, 3).task.testStale).toBeUndefined()
    expect(patchTask([task()], 't1', { testStale: false }, 3).task.testStale).toBeUndefined()
    expect(
      patchTask([stale], 't1', { test: { verdict: 'fail', summary: 'red now', at: 4 } }, 5).task.testStale
    ).toBeUndefined()
  })
})

describe('blockedBy', () => {
  it('lists the dependencies that are not done, counting a missing one as blocking', () => {
    const list = [task({ id: 'done', status: 'done' }), task({ id: 'working', status: 'in-progress' })]
    expect(blockedBy(task({ id: 't1', dependsOn: ['done', 'working', 'missing'] }), list)).toEqual(['working', 'missing'])
    expect(blockedBy(task({ dependsOn: ['done'] }), list)).toEqual([])
    expect(blockedBy(task(), list)).toEqual([])
  })
})

describe('activeTasks', () => {
  it('keeps everything that is not done, cancelled or saved for later in the backlog', () => {
    const list = [
      task({ id: 'saved', status: 'backlog' }),
      task({ id: 'planning', status: 'planning' }),
      task({ id: 'assigned', status: 'assigned' }),
      task({ id: 'working', status: 'in-progress' }),
      task({ id: 'waiting', status: 'pending-question' }),
      task({ id: 'reviewing', status: 'review' }),
      task({ id: 'done', status: 'done' }),
      task({ id: 'cancelled', status: 'cancelled' })
    ]
    expect(activeTasks(list).map((item) => item.id)).toEqual(['planning', 'assigned', 'working', 'waiting', 'reviewing'])
  })
})

describe('D105: backlog title and description', () => {
  it('lets a backlog task change its text and refuses it once work started', () => {
    const { list, task } = addTask([], { title: 'Old', description: 'Old text', backlog: true }, 't1', 1)
    const updated = patchTask(list, task.id, { title: '  New title ', description: 'New text' }, 2)
    expect(updated.task.title).toBe('New title')
    expect(updated.task.description).toBe('New text')
    expect(() => patchTask(updated.list, task.id, { title: '  ' }, 3)).toThrow('A task needs a title.')
    const started = patchTask(updated.list, task.id, { status: 'planning' }, 4)
    expect(() => patchTask(started.list, task.id, { title: 'Again' }, 5)).toThrow('only a backlog task')
  })
})

describe('D119: the ref a test-only task tests', () => {
  it('stores a valid ref on create, keeps it across patches and drops a broken one', () => {
    const { list, task } = addTask([], { title: 'Test login', description: '', origin: 'user', testRef: ' feature/login ' }, 't1', 1)
    expect(task.testRef).toBe('feature/login')
    expect(patchTask(list, 't1', { note: 'Started' }, 2).task.testRef).toBe('feature/login')
    expect(addTask([], { title: 'x', description: '', testRef: 'two words' }, 't2', 1).task.testRef).toBeUndefined()
    expect(parseTasks({ version: 1, tasks: [{ ...task, testRef: 'a'.repeat(201) }] })[0]?.testRef).toBeUndefined()
    expect(parseTasks({ version: 1, tasks: [task] })[0]?.testRef).toBe('feature/login')
  })
})

describe('D122: the copied route, size, scope, risk and adviser cost', () => {
  const route: OfficeFlowRoute = {
    id: 'bug',
    name: 'Bug fix',
    match: { keywords: ['bug'] },
    steps: [{ kind: 'develop' }, { kind: 'test' }]
  }

  it('stores the route copy, its plan version and a sub-task scope on create', () => {
    const { task } = addTask(
      [],
      {
        title: 'Fix it',
        description: 'A bug.',
        origin: 'techlead',
        flowRoute: route,
        flowVersion: 2,
        scope: [' src/a.ts ', 'src/a.ts', '', 'src/b.ts']
      },
      't1',
      1
    )
    expect(task.flowRoute).toEqual(route)
    expect(task.flowVersion).toBe(2)
    expect(task.scope).toEqual(['src/a.ts', 'src/b.ts'])
    expect(() => addTask([], { title: 'x', description: '', flowVersion: 0 }, 't2', 1)).toThrow('flow version')
  })

  it('reads the D122 fields from an old file, and drops a broken one without losing the task', () => {
    const stored = {
      ...task({
        id: 't1',
        flowRoute: route,
        flowVersion: 3,
        size: 'M',
        scope: ['src/a.ts'],
        scopeWait: ['t2'],
        risk: { risky: true, reasons: ['touches auth'], at: 5 },
        syncBase: { at: 6, base: 'main' },
        adviserCostUsd: 1.25
      })
    }
    expect(parseTasks(file([stored]))[0]).toMatchObject({
      flowRoute: route,
      flowVersion: 3,
      size: 'M',
      scope: ['src/a.ts'],
      scopeWait: ['t2'],
      risk: { risky: true, reasons: ['touches auth'], at: 5 },
      syncBase: { at: 6, base: 'main' },
      adviserCostUsd: 1.25
    })

    const broken = {
      ...task({ id: 't2' }),
      flowRoute: { id: 'bad id' },
      flowVersion: 0,
      size: 'XL',
      scope: 'src/a.ts',
      scopeWait: [1],
      risk: { risky: 'yes', reasons: [], at: 1 },
      syncBase: { at: 'now', base: '' },
      adviserCostUsd: -1
    }
    expect(parseTasks(file([broken]))[0]).toEqual(task({ id: 't2' }))
  })

  it('patches each D122 field and clears the ones whose patch type allows null', () => {
    const created = addTask([], { title: 'Fix it', description: '' }, 't1', 1).task
    const patched = patchTask(
      [created],
      't1',
      {
        flowRoute: route,
        flowVersion: 4,
        size: 'L',
        scope: ['src/a.ts'],
        scopeWait: ['t2'],
        risk: { risky: true, reasons: ['large diff'], at: 7 },
        syncBase: { at: 8, base: 'main' },
        adviserCostUsd: 0.5
      },
      9
    ).task
    expect(patched).toMatchObject({
      flowRoute: route,
      flowVersion: 4,
      size: 'L',
      scope: ['src/a.ts'],
      scopeWait: ['t2'],
      risk: { risky: true, reasons: ['large diff'], at: 7 },
      syncBase: { at: 8, base: 'main' },
      adviserCostUsd: 0.5
    })

    const cleared = patchTask(
      [patched],
      't1',
      {
        flowRoute: null,
        flowVersion: null,
        scopeWait: null,
        risk: null,
        syncBase: null,
        scope: []
      },
      10
    ).task
    expect(cleared.flowRoute).toBeUndefined()
    expect(cleared.flowVersion).toBeUndefined()
    expect(cleared.scopeWait).toBeUndefined()
    expect(cleared.risk).toBeUndefined()
    expect(cleared.syncBase).toBeUndefined()
    expect(cleared.scope).toBeUndefined()
    expect(cleared.size).toBe('L')
    expect(cleared.adviserCostUsd).toBe(0.5)

    expect(() => patchTask([created], 't1', { size: 'XL' as never }, 2)).toThrow('size')
    expect(() => patchTask([created], 't1', { adviserCostUsd: -2 }, 2)).toThrow('adviser cost')
  })

  it('keeps a D120 review’s findings by severity', () => {
    const review = {
      verdict: 'changes' as const,
      summary: 'Two things.',
      at: 3,
      by: 'sa' as const,
      findings: [
        { path: 'src/a.ts', severity: 'blocking' as const, note: 'Fix the error path.' },
        { path: 'src/b.ts', severity: 'minor' as const, note: 'Rename this.' }
      ]
    }
    expect(parseTasks(file([task({ review })]))[0]?.review?.findings).toEqual(review.findings)
    const broken = { ...review, findings: [{ path: 'src/a.ts', severity: 'huge', note: 'x' }] }
    expect(parseTasks(file([task({ review: broken as never })]))[0]?.review?.findings).toBeUndefined()
  })

  it('keeps the last OFFICE_COMMAND_OUTPUT_MAX characters of each command output', () => {
    const test = {
      verdict: 'pass' as const,
      summary: 'ok',
      at: 1,
      commands: [{ command: 'npm test', exitCode: 0, output: `old-${'x'.repeat(2100)}` }]
    }
    expect(parseTasks(file([task({ test })]))[0]?.test?.commands?.[0]?.output).toHaveLength(2000)
    expect(parseTasks(file([task({ test })]))[0]?.test?.commands?.[0]?.output?.startsWith('old-')).toBe(false)
  })
})
