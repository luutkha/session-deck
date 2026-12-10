// Office mode (D103, D105, D109): unit tests for Jarvis's Office tools. Office is looked up at call time, because it is
// created after Jarvis; the tools only trim what the model gave and hand it to the Office API. Land and cancel are the
// two task actions the person answers Yes/No for; D109 adds the rest of the Office screen and its own confirmations.
import { describe, expect, it, vi } from 'vitest'
import type { OfficeTaskAction } from '../../shared/officeTypes'
import { OFFICE_DEVELOPER_AGENTS, OFFICE_TASK_ACTIONS } from '../../shared/officeTypes'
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
      readonly intent?: 'build' | 'test'
      readonly ticketId?: string
      readonly acceptance?: readonly string[]
    }): Promise<string> => `Sent "${input.title}" to PM.`
  )
  const listTasks = vi.fn(async (includeFinished: boolean): Promise<string> => (includeFinished ? 'all tasks' : 'open tasks'))
  const taskAction = vi.fn(async (task: string, action: OfficeTaskAction): Promise<string> => `${action} ${task}`)
  const listQuestions = vi.fn(async (): Promise<string> => '- q1: open, "Which port?"')
  const answerQuestion = vi.fn(
    async (questionId: string, selected: readonly string[], text: string): Promise<string> =>
      `answered ${questionId} (${selected.join(',')}) ${text}`
  )
  const getState = vi.fn(async (): Promise<string> => 'Office state')
  const getSettings = vi.fn(async (): Promise<string> => '{"budget":{}}')
  const updateSettings = vi.fn(
    async (patch: Readonly<Record<string, unknown>>): Promise<string> => `changed ${Object.keys(patch).join(',')}`
  )
  const setRole = vi.fn(
    async (role: string, fields: Readonly<Record<string, unknown>>): Promise<string> => `set ${role} ${JSON.stringify(fields)}`
  )
  const resetRole = vi.fn(async (role: string): Promise<string> => `reset ${role}`)
  const startTeam = vi.fn(async (): Promise<string> => 'team started')
  const resetTeam = vi.fn(async (): Promise<string> => 'team reset')
  const freshAdvisor = vi.fn(async (role: string): Promise<string> => `fresh ${role}`)
  const createDeveloper = vi.fn(
    async (name: string, repo?: string, agent?: string): Promise<string> => `developer ${name} ${repo ?? ''} ${agent ?? ''}`
  )
  const setDeveloperConfig = vi.fn(
    async (developer: string, config: { readonly model: string; readonly extraInstructions: string } | null): Promise<string> =>
      config === null ? `defaults ${developer}` : `config ${developer} ${config.model}`
  )
  const cleanupDeveloper = vi.fn(async (developer: string): Promise<string> => `cleanup ${developer}`)
  const addRepo = vi.fn(async (folder: string): Promise<string> => `added ${folder}`)
  const removeRepo = vi.fn(async (repo: string): Promise<string> => `removed ${repo}`)
  const importIssues = vi.fn(async (repo: string): Promise<string> => `imported ${repo}`)
  const planFeedback = vi.fn(async (task: string, text: string): Promise<string> => `feedback ${task} ${text}`)
  const setPriority = vi.fn(async (task: string, priority: number): Promise<string> => `priority ${task} ${priority}`)
  const readReport = vi.fn(async (task: string): Promise<string> => `report ${task}`)
  const saveTaskTemplate = vi.fn(async (task: string): Promise<string> => `template ${task}`)
  const taskTemplates = vi.fn(
    async (deleteId?: string): Promise<string> => (deleteId === undefined ? 'templates' : `deleted ${deleteId}`)
  )
  const releaseNotes = vi.fn(async (days: number): Promise<string> => `notes ${days}`)
  const dismissErrors = vi.fn(async (): Promise<string> => 'errors cleared')
  const exportConfig = vi.fn(async (path: string): Promise<string> => `exported ${path}`)
  const importConfig = vi.fn(async (path: string, apply: boolean): Promise<string> => `${apply ? 'applied' : 'preview'} ${path}`)
  const api: OfficeJarvisDeps = {
    startBuild,
    finishBuild,
    submitTask,
    listTasks,
    taskAction,
    listQuestions,
    answerQuestion,
    getState,
    getSettings,
    updateSettings,
    setRole,
    resetRole,
    startTeam,
    resetTeam,
    freshAdvisor,
    createDeveloper,
    setDeveloperConfig,
    cleanupDeveloper,
    addRepo,
    removeRepo,
    importIssues,
    planFeedback,
    setPriority,
    readReport,
    saveTaskTemplate,
    taskTemplates,
    releaseNotes,
    dismissErrors,
    exportConfig,
    importConfig
  }
  const confirm = vi.fn(async (_request: ConfirmRequest): Promise<boolean> => true)
  const tools = createOfficeJarvisTools(() => api, confirm)
  const tool = (name: string) => {
    const found = tools.find((candidate) => candidate.name === name)
    if (found === undefined) throw new Error(`the ${name} tool is missing`)
    return found
  }
  return {
    tools,
    api,
    confirm,
    tool,
    startBuild,
    finishBuild,
    submitTask,
    listTasks,
    taskAction,
    listQuestions,
    answerQuestion,
    getState,
    getSettings,
    updateSettings,
    setRole,
    resetRole,
    startTeam,
    resetTeam,
    freshAdvisor,
    createDeveloper,
    setDeveloperConfig,
    cleanupDeveloper,
    addRepo,
    removeRepo,
    importIssues,
    planFeedback,
    setPriority,
    readReport,
    saveTaskTemplate,
    taskTemplates,
    releaseNotes,
    dismissErrors,
    exportConfig,
    importConfig
  }
}

