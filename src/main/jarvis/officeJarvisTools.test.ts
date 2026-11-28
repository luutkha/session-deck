// Office mode (D103, D105): unit tests for Jarvis's Office tools. Office is looked up at call time, because it is
// created after Jarvis; the tools only trim what the model gave and hand it to the Office API. Land and cancel are the
// two actions the person answers Yes/No for.
import { describe, expect, it, vi } from 'vitest'
import type { OfficeTaskAction } from '../../shared/officeTypes'
import { OFFICE_TASK_ACTIONS } from '../../shared/officeTypes'
import type { OfficeJarvisDeps } from '../office/officeContract'
import type { ConfirmRequest } from './jarvisTools'
import { createOfficeJarvisTools } from './officeJarvisTools'

function setup() {
  const startBuild = vi.fn(async (folder: string): Promise<string> => `instructions for ${folder}`)
  const finishBuild = vi.fn(
    async (folder: string, summary: string): Promise<string> => `saved ${folder} (${String(summary.length)} chars)`
  )
  const submitTask = vi.fn(
    async (input: {
      readonly title: string
      readonly description: string
      readonly repo?: string
      readonly backlog?: boolean
    }): Promise<string> => `Sent "${input.title}" to the Tech Lead.`
  )
  const listTasks = vi.fn(async (includeFinished: boolean): Promise<string> => (includeFinished ? 'all tasks' : 'open tasks'))
  const taskAction = vi.fn(async (task: string, action: OfficeTaskAction): Promise<string> => `${action} ${task}`)
  const listQuestions = vi.fn(async (): Promise<string> => '- q1: open, "Which port?"')
  const answerQuestion = vi.fn(
    async (questionId: string, selected: readonly string[], text: string): Promise<string> =>
      `answered ${questionId} (${selected.join(',')}) ${text}`
  )
  const api: OfficeJarvisDeps = {
    startBuild,
    finishBuild,
    submitTask,
    listTasks,
    taskAction,
    listQuestions,
    answerQuestion
  }
  const confirm = vi.fn(async (_request: ConfirmRequest): Promise<boolean> => true)
  const tools = createOfficeJarvisTools(() => api, confirm)
  const tool = (name: string) => {
    const found = tools.find((candidate) => candidate.name === name)
    if (found === undefined) throw new Error(`the ${name} tool is missing`)
    return found
  }
  return { tools, api, confirm, tool, startBuild, finishBuild, submitTask, listTasks, taskAction, listQuestions, answerQuestion }
}

describe('createOfficeJarvisTools', () => {
  it('has the two knowledge tools and the five team tools', () => {
    const { tools } = setup()
    expect(tools.map((tool) => tool.name)).toEqual([
      'office_build_knowledge',
      'office_knowledge_done',
      'office_submit_task',
      'office_list_tasks',
      'office_task_action',
      'office_list_questions',
      'office_answer_question'
    ])
    for (const tool of tools) {
      expect(tool.description.length).toBeGreaterThan(20)
      expect(tool.inputSchema).toMatchObject({ type: 'object' })
    }
  })

  it('starts a build with the trimmed folder and returns the instructions', async () => {
    const { tool, startBuild } = setup()
    const answer = await tool('office_build_knowledge').run({ folder: '  C:\\work\\app  ' })
    expect(answer).toBe('instructions for C:\\work\\app')
    expect(startBuild).toHaveBeenCalledTimes(1)
    expect(startBuild.mock.calls[0]?.[0]).toBe('C:\\work\\app')
  })

  it('finishes a build with the trimmed folder and summary', async () => {
    const { tool, finishBuild } = setup()
    const answer = await tool('office_knowledge_done').run({ folder: ' C:\\work\\app ', summary: '  Wrote the schema notes.  ' })
    expect(answer).toBe('saved C:\\work\\app (23 chars)')
    expect(finishBuild).toHaveBeenCalledTimes(1)
    expect(finishBuild.mock.calls[0]).toEqual(['C:\\work\\app', 'Wrote the schema notes.'])
  })

  it('clips the summary to 2000 characters', async () => {
    const { tool, finishBuild } = setup()
    await tool('office_knowledge_done').run({ folder: 'C:\\work\\app', summary: 's'.repeat(2500) })
    const saved = finishBuild.mock.calls[0]?.[1]
    expect(saved).toHaveLength(2000)
    expect(saved?.endsWith('s')).toBe(true)
  })

  it('keeps a summary of exactly 2000 characters', async () => {
    const { tool, finishBuild } = setup()
    await tool('office_knowledge_done').run({ folder: 'C:\\work\\app', summary: 's'.repeat(2000) })
    expect(finishBuild.mock.calls[0]?.[1]).toHaveLength(2000)
  })

  it('needs both arguments of the knowledge tools', async () => {
    const { tool, startBuild, finishBuild } = setup()
    await expect(tool('office_build_knowledge').run({})).rejects.toThrow('"folder" is required.')
    await expect(tool('office_knowledge_done').run({ folder: 'C:\\work\\app' })).rejects.toThrow('"summary" is required.')
    expect(startBuild).not.toHaveBeenCalled()
    expect(finishBuild).not.toHaveBeenCalled()
  })
})

