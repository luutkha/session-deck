// Office task rules: the stored task file, one new task and the fields a task carries (D101-D106, D119, D122).
// A task is created, read back and patched the same way the Tech Lead does it.

import { describe, expect, it } from 'vitest'
import type { OfficeFlowRoute } from '../../../shared/officeTypes'
import type { OfficeTask } from '../officeContract'
import { parseTasks } from './parseTask'
import { addTask, serializeTasks } from './tasks'
import { patchTask } from './patchTask'
import {
  TASK_DEPENDS_MAX,
  TASK_DESCRIPTION_MAX,
  TASK_ISSUE_URL_MAX,
  TASK_REPO_IDS_MAX,
  TASK_TITLE_MAX,
  TASKS_MAX
} from './limits'
import { file, task } from './testHelpers'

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

