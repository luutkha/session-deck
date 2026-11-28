import { describe, expect, it } from 'vitest'
import type { OfficeTask, OfficeTaskStatus } from './officeContract'
import {
  activeTasks,
  addTask,
  isTaskStatus,
  parseTasks,
  patchTask,
  serializeTasks,
  TASK_DESCRIPTION_MAX,
  TASK_CONSULTED_MAX,
  TASK_ID_MAX,
  TASK_NOTE_MAX,
  TASK_NOTES_MAX,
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
    for (const status of ['planning', 'assigned', 'in-progress', 'pending-question', 'review', 'done', 'cancelled']) {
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
      origin: 'techlead'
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

    expect(patched).toEqual({ ...original, status: 'assigned', developerSession: 'dev-1', notes: ['picked up'], updatedAt: 42 })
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
})

describe('activeTasks', () => {
  it('keeps everything that is not done or cancelled', () => {
    const list = [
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