describe('office_submit_task', () => {
  it('submits trimmed text with the repo and the backlog flag', async () => {
    const { tool, submitTask } = setup()
    const answer = await tool('office_submit_task').run({
      title: ' Add health check ',
      description: ' Add /health and a test. ',
      repo: ' app ',
      backlog: true
    })

    expect(answer).toBe('Sent "Add health check" to the Tech Lead.')
    expect(submitTask).toHaveBeenCalledTimes(1)
    expect(submitTask.mock.calls[0]?.[0]).toEqual({
      title: 'Add health check',
      description: 'Add /health and a test.',
      repo: 'app',
      backlog: true
    })
  })

  it('leaves repo and backlog out when they are not given', async () => {
    const { tool, submitTask } = setup()
    await tool('office_submit_task').run({ title: 'Add health check', description: 'Add /health.' })

    expect(submitTask.mock.calls[0]?.[0]).toEqual({ title: 'Add health check', description: 'Add /health.' })
  })

  it('needs a title and a description', async () => {
    const { tool, submitTask } = setup()
    await expect(tool('office_submit_task').run({ title: '   ', description: 'Add it.' })).rejects.toThrow(
      '"title" is required.'
    )
    await expect(tool('office_submit_task').run({ title: 'Build' })).rejects.toThrow('"description" is required.')
    expect(submitTask).not.toHaveBeenCalled()
  })

  it('tells the model that a repeating chore fits a Jarvis schedule', () => {
    const { tool } = setup()
    expect(tool('office_submit_task').description).toContain('schedule_add')
  })
})

describe('office_list_tasks', () => {
  it('lists the open tasks and adds the finished ones only when asked', async () => {
    const { tool, listTasks } = setup()
    expect(await tool('office_list_tasks').run({})).toBe('open tasks')
    expect(await tool('office_list_tasks').run({ include_finished: true })).toBe('all tasks')
    expect(listTasks.mock.calls.map((call) => call[0])).toEqual([false, true])
  })

  it('rejects a flag that is not true or false', async () => {
    const { tool, listTasks } = setup()
    await expect(tool('office_list_tasks').run({ include_finished: 'yes' })).rejects.toThrow(
      '"include_finished" must be true or false.'
    )
    expect(listTasks).not.toHaveBeenCalled()
  })
})

describe('office_task_action', () => {
  it('runs an action that needs no confirmation with the trimmed task', async () => {
    const { tool, taskAction, confirm } = setup()
    expect(await tool('office_task_action').run({ task: ' t1 ', action: 'retry' })).toBe('retry t1')
    expect(confirm).not.toHaveBeenCalled()
    expect(taskAction.mock.calls[0]).toEqual(['t1', 'retry'])
  })

  it('asks before a merge and runs it on a Yes', async () => {
    const { tool, taskAction, confirm } = setup()
    expect(await tool('office_task_action').run({ task: 't1', action: 'land' })).toBe('land t1')
    expect(confirm).toHaveBeenCalledTimes(1)
    const request = confirm.mock.calls[0]?.[0]
    expect(request?.title).toContain('merge')
    expect(request?.message).toContain('t1')
    expect(request?.confirmLabel).toBe('Merge')
    expect(taskAction.mock.calls[0]).toEqual(['t1', 'land'])
  })

  it('asks before a cancel and stops on a No', async () => {
    const { tool, taskAction, confirm } = setup()
    confirm.mockResolvedValueOnce(false)
    expect(await tool('office_task_action').run({ task: 'Build API', action: 'cancel' })).toBe('The user declined.')
    expect(confirm.mock.calls[0]?.[0].confirmLabel).toBe('Cancel')
    expect(taskAction).not.toHaveBeenCalled()
  })

  it('does not run a merge the user declined', async () => {
    const { tool, taskAction, confirm } = setup()
    confirm.mockResolvedValueOnce(false)
    expect(await tool('office_task_action').run({ task: 't1', action: 'land' })).toBe('The user declined.')
    expect(taskAction).not.toHaveBeenCalled()
  })

  it('runs a cancel the user confirmed', async () => {
    const { tool, taskAction } = setup()
    expect(await tool('office_task_action').run({ task: 't1', action: 'cancel' })).toBe('cancel t1')
    expect(taskAction.mock.calls[0]).toEqual(['t1', 'cancel'])
  })

  it('rejects an unknown action and lists the real ones', async () => {
    const { tool, taskAction } = setup()
    await expect(tool('office_task_action').run({ task: 't1', action: 'merge' })).rejects.toThrow(
      `"action" must be one of ${OFFICE_TASK_ACTIONS.join(', ')}.`
    )
    expect(taskAction).not.toHaveBeenCalled()
  })
})

