import { describe, expect, it } from 'vitest'
import type { OfficeTask } from './officeContract'
import { createOfficeTasks } from './officeTasks'
import { parseTasks } from './officeTasksRules'

const FILE_A = 'C:\\data\\office-tasks.json'
const FILE_B = 'D:\\other\\office-tasks.json'

function store(initial: Record<string, string> = {}, failRead = false) {
  const files = new Map<string, string>(Object.entries(initial))
  let path = FILE_A
  let clock = 1000
  let counter = 0
  const errors: string[] = []
  const changes: (readonly OfficeTask[])[] = []
  const mkdirs: string[] = []

  const svc = createOfficeTasks({
    getPath: () => path,
    readFile: async (filePath) => {
      if (failRead) throw new Error('EACCES: permission denied')
      return files.get(filePath) ?? null
    },
    writeFile: async (filePath, data) => {
      files.set(filePath, data)
    },
    mkdirFor: async (filePath) => {
      mkdirs.push(filePath)
    },
    now: () => clock,
    newId: () => `t${++counter}`,
    onError: (message) => {
      errors.push(message)
    },
    onChange: (tasks) => {
      changes.push(tasks)
    }
  })

  return {
    svc,
    files,
    errors,
    changes,
    mkdirs,
    setPath: (next: string) => {
      path = next
    },
    setClock: (next: number) => {
      clock = next
    }
  }
}

