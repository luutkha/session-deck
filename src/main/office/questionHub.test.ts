import { describe, expect, it } from 'vitest'
import type { OfficeQuestion } from '../../shared/officeTypes'
import { createQuestionHub } from './questionHub'
import { parseQuestions } from './questionHubRules'

const FILE_A = 'C:\\data\\questions.json'
const FILE_B = 'D:\\other\\questions.json'

interface HubOptions {
  readonly failRead?: boolean
  /** What the backup dep returns: a copy path, or null when the copy failed. */
  readonly backup?: string | null
}

function hub(initial: Record<string, string> = {}, options: HubOptions = {}) {
  const files = new Map<string, string>(Object.entries(initial))
  let path = FILE_A
  let clock = 1000
  let counter = 0
  let failRead = options.failRead ?? false
  const errors: string[] = []
  const changes: (readonly OfficeQuestion[])[] = []
  const mkdirs: string[] = []
  const writes: string[] = []
  const backups: string[] = []

  const svc = createQuestionHub({
    getPath: () => path,
    readFile: async (filePath) => {
      if (failRead) throw new Error('EACCES: permission denied')
      return files.get(filePath) ?? null
    },
    writeFile: async (filePath, data) => {
      writes.push(filePath)
      files.set(filePath, data)
    },
    mkdirFor: async (filePath) => {
      mkdirs.push(filePath)
    },
    now: () => clock,
    newId: () => `q${++counter}`,
    onError: (message) => {
      errors.push(message)
    },
    onChange: (questions) => {
      changes.push(questions)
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
    writes,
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

describe('createQuestionHub', () => {
  it('raises, persists the file and fires onChange', async () => {
    const { svc, files, changes, mkdirs, errors } = hub()
    const raised = await svc.raise({ task: ' Build API ', askedBy: 'developer', text: ' Which port? ' })

    expect(raised).toMatchObject({ id: 'q1', task: 'Build API', text: 'Which port?', status: 'open', createdAt: 1000 })
    expect(mkdirs).toEqual([FILE_A])
    expect(changes).toHaveLength(1)
    expect(changes[0]).toEqual([raised])
    expect(errors).toEqual([])
    expect(await svc.list()).toEqual([raised])
    expect(parseQuestions(JSON.parse(files.get(FILE_A) ?? 'null'))).toEqual([raised])
  })

  it('serializes two concurrent raises so neither is lost', async () => {
    const { svc, changes } = hub()
    const [first, second] = await Promise.all([
      svc.raise({ task: 'one', askedBy: 'developer', text: 'first?' }),
      svc.raise({ task: 'two', askedBy: 'ba', text: 'second?' })
    ])

    expect([first.id, second.id]).toEqual(['q1', 'q2'])
    expect((await svc.list()).map((question) => question.text)).toEqual(['first?', 'second?'])
    expect(changes).toHaveLength(2)
    expect(changes[1].map((question) => question.id)).toEqual(['q1', 'q2'])
  })

  it('answers a question, which clears the task pending state', async () => {
    const { svc } = hub()
    const raised = await svc.raise({ task: 'Build API', askedBy: 'developer', text: 'Which port?' })
    expect(await svc.isTaskPending(' build api ')).toBe(true)

    const answered = await svc.answer(raised.id, '  use 8080  ')
    expect(answered).toMatchObject({ id: 'q1', status: 'answered', answer: 'use 8080', answeredAt: 1000 })
    expect(await svc.isTaskPending('Build API')).toBe(false)
    expect(await svc.list()).toEqual([answered])
    await expect(svc.answer(raised.id, 'again')).rejects.toThrow('already answered')
  })

  it('raises a batch with one id per question and one shared batch id, in one write', async () => {
    const { svc, files, changes } = hub()
    const questions = await svc.raiseBatch({
      task: ' Build API ',
      askedBy: 'techlead',
      context: ' asked sa ',
      questions: [
        {
          text: 'Which database?',
          kind: 'single',
          options: [
            { id: 'pg', label: 'Postgres' },
            { id: 'lite', label: 'SQLite' }
          ],
          recommended: 'pg'
        },
        { text: 'Ship today?', kind: 'confirm' }
      ]
    })

    // newId: one per question, then the batch id.
    expect(questions.map((question) => question.id)).toEqual(['q1', 'q2'])
    expect(questions.every((question) => question.batchId === 'q3')).toBe(true)
    expect(questions.every((question) => question.task === 'Build API')).toBe(true)
    expect(files.size).toBe(1)
    expect(changes).toHaveLength(1)
    expect(await svc.list()).toEqual(questions)
  })

  it('answers a whole batch in one write and clears the task pending state', async () => {
    const { svc, changes, setClock } = hub()
    const [first, second] = await svc.raiseBatch({
      task: 'Build API',
      askedBy: 'techlead',
      questions: [
        {
          text: 'Which database?',
          kind: 'single',
          options: [
            { id: 'pg', label: 'Postgres' },
            { id: 'lite', label: 'SQLite' }
          ]
        },
        { text: 'Ship today?', kind: 'confirm' }
      ]
    })
    expect(await svc.isTaskPending('Build API')).toBe(true)

    setClock(2000)
    const answered = await svc.answerMany([
      { questionId: first.id, selected: ['pg'], text: '' },
      { questionId: second.id, selected: ['no'], text: '' }
    ])

    expect(answered.map((question) => question.answer)).toEqual(['Postgres', 'No'])
    expect(answered.every((question) => question.answeredAt === 2000)).toBe(true)
    expect(await svc.isTaskPending('Build API')).toBe(false)
    expect(changes).toHaveLength(2)
  })

  it('rejects a broken batch without writing, then accepts the next one', async () => {
    const { svc, files, changes } = hub()
    await expect(
      svc.raiseBatch({
        task: 'task',
        askedBy: 'techlead',
        questions: [{ text: 'why?', kind: 'single', options: [{ id: 'a', label: 'A' }] }]
      })
    ).rejects.toThrow('Question 1 of the batch')
    expect(files.size).toBe(0)
    expect(changes).toEqual([])

    await expect(
      svc.raiseBatch({ task: 'task', askedBy: 'techlead', questions: [{ text: 'why?', kind: 'text' }] })
    ).resolves.toHaveLength(1)
  })

  it('answers all or nothing: one bad answer rejects and nothing is written', async () => {
    const { svc } = hub()
    const [first, second] = await svc.raiseBatch({
      task: 'task',
      askedBy: 'techlead',
      questions: [
        { text: 'Which port?', kind: 'text' },
        { text: 'Ship today?', kind: 'confirm' }
      ]
    })

    await expect(
      svc.answerMany([
        { questionId: first.id, selected: [], text: '8080' },
        { questionId: second.id, selected: ['maybe'], text: '' }
      ])
    ).rejects.toThrow('yes')
    expect((await svc.list()).every((question) => question.status === 'open')).toBe(true)
  })

  it('reads the current path on every call', async () => {
    const { svc, files, setPath } = hub()
    await svc.raise({ task: 'one', askedBy: 'developer', text: 'on A' })
    setPath(FILE_B)
    await svc.raise({ task: 'two', askedBy: 'sa', text: 'on B' })

    expect((await svc.list()).map((question) => question.text)).toEqual(['on B'])
    expect(parseQuestions(JSON.parse(files.get(FILE_A) ?? 'null')).map((question) => question.text)).toEqual(['on A'])
    expect(parseQuestions(JSON.parse(files.get(FILE_B) ?? 'null')).map((question) => question.text)).toEqual(['on B'])
  })

  it('D105: copies a broken file aside, reports it, and recovers on the next change', async () => {
    const { svc, errors, changes, backups } = hub({ [FILE_A]: '{ not json' })
    expect(await svc.list()).toEqual([])
    expect(backups).toEqual([FILE_A])
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('unreadable')
    expect(errors[0]).toContain('a copy was saved to C:\\data\\questions.json.broken-20261129-130509.json')
    expect(changes).toEqual([])

    const raised = await svc.raise({ task: 'task', askedBy: 'developer', text: 'still works?' })
    expect(await svc.list()).toEqual([raised])
    expect(changes).toHaveLength(1)
  })

  it('D105: copies a replaced file aside and reports a copy that could not be kept', async () => {
    const replaced = hub({ [FILE_A]: JSON.stringify({ version: 2, questions: [] }) })
    expect(await replaced.svc.list()).toEqual([])
    expect(replaced.backups).toEqual([FILE_A])
    expect(replaced.errors[0]).toContain('unreadable')

    const failed = hub({ [FILE_A]: '{ not json' }, { backup: null })
    expect(await failed.svc.list()).toEqual([])
    expect(failed.errors[0]).toContain('could not be copied')
  })

  it('reports an unreadable file and still lists empty, but a change never writes over it', async () => {
    const { svc, errors, files, changes, writes, setFailRead } = hub({}, { failRead: true })
    expect(await svc.list()).toEqual([])
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('could not be read')

    // A transient read error must not withdraw every open question by writing an empty file.
    await expect(svc.raise({ task: 'task', askedBy: 'developer', text: 'why?' })).rejects.toThrow('could not be read')
    await expect(svc.answer('q1', 'because')).rejects.toThrow('could not be read')
    expect(files.size).toBe(0)
    expect(writes).toEqual([])
    expect(changes).toEqual([])

    setFailRead(false)
    expect((await svc.raise({ task: 'task', askedBy: 'developer', text: 'why?' })).status).toBe('open')
  })

  it('rejects a bad raise without writing, then accepts the next one', async () => {
    const { svc, files, changes } = hub()
    await expect(svc.raise({ task: '  ', askedBy: 'developer', text: 'why?' })).rejects.toThrow('task')
    expect(files.size).toBe(0)
    expect(changes).toEqual([])

    const raised = await svc.raise({ task: 'task', askedBy: 'developer', text: 'why?' })
    expect(raised.status).toBe('open')
    expect(await svc.list()).toEqual([raised])
  })

  it('D104: withdraws a task’s open questions in one write and clears its pending state', async () => {
    const { svc, files, changes, setClock } = hub()
    const [first, second] = await svc.raiseBatch({
      task: 'Build API',
      askedBy: 'techlead',
      questions: [
        { text: 'Which port?', kind: 'text' },
        { text: 'Ship today?', kind: 'confirm' }
      ]
    })
    const other = await svc.raise({ task: 'other', askedBy: 'developer', text: 'keep me?' })
    expect(await svc.isTaskPending('Build API')).toBe(true)

    setClock(2000)
    const withdrawn = await svc.withdrawForTask(' build api ', '  task cancelled  ')
    expect(withdrawn.map((question) => question.id)).toEqual([first.id, second.id])
    expect(withdrawn.every((question) => question.status === 'withdrawn' && question.answer === 'task cancelled')).toBe(true)
    expect(withdrawn.every((question) => question.answeredAt === 2000)).toBe(true)
    expect(await svc.isTaskPending('Build API')).toBe(false)
    expect(changes).toHaveLength(3)
    expect(files.size).toBe(1)

    const stored = parseQuestions(JSON.parse(files.get(FILE_A) ?? 'null'))
    expect(stored.map((question) => question.status)).toEqual(['withdrawn', 'withdrawn', 'open'])
    expect(stored[2]).toEqual(other)
  })

  it('D104: writes nothing when the task has no open question', async () => {
    const { svc, changes, writes, errors } = hub()
    const raised = await svc.raise({ task: 'task', askedBy: 'developer', text: 'why?' })
    await svc.answer(raised.id, 'because')
    const before = writes.length

    await expect(svc.withdrawForTask('task', 'released')).resolves.toEqual([])
    expect(writes).toHaveLength(before)
    expect(changes).toHaveLength(2)
    expect(errors).toEqual([])
    expect((await svc.list())[0].status).toBe('answered')
  })

  it('D122: persists a flow approval and its expiry, and lists it once expired', async () => {
    const { svc, files } = hub()
    const flow = { taskId: 't1', step: 1, attempt: 2 }
    const single = await svc.raise({ task: 't1', askedBy: 'pm', text: 'Go?', flow, expiresAt: 1500 })
    const [batch] = await svc.raiseBatch({
      task: 't1',
      askedBy: 'pm',
      questions: [{ text: 'Still go?', kind: 'confirm' }],
      flow,
      expiresAt: 2500
    })
    expect(single).toMatchObject({ flow, expiresAt: 1500 })
    expect(batch).toMatchObject({ flow, expiresAt: 2500 })

    // A fresh hub reading the file keeps both fields: an old file without them still loads.
    const stored = parseQuestions(JSON.parse(files.get(FILE_A) ?? 'null'))
    expect(stored.map((question) => question.expiresAt)).toEqual([1500, 2500])
    expect(stored[0].flow).toEqual(flow)

    expect((await svc.expired(1400)).map((question) => question.id)).toEqual([])
    expect((await svc.expired(1500)).map((question) => question.id)).toEqual([single.id])
    expect((await svc.expired(3000)).map((question) => question.id)).toEqual([single.id, batch.id])
  })
})