describe('office_list_questions and office_answer_question', () => {
  it('lists the questions as Office gives them', async () => {
    const { tool, listQuestions } = setup()
    expect(await tool('office_list_questions').run({})).toBe('- q1: open, "Which port?"')
    expect(listQuestions).toHaveBeenCalledTimes(1)
  })

  it('answers with the option ids, the text or both', async () => {
    const { tool, answerQuestion } = setup()
    expect(await tool('office_answer_question').run({ question_id: ' q1 ', selected: ['pg', ' pg ', ' '] })).toBe(
      'answered q1 (pg) '
    )
    expect(await tool('office_answer_question').run({ question_id: 'q2', text: '  use 8080  ' })).toBe('answered q2 () use 8080')
    expect(await tool('office_answer_question').run({ question_id: 'q3', selected: ['yes'], text: 'ship it' })).toBe(
      'answered q3 (yes) ship it'
    )
    expect(answerQuestion.mock.calls.map((call) => [call[0], call[1], call[2]])).toEqual([
      ['q1', ['pg'], ''],
      ['q2', [], 'use 8080'],
      ['q3', ['yes'], 'ship it']
    ])
  })

  it('refuses an answer with neither an option nor text', async () => {
    const { tool, answerQuestion } = setup()
    await expect(tool('office_answer_question').run({ question_id: 'q1' })).rejects.toThrow(
      'Give "selected" (option ids) or "text" to answer with.'
    )
    await expect(tool('office_answer_question').run({ question_id: 'q1', selected: ['  '], text: '   ' })).rejects.toThrow(
      'Give "selected" (option ids) or "text" to answer with.'
    )
    expect(answerQuestion).not.toHaveBeenCalled()
  })

  it('rejects a selected list that is not a list of ids', async () => {
    const { tool, answerQuestion } = setup()
    await expect(tool('office_answer_question').run({ question_id: 'q1', selected: 'pg' })).rejects.toThrow(
      '"selected" must be a list of option ids.'
    )
    expect(answerQuestion).not.toHaveBeenCalled()
  })
})

describe('Office is looked up at call time', () => {
  it('says Office is not running when it is missing', async () => {
    const confirm = vi.fn(async (): Promise<boolean> => true)
    const tools = createOfficeJarvisTools(() => undefined, confirm)
    // Valid arguments, so each tool reaches the lookup instead of failing on its own validation first.
    const args: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
      office_build_knowledge: { folder: 'C:\\work\\app' },
      office_knowledge_done: { folder: 'C:\\work\\app', summary: 'done' },
      office_submit_task: { title: 'Build API', description: 'Add it.' },
      office_task_action: { task: 't1', action: 'land' },
      office_answer_question: { question_id: 'q1', text: 'yes' }
    }
    for (const tool of tools) {
      await expect(tool.run(args[tool.name] ?? {})).rejects.toThrow('Office mode is not running.')
    }
    expect(confirm).not.toHaveBeenCalled()
  })

  it('finds an Office created after the tools', async () => {
    let api: OfficeJarvisDeps | undefined
    const confirm = vi.fn(async (): Promise<boolean> => true)
    const tools = createOfficeJarvisTools(() => api, confirm)
    const submit = tools.find((tool) => tool.name === 'office_submit_task')
    await expect(submit?.run({ title: 'Build', description: 'Do it.' })).rejects.toThrow('Office mode is not running.')

    const submitTask = vi.fn(async (): Promise<string> => 'Task t1 sent to the Tech Lead.')
    api = {
      startBuild: async () => 'instructions',
      finishBuild: async () => 'done',
      submitTask,
      listTasks: async () => 'open tasks',
      taskAction: async () => 'done',
      listQuestions: async () => 'no questions',
      answerQuestion: async () => 'answered'
    }
    expect(await submit?.run({ title: 'Build', description: 'Do it.' })).toBe('Task t1 sent to the Tech Lead.')
    expect(submitTask).toHaveBeenCalledTimes(1)
  })
})