describe('createOfficeTasks', () => {
  it('creates, persists the file and fires onChange', async () => {
    const { svc, files, changes, mkdirs, errors } = store()
    const created = await svc.create({ title: ' Build API ', description: ' Do it ' })

    expect(created).toMatchObject({
      id: 't1',
      title: 'Build API',
      description: 'Do it',
      status: 'planning',
      notes: [],
      createdAt: 1000,
      updatedAt: 1000
    })
    expect(mkdirs).toEqual([FILE_A])
    expect(changes).toHaveLength(1)
    expect(changes[0]).toEqual([created])
    expect(errors).toEqual([])
    expect(await svc.list()).toEqual([created])
    expect(await svc.get('t1')).toEqual(created)
    expect(await svc.get('nope')).toBeUndefined()
    expect(parseTasks(JSON.parse(files.get(FILE_A) ?? 'null'))).toEqual([created])
  })

  it('serializes two concurrent creates so neither is lost', async () => {
    const { svc, changes } = store()
    const [first, second] = await Promise.all([
      svc.create({ title: 'one', description: 'first' }),
      svc.create({ title: 'two', description: 'second' })
    ])

    expect([first.id, second.id]).toEqual(['t1', 't2'])
    expect((await svc.list()).map((task) => task.title)).toEqual(['one', 'two'])
    expect(changes).toHaveLength(2)
    expect(changes[1].map((task) => task.id)).toEqual(['t1', 't2'])
  })

  it('updates status, developer and notes, and persists the changed task', async () => {
    const { svc, files, setClock } = store()
    const created = await svc.create({ title: 'Build API', description: 'do it' })
    setClock(2000)

    const updated = await svc.update(created.id, { status: 'assigned', developerSession: ' dev-1 ', note: ' picked up ' })
    expect(updated).toMatchObject({
      id: 't1',
      status: 'assigned',
      developerSession: 'dev-1',
      notes: ['picked up'],
      createdAt: 1000,
      updatedAt: 2000
    })
    expect(await svc.get('t1')).toEqual(updated)
    expect(parseTasks(JSON.parse(files.get(FILE_A) ?? 'null'))).toEqual([updated])

    setClock(3000)
    const reviewed = await svc.update(created.id, { status: 'review', developerSession: '', note: ' ready ' })
    expect(reviewed).toMatchObject({ status: 'review', notes: ['picked up', 'ready'], updatedAt: 3000 })
    expect(reviewed.developerSession).toBeUndefined()
    expect(await svc.list()).toEqual([reviewed])
  })

  it('creates the person’s task with its origin, parent and repo', async () => {
    const { svc } = store()
    const mine = await svc.create({ title: 'Build API', description: '', origin: 'user', repoId: ' repo-1 ' })
    expect(mine).toMatchObject({ origin: 'user', repoId: 'repo-1' })
    expect(mine.parentId).toBeUndefined()

    const sub = await svc.create({ title: 'sub', description: '', origin: 'techlead', parentId: ' t1 ' })
    expect(sub).toMatchObject({ origin: 'techlead', parentId: 't1' })
  })

  it('records who advised a task and the Tester verdict, persisting both', async () => {
    const { svc, files, setClock } = store()
    const created = await svc.create({ title: 'Build API', description: '' })

    const advised = await svc.update(created.id, { consulted: 'ba' })
    expect(advised.consulted).toEqual(['ba'])
    setClock(1500)
    expect((await svc.update(created.id, { consulted: 'ba' })).consulted).toEqual(['ba'])
    setClock(1600)
    expect((await svc.update(created.id, { consulted: 'tester' })).consulted).toEqual(['ba', 'tester'])

    const tested = await svc.update(created.id, { test: { verdict: 'pass', summary: ' all green ', at: 1500 } })
    expect(tested.test).toEqual({ verdict: 'pass', summary: 'all green', at: 1500 })
    expect(await svc.get(created.id)).toEqual(tested)
    expect(parseTasks(JSON.parse(files.get(FILE_A) ?? 'null'))).toEqual([tested])
  })

  it('holds a task for questions, then stores its last step and report', async () => {
    const { svc, setClock } = store()
    const created = await svc.create({ title: 'Build API', description: '' })

    const held = await svc.update(created.id, { status: 'pending-question' })
    expect(held).toMatchObject({ status: 'pending-question', heldFrom: 'planning' })

    setClock(2000)
    const step = { sessionId: 'dev-1', label: 'Brief', prompt: 'do it', at: 1500 }
    const withStep = await svc.update(created.id, {
      lastStep: step,
      report: { summary: 'done', at: 1500, read: false },
      repoId: 'repo-1'
    })
    expect(withStep).toMatchObject({
      status: 'pending-question',
      heldFrom: 'planning',
      lastStep: step,
      report: { summary: 'done', at: 1500, read: false },
      repoId: 'repo-1'
    })
    expect(await svc.get(created.id)).toEqual(withStep)

    const restored = await svc.update(created.id, { status: 'planning', heldFrom: null })
    expect(restored.status).toBe('planning')
    expect(restored.heldFrom).toBeUndefined()
  })

  it('rejects an unknown id without writing, then accepts the next change', async () => {
    const { svc, files, changes } = store()
    await expect(svc.update('nope', { status: 'done' })).rejects.toThrow('No task with id nope')
    expect(files.size).toBe(0)
    expect(changes).toEqual([])

    const created = await svc.create({ title: 'still works', description: '' })
    expect(await svc.list()).toEqual([created])
  })

  it('reads the current path on every call', async () => {
    const { svc, files, setPath } = store()
    await svc.create({ title: 'on A', description: '' })
    setPath(FILE_B)
    await svc.create({ title: 'on B', description: '' })

    expect((await svc.list()).map((task) => task.title)).toEqual(['on B'])
    expect(parseTasks(JSON.parse(files.get(FILE_A) ?? 'null')).map((task) => task.title)).toEqual(['on A'])
    expect(parseTasks(JSON.parse(files.get(FILE_B) ?? 'null')).map((task) => task.title)).toEqual(['on B'])
  })

  it('treats broken JSON as empty, reports it, and recovers on the next change', async () => {
    const { svc, errors, changes } = store({ [FILE_A]: '{ not json' })
    expect(await svc.list()).toEqual([])
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('not valid JSON')
    expect(changes).toEqual([])

    const created = await svc.create({ title: 'task', description: '' })
    expect(await svc.list()).toEqual([created])
    expect(changes).toHaveLength(1)
  })

  it('treats an unexpected file shape as empty and reports it', async () => {
    const { svc, errors } = store({ [FILE_A]: JSON.stringify({ version: 2, tasks: [] }) })
    expect(await svc.list()).toEqual([])
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('unexpected shape')
  })

  it('reports an unreadable file and still lists empty', async () => {
    const { svc, errors } = store({}, true)
    expect(await svc.list()).toEqual([])
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('could not be read')
  })

  it('rejects a blank title without writing, then accepts the next one', async () => {
    const { svc, files, changes } = store()
    await expect(svc.create({ title: '   ', description: 'why?' })).rejects.toThrow('title')
    expect(files.size).toBe(0)
    expect(changes).toEqual([])

    const created = await svc.create({ title: 'task', description: '' })
    expect(created.status).toBe('planning')
    expect(await svc.list()).toEqual([created])
  })
})
