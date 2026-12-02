import { describe, expect, it } from 'vitest'
import type { OfficeActivityEntry } from '../../shared/officeTypes'
import {
  ACTIVITY_MAX,
  ACTIVITY_TEXT_MAX,
  createActivityLog,
  withTurns,
  type ActivityIo
} from './officeActivity'

interface Memory {
  readonly io: ActivityIo
  readonly files: Map<string, string>
  readonly dirs: string[]
  readonly removed: string[]
}

function memoryIo(): Memory {
  const files = new Map<string, string>()
  const dirs: string[] = []
  const removed: string[] = []
  return {
    files,
    dirs,
    removed,
    io: {
      dir: 'office/activity',
      join: (...parts: string[]) => parts.join('/'),
      mkdir: async (p: string) => {
        dirs.push(p)
      },
      readFile: async (p: string) => files.get(p),
      appendFile: async (p: string, text: string) => {
        files.set(p, (files.get(p) ?? '') + text)
      },
      writeFile: async (p: string, text: string) => {
        files.set(p, text)
      },
      remove: async (p: string) => {
        removed.push(p)
        files.delete(p)
      }
    }
  }
}

function entry(extra: Partial<OfficeActivityEntry> = {}): OfficeActivityEntry {
  return { at: 1, taskId: 't1', actor: 'Office', kind: 'flow', text: 'Moved.', ...extra }
}

function linesOf(memory: Memory, path: string): readonly string[] {
  return (memory.files.get(path) ?? '').split('\n').filter((line) => line.length > 0)
}

describe('createActivityLog', () => {
  it('appends one JSON line per entry and lists them', async () => {
    const memory = memoryIo()
    const log = createActivityLog(memory.io)
    await log.append(entry({ at: 1, text: 'First' }))
    await log.append(entry({ at: 2, text: 'Second' }))

    const path = 'office/activity/t1.jsonl'
    expect(linesOf(memory, path)).toHaveLength(2)
    expect(memory.dirs).toContain('office/activity')
    expect(await log.list('t1')).toEqual([
      entry({ at: 1, text: 'First' }),
      entry({ at: 2, text: 'Second' })
    ])
  })

  it('uses a safe file name for a task id with unsafe characters', async () => {
    const memory = memoryIo()
    const log = createActivityLog(memory.io)
    await log.append(entry({ taskId: 'task/1 a:b' }))
    expect(memory.files.has('office/activity/task_1_a_b.jsonl')).toBe(true)
    expect(await log.list('task/1 a:b')).toHaveLength(1)
  })

  it('returns [] for a task with no file yet', async () => {
    const log = createActivityLog(memoryIo().io)
    expect(await log.list('never')).toEqual([])
  })

  it('clips the text to the maximum', async () => {
    const memory = memoryIo()
    const log = createActivityLog(memory.io)
    await log.append(entry({ text: 'x'.repeat(ACTIVITY_TEXT_MAX + 50) }))
    const [stored] = await log.list('t1')
    expect(stored.text).toHaveLength(ACTIVITY_TEXT_MAX)
  })

  it('skips bad lines and entries of another task', async () => {
    const memory = memoryIo()
    const path = 'office/activity/t1.jsonl'
    memory.files.set(
      path,
      [
        JSON.stringify(entry({ at: 1, text: 'kept' })),
        'not json',
        JSON.stringify(entry({ at: 2, taskId: 'other' })),
        JSON.stringify({ at: 3, taskId: 't1', actor: 'Office', kind: 'unknown', text: 'bad kind' }),
        JSON.stringify(entry({ at: 4, text: 'also kept' }))
      ].join('\n') + '\n'
    )
    expect((await createActivityLog(memory.io).list('t1')).map((item) => item.text)).toEqual(['kept', 'also kept'])
  })

  it('rewrites the file with the newest entries once it passes the cap', async () => {
    const memory = memoryIo()
    const log = createActivityLog(memory.io)
    for (let index = 0; index <= ACTIVITY_MAX; index += 1) {
      await log.append(entry({ at: index, text: `Entry ${String(index)}` }))
    }
    const path = 'office/activity/t1.jsonl'
    expect(linesOf(memory, path)).toHaveLength(ACTIVITY_MAX)
    const listed = await log.list('t1')
    expect(listed).toHaveLength(ACTIVITY_MAX)
    expect(listed[0].text).toBe('Entry 1')
    expect(listed[listed.length - 1].text).toBe(`Entry ${String(ACTIVITY_MAX)}`)
  })

  it('chains concurrent appends instead of interleaving them', async () => {
    const memory = memoryIo()
    const log = createActivityLog(memory.io)
    await Promise.all([1, 2, 3, 4, 5].map((index) => log.append(entry({ at: index, text: `E${String(index)}` }))))
    expect((await log.list('t1')).map((item) => item.at)).toEqual([1, 2, 3, 4, 5])
  })

  it('removes a task log and leaves a missing one alone', async () => {
    const memory = memoryIo()
    const log = createActivityLog(memory.io)
    await log.append(entry())
    await log.remove('t1')
    expect(memory.removed).toEqual(['office/activity/t1.jsonl'])
    expect(await log.list('t1')).toEqual([])
    await log.remove('missing')
    expect(memory.removed).toEqual(['office/activity/t1.jsonl'])
  })
})

describe('withTurns', () => {
  it('adds one turn entry per turn with its cost and sorts everything by time', async () => {
    const entries = [entry({ at: 5, text: 'After' }), entry({ at: 1, text: 'Before' })]
    const merged = withTurns(entries, [
      { at: 3, costUsd: 0.0123, actor: 'Ada', taskId: 't1' },
      { at: 7, costUsd: 1, actor: 'Ada', taskId: 't1' }
    ])
    expect(merged.map((item) => item.at)).toEqual([1, 3, 5, 7])
    expect(merged[1]).toEqual({
      at: 3,
      taskId: 't1',
      actor: 'Ada',
      kind: 'turn',
      text: 'Turn: $0.0123',
      costUsd: 0.0123
    })
    expect(merged[3].text).toBe('Turn: $1.0000')
  })
})
