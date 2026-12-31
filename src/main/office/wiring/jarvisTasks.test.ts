// Office mode (D105): the task tools Jarvis calls.

import { describe, expect, it } from 'vitest'

import {
  CONFIG_PATH,
  QUESTIONS_PATH,
  readTasks,
  repo,
  session,
  settingsText,
  setup,
  storedTask,
  turn,
  writeTasks
} from './testHelpers'

describe('createOfficeWiring D105 Jarvis API', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })

  it('submits a task with a repo named case-insensitively', async () => {
    const { wiring, files } = setup({ sessions: [techLead], repos: [repo('r1', 'Shop', 'C:\\src\\shop')] })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    await wiring.start()

    const text = await wiring.jarvis.submitTask({ title: 'Dark mode', description: 'Theme.', repo: 'shop' })

    expect(text).toMatch(/^Task .+ was sent to PM\.$/)
    expect(readTasks(files)[0]?.repoId).toBe('r1')
  })

  it('saves a Jarvis task in the backlog when asked, and refuses an unknown repo', async () => {
    const { wiring, files, toolCalls } = setup({ repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    await wiring.start()

    const text = await wiring.jarvis.submitTask({ title: 'Later', description: 'Someday.', backlog: true })
    expect(text).toContain('is in the backlog')
    expect(readTasks(files)[0]?.status).toBe('backlog')
    expect(toolCalls).toEqual([])

    await expect(wiring.jarvis.submitTask({ title: 'X', description: 'Y', repo: 'nope' })).rejects.toThrow(
      'That repository is not one of the office repos.'
    )
  })

  it('lists the tasks one line each, with the pause, priority and cost badges', async () => {
    const { wiring, files } = setup({
      sessions: [session({ id: 'dev-1', name: 'Ada', officeRole: 'developer' })],
      turns: { 'dev-1': [turn('dev-1', 5, 0.5)] }
    })
    writeTasks(files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        developerSession: 'dev-1',
        updatedAt: 10,
        paused: { reason: 'restart', at: 3 },
        priority: 2
      }),
      storedTask({ id: 't-2', title: 'Backlog idea', status: 'backlog', updatedAt: 5 }),
      storedTask({ id: 't-3', title: 'Closed', status: 'done', updatedAt: 1 })
    ])
    await wiring.start()

    const open = await wiring.jarvis.listTasks(false)
    expect(open).toContain('t-1 [in-progress] Dark mode — paused: restart, priority 2, $0.50')
    expect(open).toContain('t-2 [backlog] Backlog idea — backlog')
    expect(open).not.toContain('t-3')

    const all = await wiring.jarvis.listTasks(true)
    expect(all).toContain('t-3 [done] Closed')
  })

  it('runs an action on a task named by its exact title and refuses an ambiguous title', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [techLead] })
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'planning', updatedAt: 10 }),
      storedTask({ id: 't-2', title: 'Same name', status: 'planning', updatedAt: 5 }),
      storedTask({ id: 't-3', title: 'Same name', status: 'planning', updatedAt: 4 })
    ])
    await wiring.start()

    const text = await wiring.jarvis.taskAction('dark mode', 'nudge')
    expect(text).toBe('Task t-1: nudge done.')
    expect(toolCalls.filter((call) => call.name === 'send_prompt')).toHaveLength(1)

    await expect(wiring.jarvis.taskAction('Same name', 'nudge')).rejects.toThrow(/More than one task/)
    await expect(wiring.jarvis.taskAction('nope', 'nudge')).rejects.toThrow(/No task with the id or exact title/)
  })

  it('lists the open questions with their options and recommended answer, and answers one', async () => {
    const { wiring, files } = setup()
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'planning' })])
    files.set(
      QUESTIONS_PATH,
      JSON.stringify({
        version: 1,
        questions: [
          {
            id: 'q1',
            task: 't-1',
            askedBy: 'techlead',
            text: 'Which theme?',
            context: '',
            status: 'open',
            createdAt: 1,
            kind: 'single',
            options: [
              { id: 'a', label: 'Dark' },
              { id: 'b', label: 'Light' }
            ],
            recommended: 'a'
          }
        ]
      })
    )
    await wiring.start()

    const list = await wiring.jarvis.listQuestions()
    expect(list).toContain('q1 [single] Which theme?')
    expect(list).toContain('a: Dark | b: Light')
    expect(list).toContain('recommended: a')

    const text = await wiring.jarvis.answerQuestion('q1', ['a'], '')
    expect(text).toBe('Answer saved for question q1.')
    const questions = (JSON.parse(files.get(QUESTIONS_PATH) ?? '{}') as { questions: { id: string; status: string }[] })
      .questions
    expect(questions.find((question) => question.id === 'q1')?.status).toBe('answered')
  })
})
