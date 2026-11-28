import { describe, expect, it } from 'vitest'
import type { OfficeTask } from './officeContract'
import { createOfficeTasks } from './officeTasks'
import { parseTasks } from './officeTasksRules'

const FILE_A = 'C:\\data\\office-tasks.json'
const FILE_B = 'D:\\other\\office-tasks.json'

interface StoreOptions {
  readonly failRead?: boolean
  /** What the backup dep returns: a copy path, or null when the copy failed. */
  readonly backup?: string | null
}

function store(initial: Record<string, string> = {}, options: StoreOptions = {}) {
  const files = new Map<string, string>(Object.entries(initial))
  let path = FILE_A
  let clock = 1000
  let counter = 0
  let failRead = options.failRead ?? false
  const errors: string[] = []
  const changes: (readonly OfficeTask[])[] = []
  const mkdirs: string[] = []
  const backups: string[] = []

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
    },
    backup: async (filePath) => {
      backups.push(filePath)
      return options.backup === undefined ? `${filePath}.broken-20261129-130509.json` : options.backup
    }
  })

  return {
    svc,
    files,
    errors,
    changes,
    mkdirs,
    backups,
    setPath: (next: string) => {
      path = next
    },
    setClock: (next: number) => {
      clock = next
    },
    setFailRead: (next: boolean) => {
      failRead = next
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

  it('D105: copies a broken file aside, reports it, and recovers on the next change', async () => {
    const { svc, errors, changes, backups } = store({ [FILE_A]: '{ not json' })
    expect(await svc.list()).toEqual([])
    expect(backups).toEqual([FILE_A])
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('unreadable')
    expect(errors[0]).toContain('a copy was saved to C:\\data\\office-tasks.json.broken-20261129-130509.json')
    expect(changes).toEqual([])

    const created = await svc.create({ title: 'task', description: '' })
    expect(await svc.list()).toEqual([created])
    expect(changes).toHaveLength(1)
  })

  it('D105: copies a replaced file aside and reports it', async () => {
    const { svc, errors, backups } = store({ [FILE_A]: JSON.stringify({ version: 2, tasks: [] }) })
    expect(await svc.list()).toEqual([])
    expect(backups).toEqual([FILE_A])
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('unreadable')
    expect(errors[0]).toContain('Starting empty')
  })

  it('D105: reports a copy that could not be kept', async () => {
    const { svc, errors } = store({ [FILE_A]: '{ not json' }, { backup: null })
    expect(await svc.list()).toEqual([])
    expect(errors[0]).toContain('could not be copied')
  })

  it('reports an unreadable file and still lists empty, but a change never writes over it', async () => {
    const { svc, errors, files, changes, setFailRead } = store({}, { failRead: true })
    expect(await svc.list()).toEqual([])
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('could not be read')

    // A transient read error must not turn into an empty file: the change fails and nothing is written.
    await expect(svc.create({ title: 'task', description: '' })).rejects.toThrow('could not be read')
    await expect(svc.update('t1', { status: 'done' })).rejects.toThrow('could not be read')
    expect(files.size).toBe(0)
    expect(changes).toEqual([])

    // Once the file can be read again, the store works.
    setFailRead(false)
    const created = await svc.create({ title: 'task', description: '' })
    expect(created.status).toBe('planning')
  })

  it('D105: creates a backlog task with its priority, then pauses and resumes it through the file', async () => {
    const { svc, files, setClock } = store()
    const created = await svc.create({ title: 'Later', description: '', backlog: true, priority: 2 })
    expect(created).toMatchObject({ status: 'backlog', priority: 2, events: [{ at: 1000, text: 'Added to the backlog' }] })

    setClock(2000)
    const paused = await svc.update(created.id, { paused: { reason: 'restart', at: 1100 } })
    expect(paused).toMatchObject({ paused: { reason: 'restart', at: 1100 }, updatedAt: 2000 })
    expect(paused.events?.slice(-1)).toEqual([{ at: 2000, text: 'Paused: restart' }])
    expect(parseTasks(JSON.parse(files.get(FILE_A) ?? 'null'))).toEqual([paused])

    setClock(3000)
    const started = await svc.update(created.id, { status: 'planning', paused: null })
    expect(started).toMatchObject({ status: 'planning' })
    expect(started.paused).toBeUndefined()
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