describe('createOfficeJarvisTools', () => {
  it('has the two knowledge tools, the five team tools and the D109 controls', () => {
    const { tools } = setup()
    expect(tools.map((tool) => tool.name)).toEqual([
      'office_build_knowledge',
      'office_knowledge_done',
      'office_submit_task',
      'office_list_tasks',
      'office_task_action',
      'office_list_questions',
      'office_answer_question',
      'office_get_state',
      'office_get_settings',
      'office_update_settings',
      'office_set_role',
      'office_reset_role',
      'office_team',
      'office_repo',
      'office_task_more',
      'office_task_templates',
      'office_release_notes',
      'office_dismiss_errors',
      'office_config_file'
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

    expect(answer).toBe('Sent "Add health check" to PM.')
    expect(submitTask).toHaveBeenCalledTimes(1)
    expect(submitTask.mock.calls[0]?.[0]).toEqual({
      title: 'Add health check',
      description: 'Add /health and a test.',
      repo: 'app',
      backlog: true
    })
  })

  it('passes intent and ticket_id when given', async () => {
    const { tool, submitTask } = setup()
    await tool('office_submit_task').run({
      title: 'Retest SHGHL-9',
      description: 'Run the regression suite.',
      intent: 'test',
      ticket_id: 'SHGHL-9'
    })

    expect(submitTask.mock.calls[0]?.[0]).toEqual({
      title: 'Retest SHGHL-9',
      description: 'Run the regression suite.',
      intent: 'test',
      ticketId: 'SHGHL-9'
    })
  })

  it('leaves repo and backlog out when they are not given', async () => {
    const { tool, submitTask } = setup()
    await tool('office_submit_task').run({ title: 'Add health check', description: 'Add /health.' })

    expect(submitTask.mock.calls[0]?.[0]).toEqual({ title: 'Add health check', description: 'Add /health.' })
  })

  it('passes acceptance criteria trimmed and without blanks (D120)', async () => {
    const { tool, submitTask } = setup()
    await tool('office_submit_task').run({
      title: 'Dark mode',
      description: 'Add the theme toggle.',
      acceptance: ['  The toggle works ', '', 'It survives a restart']
    })

    expect(submitTask.mock.calls[0]?.[0]).toEqual({
      title: 'Dark mode',
      description: 'Add the theme toggle.',
      acceptance: ['The toggle works', 'It survives a restart']
    })
  })

  it('refuses acceptance criteria that are not a list of text (D120)', async () => {
    const { tool, submitTask } = setup()
    await expect(
      tool('office_submit_task').run({ title: 'Dark mode', description: 'Add it.', acceptance: 'The toggle works' })
    ).rejects.toThrow(/acceptance criteria must be a list of text/)
    await expect(
      tool('office_submit_task').run({ title: 'Dark mode', description: 'Add it.', acceptance: ['ok', 3] })
    ).rejects.toThrow(/Every acceptance criterion must be text/)
    expect(submitTask).not.toHaveBeenCalled()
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
      office_answer_question: { question_id: 'q1', text: 'yes' },
      office_update_settings: { patch: {} },
      office_set_role: { role: 'ba', title: 'Business Analyst' },
      office_reset_role: { role: 'ba' },
      office_team: { action: 'start' },
      office_repo: { action: 'add', folder: 'C:\\work\\repo' },
      office_task_more: { action: 'read_report', task: 't1' },
      office_config_file: { action: 'export', path: 'C:\\work\\office.json' }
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

    const submitTask = vi.fn(async (): Promise<string> => 'Task t1 was sent to PM.')
    api = {
      startBuild: async () => 'instructions',
      finishBuild: async () => 'done',
      submitTask,
      listTasks: async () => 'open tasks',
      taskAction: async () => 'done',
      listQuestions: async () => 'no questions',
      answerQuestion: async () => 'answered',
      getState: async () => 'state',
      getSettings: async () => '{}',
      updateSettings: async () => 'changed',
      setRole: async () => 'set',
      resetRole: async () => 'reset',
      startTeam: async () => 'started',
      resetTeam: async () => 'reset',
      freshAdvisor: async () => 'fresh',
      createDeveloper: async () => 'developer',
      setDeveloperConfig: async () => 'config',
      cleanupDeveloper: async () => 'cleanup',
      addRepo: async () => 'added',
      removeRepo: async () => 'removed',
      importIssues: async () => 'imported',
      planFeedback: async () => 'feedback',
      setPriority: async () => 'priority',
      readReport: async () => 'report',
      saveTaskTemplate: async () => 'template',
      taskTemplates: async () => 'templates',
      releaseNotes: async () => 'notes',
      dismissErrors: async () => 'cleared',
      exportConfig: async () => 'exported',
      importConfig: async () => 'imported'
    }
    expect(await submit?.run({ title: 'Build', description: 'Do it.' })).toBe('Task t1 was sent to PM.')
    expect(submitTask).toHaveBeenCalledTimes(1)
  })
})

describe('office_get_state, office_get_settings and office_update_settings', () => {
  it('returns the state and the settings as Office gives them', async () => {
    const { tool, getState, getSettings } = setup()
    expect(await tool('office_get_state').run({})).toBe('Office state')
    expect(await tool('office_get_settings').run({})).toBe('{"budget":{}}')
    expect(getState).toHaveBeenCalledTimes(1)
    expect(getSettings).toHaveBeenCalledTimes(1)
  })

  it('passes the settings patch through and rejects one that is not an object', async () => {
    const { tool, updateSettings } = setup()
    const patch = { workflow: { approvePlan: true }, budget: { perTaskUsd: 5 } }
    expect(await tool('office_update_settings').run({ patch })).toBe('changed workflow,budget')
    expect(updateSettings.mock.calls[0]).toEqual([patch])
    await expect(tool('office_update_settings').run({ patch: ['workflow'] })).rejects.toThrow(
      '"patch" must be an object, like {"workflow": {"approvePlan": true}}.'
    )
    await expect(tool('office_update_settings').run({})).rejects.toThrow('"patch" is required.')
    expect(updateSettings).toHaveBeenCalledTimes(1)
  })

  it('tells the model to change settings through the tool, not the files', () => {
    const { tool } = setup()
    expect(tool('office_update_settings').description).toContain('instead of editing the office files')
  })
})

describe('office_set_role and office_reset_role', () => {
  it('maps snake_case to the contract and sets only the fields given', async () => {
    const { tool, setRole } = setup()
    const answer = await tool('office_set_role').run({
      role: ' sa ',
      title: ' Solution Architect ',
      summary: ' Owns the design. ',
      system_prompt: ' You design. ',
      hub_folder: ' sa ',
      may_ask: ['ba', ' ba ', ' ', 'dba'],
      agent: 'opencode',
      model: ' sonnet '
    })
    expect(answer).toContain('set sa')
    expect(setRole.mock.calls[0]).toEqual([
      'sa',
      {
        title: 'Solution Architect',
        summary: 'Owns the design.',
        systemPrompt: 'You design.',
        hubFolder: 'sa',
        mayAsk: ['ba', 'dba'],
        agent: 'opencode',
        model: 'sonnet'
      }
    ])
    await tool('office_set_role').run({ role: 'custom-writer', title: 'Writer' })
    expect(setRole.mock.calls[1]).toEqual(['custom-writer', { title: 'Writer' }])
  })

  it('rejects an agent that is not one of the contract values', async () => {
    const { tool, setRole } = setup()
    await expect(tool('office_set_role').run({ role: 'ba', agent: 'gpt' })).rejects.toThrow(
      `"agent" must be one of ${OFFICE_DEVELOPER_AGENTS.join(', ')}.`
    )
    expect(setRole).not.toHaveBeenCalled()
  })

  it('resets a built-in role without asking', async () => {
    const { tool, resetRole, confirm } = setup()
    expect(await tool('office_reset_role').run({ role: ' ba ' })).toBe('reset ba')
    expect(confirm).not.toHaveBeenCalled()
    expect(resetRole.mock.calls[0]).toEqual(['ba'])
  })

  it('asks before deleting a custom role and stops on a No', async () => {
    const { tool, resetRole, confirm } = setup()
    confirm.mockResolvedValueOnce(false)
    expect(await tool('office_reset_role').run({ role: 'custom-writer' })).toBe('The user declined.')
    expect(confirm.mock.calls[0]?.[0].confirmLabel).toBe('Delete')
    expect(confirm.mock.calls[0]?.[0].message).toContain('custom-writer')
    expect(resetRole).not.toHaveBeenCalled()
  })

  it('deletes a custom role on a Yes', async () => {
    const { tool, resetRole } = setup()
    expect(await tool('office_reset_role').run({ role: 'custom-writer' })).toBe('reset custom-writer')
    expect(resetRole.mock.calls[0]).toEqual(['custom-writer'])
  })
})

describe('office_team', () => {
  it('starts the team', async () => {
    const { tool, startTeam } = setup()
    expect(await tool('office_team').run({ action: 'start' })).toBe('team started')
    expect(startTeam).toHaveBeenCalledTimes(1)
  })

  it('gives an adviser a fresh conversation', async () => {
    const { tool, freshAdvisor } = setup()
    expect(await tool('office_team').run({ action: 'fresh_adviser', role: ' sa ' })).toBe('fresh sa')
    expect(freshAdvisor.mock.calls[0]).toEqual(['sa'])
  })

  it('creates a developer with the name, repo and agent given', async () => {
    const { tool, createDeveloper } = setup()
    expect(await tool('office_team').run({ action: 'create_developer', name: ' Ada ', repo: ' app ', agent: 'opencode' })).toBe(
      'developer Ada app opencode'
    )
    expect(createDeveloper.mock.calls[0]).toEqual(['Ada', 'app', 'opencode'])
    await tool('office_team').run({ action: 'create_developer', name: 'Bob' })
    expect(createDeveloper.mock.calls[1]).toEqual(['Bob', undefined, undefined])
  })

  it('sets a developer model and extra instructions, or resets them', async () => {
    const { tool, setDeveloperConfig } = setup()
    expect(
      await tool('office_team').run({
        action: 'developer_settings',
        developer: ' Ada ',
        model: ' sonnet ',
        extra_instructions: ' Be quick. '
      })
    ).toBe('config Ada sonnet')
    expect(setDeveloperConfig.mock.calls[0]).toEqual(['Ada', { model: 'sonnet', extraInstructions: 'Be quick.' }])
    expect(await tool('office_team').run({ action: 'developer_settings', developer: 'Ada', reset: true })).toBe('defaults Ada')
    expect(setDeveloperConfig.mock.calls[1]).toEqual(['Ada', null])
  })

  it('asks before cleaning up a developer and stops on a No', async () => {
    const { tool, cleanupDeveloper, confirm } = setup()
    confirm.mockResolvedValueOnce(false)
    expect(await tool('office_team').run({ action: 'cleanup_developer', developer: 'Ada' })).toBe('The user declined.')
    expect(confirm.mock.calls[0]?.[0].confirmLabel).toBe('Clean up')
    expect(cleanupDeveloper).not.toHaveBeenCalled()
  })

  it('cleans up a developer on a Yes', async () => {
    const { tool, cleanupDeveloper } = setup()
    expect(await tool('office_team').run({ action: 'cleanup_developer', developer: 'Ada' })).toBe('cleanup Ada')
    expect(cleanupDeveloper.mock.calls[0]).toEqual(['Ada'])
  })

  it('rejects an unknown action and a missing argument', async () => {
    const { tool, startTeam, freshAdvisor } = setup()
    await expect(tool('office_team').run({ action: 'hire' })).rejects.toThrow(
      '"action" must be one of start, reset_advisers, fresh_adviser, create_developer, developer_settings, cleanup_developer.'
    )
    await expect(tool('office_team').run({ action: 'fresh_adviser' })).rejects.toThrow('"role" is required.')
    expect(startTeam).not.toHaveBeenCalled()
    expect(freshAdvisor).not.toHaveBeenCalled()
  })
})

describe('office_repo', () => {
  it('adds a repo folder', async () => {
    const { tool, addRepo } = setup()
    expect(await tool('office_repo').run({ action: 'add', folder: ' C:\\work\\app ' })).toBe('added C:\\work\\app')
    expect(addRepo.mock.calls[0]).toEqual(['C:\\work\\app'])
  })

  it('imports issues without asking', async () => {
    const { tool, importIssues, confirm } = setup()
    expect(await tool('office_repo').run({ action: 'import_issues', repo: ' app ' })).toBe('imported app')
    expect(confirm).not.toHaveBeenCalled()
    expect(importIssues.mock.calls[0]).toEqual(['app'])
  })

  it('asks before removing a repo and stops on a No', async () => {
    const { tool, removeRepo, confirm } = setup()
    confirm.mockResolvedValueOnce(false)
    expect(await tool('office_repo').run({ action: 'remove', repo: 'app' })).toBe('The user declined.')
    expect(confirm.mock.calls[0]?.[0].confirmLabel).toBe('Remove')
    expect(removeRepo).not.toHaveBeenCalled()
  })

  it('removes a repo on a Yes', async () => {
    const { tool, removeRepo } = setup()
    expect(await tool('office_repo').run({ action: 'remove', repo: 'app' })).toBe('removed app')
    expect(removeRepo.mock.calls[0]).toEqual(['app'])
  })

  it('rejects an unknown action, a missing folder and a missing repo', async () => {
    const { tool, addRepo, removeRepo } = setup()
    await expect(tool('office_repo').run({ action: 'sync' })).rejects.toThrow(
      '"action" must be one of add, remove, import_issues.'
    )
    await expect(tool('office_repo').run({ action: 'add' })).rejects.toThrow('"folder" is required.')
    await expect(tool('office_repo').run({ action: 'remove' })).rejects.toThrow('"repo" is required.')
    expect(addRepo).not.toHaveBeenCalled()
    expect(removeRepo).not.toHaveBeenCalled()
  })
})

describe('office_task_more', () => {
  it('asks the Tech Lead to change a plan', async () => {
    const { tool, planFeedback } = setup()
    expect(await tool('office_task_more').run({ action: 'plan_feedback', task: ' t1 ', text: ' Split it. ' })).toBe(
      'feedback t1 Split it.'
    )
    expect(planFeedback.mock.calls[0]).toEqual(['t1', 'Split it.'])
  })

  it('sets a priority', async () => {
    const { tool, setPriority } = setup()
    expect(await tool('office_task_more').run({ action: 'priority', task: 't1', priority: 3 })).toBe('priority t1 3')
    expect(setPriority.mock.calls[0]).toEqual(['t1', 3])
  })

  it('reads the report and saves a template', async () => {
    const { tool, readReport, saveTaskTemplate } = setup()
    expect(await tool('office_task_more').run({ action: 'read_report', task: 't1' })).toBe('report t1')
    expect(await tool('office_task_more').run({ action: 'save_template', task: 't1' })).toBe('template t1')
    expect(readReport.mock.calls[0]).toEqual(['t1'])
    expect(saveTaskTemplate.mock.calls[0]).toEqual(['t1'])
  })

  it('rejects an unknown action, a missing task and a bad priority', async () => {
    const { tool, planFeedback, setPriority } = setup()
    await expect(tool('office_task_more').run({ action: 'archive', task: 't1' })).rejects.toThrow(
      '"action" must be one of plan_feedback, priority, read_report, save_template.'
    )
    await expect(tool('office_task_more').run({ action: 'read_report' })).rejects.toThrow('"task" is required.')
    await expect(tool('office_task_more').run({ action: 'priority', task: 't1', priority: 4 })).rejects.toThrow(
      '"priority" must be 0 (none), 1 (low), 2 (normal) or 3 (high).'
    )
    await expect(tool('office_task_more').run({ action: 'priority', task: 't1' })).rejects.toThrow('"priority" is required.')
    expect(planFeedback).not.toHaveBeenCalled()
    expect(setPriority).not.toHaveBeenCalled()
  })
})

describe('office_task_templates, office_release_notes and office_dismiss_errors', () => {
  it('lists templates or deletes one', async () => {
    const { tool, taskTemplates } = setup()
    expect(await tool('office_task_templates').run({})).toBe('templates')
    expect(await tool('office_task_templates').run({ delete_id: ' tpl1 ' })).toBe('deleted tpl1')
    expect(taskTemplates.mock.calls[0]).toEqual([undefined])
    expect(taskTemplates.mock.calls[1]).toEqual(['tpl1'])
  })

  it('builds release notes for 30 days by default and clips to 365', async () => {
    const { tool, releaseNotes } = setup()
    expect(await tool('office_release_notes').run({})).toBe('notes 30')
    expect(await tool('office_release_notes').run({ days: 7 })).toBe('notes 7')
    expect(await tool('office_release_notes').run({ days: 400 })).toBe('notes 365')
    expect(releaseNotes.mock.calls.map((call) => call[0])).toEqual([30, 7, 365])
  })

  it('clears the error banner', async () => {
    const { tool, dismissErrors } = setup()
    expect(await tool('office_dismiss_errors').run({})).toBe('errors cleared')
    expect(dismissErrors).toHaveBeenCalledTimes(1)
  })
})

describe('office_config_file', () => {
  it('exports and previews without asking', async () => {
    const { tool, exportConfig, importConfig, confirm } = setup()
    expect(await tool('office_config_file').run({ action: 'export', path: ' C:\\cfg.json ' })).toBe('exported C:\\cfg.json')
    expect(await tool('office_config_file').run({ action: 'preview_import', path: 'C:\\cfg.json' })).toBe(
      'preview C:\\cfg.json'
    )
    expect(confirm).not.toHaveBeenCalled()
    expect(exportConfig.mock.calls[0]).toEqual(['C:\\cfg.json'])
    expect(importConfig.mock.calls[0]).toEqual(['C:\\cfg.json', false])
  })

  it('asks before applying and stops on a No', async () => {
    const { tool, importConfig, confirm } = setup()
    confirm.mockResolvedValueOnce(false)
    expect(await tool('office_config_file').run({ action: 'apply_import', path: 'C:\\cfg.json' })).toBe('The user declined.')
    expect(confirm.mock.calls[0]?.[0].confirmLabel).toBe('Apply')
    expect(importConfig).not.toHaveBeenCalled()
  })

  it('applies on a Yes', async () => {
    const { tool, importConfig } = setup()
    expect(await tool('office_config_file').run({ action: 'apply_import', path: 'C:\\cfg.json' })).toBe(
      'applied C:\\cfg.json'
    )
    expect(importConfig.mock.calls[0]).toEqual(['C:\\cfg.json', true])
  })

  it('rejects an unknown action and a missing path', async () => {
    const { tool, exportConfig } = setup()
    await expect(tool('office_config_file').run({ action: 'save', path: 'C:\\cfg.json' })).rejects.toThrow(
      '"action" must be one of export, preview_import, apply_import.'
    )
    await expect(tool('office_config_file').run({ action: 'export' })).rejects.toThrow('"path" is required.')
    expect(exportConfig).not.toHaveBeenCalled()
  })
})
