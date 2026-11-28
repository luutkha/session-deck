import { describe, expect, it } from 'vitest'
import { DEFAULT_OFFICE_TEMPLATES } from '../../shared/officeTemplates'
import type { OfficeAdvisorRole, OfficeQuestion, OfficeRole, OfficeRoleTemplate } from '../../shared/officeTypes'
import { isBuiltinRole } from '../../shared/officeTypes'
import type {
  OfficeCreateDeveloperInput,
  OfficeDeveloperInfo,
  OfficeQuestionDraft,
  OfficeTask,
  OfficeTaskCreateInput,
  OfficeTaskPatch,
  OfficeTaskStatus,
  OfficeToolDeps
} from './officeContract'
import { createOfficeTools } from './officeTools'

interface SetupOptions {
  readonly sessionId?: string
  readonly templateOverrides?: Partial<Record<OfficeRole, OfficeRoleTemplate>>
  /** null means no Tech Lead session exists. */
  readonly techLeadSession?: string | null
  /** D102: the advisers that exist now. */
  readonly advisorRoles?: readonly OfficeAdvisorRole[]
  readonly repos?: readonly { readonly id: string; readonly name: string; readonly path: string }[]
  readonly reviewer?: OfficeAdvisorRole | ''
  /** Simulates a closed developer session: the hold still stands, but the notice cannot be typed. */
  readonly sendPromptFails?: boolean
}

function setup(role: OfficeRole, options: SetupOptions = {}) {
  let clock = 1000
  let taskCounter = 0
  let developerCounter = 0
  let questionCounter = 0
  let batchCounter = 0
  const tasks: OfficeTask[] = []
  const questions: OfficeQuestion[] = []
  const developers: OfficeDeveloperInfo[] = []
  const prompts: { readonly sessionId: string; readonly text: string }[] = []
  const steps: { readonly taskId: string; readonly sessionId: string; readonly label: string; readonly text: string }[] = []
  const reports: { readonly taskId: string; readonly markdown: string }[] = []
  const asks: { readonly role: string; readonly from: string; readonly question: string }[] = []
  const createdDevelopers: OfficeCreateDeveloperInput[] = []
  const logs: { readonly tool: string; readonly detail: string }[] = []
  const sessionId = options.sessionId ?? (role === 'developer' ? 'dev-1' : `${role}-1`)
  let techLead = options.techLeadSession === undefined ? 'lead-1' : options.techLeadSession ?? undefined
  const repos = options.repos ?? []
  const reviewer = options.reviewer ?? ''

  const template = (wanted: OfficeRole): OfficeRoleTemplate => {
    const override = options.templateOverrides?.[wanted]
    if (override !== undefined) return override
    if (!isBuiltinRole(wanted)) throw new Error(`No template for ${wanted}.`)
    return DEFAULT_OFFICE_TEMPLATES[wanted]
  }

  const taskStore = {
    list: async (): Promise<readonly OfficeTask[]> => [...tasks],
    get: async (id: string): Promise<OfficeTask | undefined> => tasks.find((task) => task.id === id),
    create: async (input: OfficeTaskCreateInput): Promise<OfficeTask> => {
      const task: OfficeTask = {
        id: `t${++taskCounter}`,
        title: input.title,
        description: input.description,
        status: 'planning',
        notes: [],
        createdAt: ++clock,
        updatedAt: clock,
        origin: input.origin ?? 'user',
        ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
        ...(input.repoId !== undefined ? { repoId: input.repoId } : {})
      }
      tasks.push(task)
      return task
    },
    update: async (id: string, patch: OfficeTaskPatch): Promise<OfficeTask> => {
      const index = tasks.findIndex((task) => task.id === id)
      if (index < 0) throw new Error(`No task with id ${id}.`)
      const current = tasks[index]
      const updated: OfficeTask = {
        ...current,
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.developerSession !== undefined ? { developerSession: patch.developerSession } : {}),
        ...(patch.note !== undefined ? { notes: [...current.notes, patch.note] } : {}),
        ...(patch.heldFrom !== undefined && patch.heldFrom !== null ? { heldFrom: patch.heldFrom } : {}),
        ...(patch.lastStep !== undefined ? { lastStep: patch.lastStep } : {}),
        ...(patch.report !== undefined ? { report: patch.report } : {}),
        ...(patch.repoId !== undefined ? { repoId: patch.repoId } : {}),
        updatedAt: ++clock
      }
      tasks[index] = updated
      return updated
    }
  }

  const addQuestionRecord = (input: {
    readonly task: string
    readonly askedBy: OfficeRole
    readonly text: string
    readonly context?: string
    readonly kind?: OfficeQuestionDraft['kind']
    readonly options?: OfficeQuestionDraft['options']
    readonly recommended?: string
    readonly allowOther?: boolean
    readonly batchId?: string
  }): OfficeQuestion => {
    const question: OfficeQuestion = {
      id: `q${++questionCounter}`,
      task: input.task,
      askedBy: input.askedBy,
      text: input.text,
      context: input.context ?? '',
      status: 'open',
      createdAt: ++clock,
      ...(input.kind !== undefined ? { kind: input.kind } : {}),
      ...(input.options !== undefined ? { options: input.options } : {}),
      ...(input.recommended !== undefined ? { recommended: input.recommended } : {}),
      ...(input.allowOther !== undefined ? { allowOther: input.allowOther } : {}),
      ...(input.batchId !== undefined ? { batchId: input.batchId } : {})
    }
    questions.push(question)
    return question
  }

  // Mirrors QuestionHub's rules: an open question matches its task by trimmed, case-insensitive text.
  const questionHub = {
    list: async (): Promise<readonly OfficeQuestion[]> => [...questions],
    raise: async (input: {
      readonly task: string
      readonly askedBy: OfficeRole
      readonly text: string
      readonly context?: string
    }): Promise<OfficeQuestion> => addQuestionRecord(input),
    raiseBatch: async (input: {
      readonly task: string
      readonly askedBy: OfficeRole
      readonly context?: string
      readonly questions: readonly OfficeQuestionDraft[]
    }): Promise<readonly OfficeQuestion[]> => {
      const batchId = `b${++batchCounter}`
      return input.questions.map((draft) =>
        addQuestionRecord({
          task: input.task,
          askedBy: input.askedBy,
          text: draft.text,
          ...(input.context !== undefined ? { context: input.context } : {}),
          kind: draft.kind,
          ...(draft.options !== undefined ? { options: draft.options } : {}),
          ...(draft.recommended !== undefined ? { recommended: draft.recommended } : {}),
          ...(draft.allowOther !== undefined ? { allowOther: draft.allowOther } : {}),
          batchId
        })
      )
    },
    isTaskPending: async (task: string): Promise<boolean> => {
      const wanted = task.trim().toLowerCase()
      return questions.some(
        (question) => question.status === 'open' && question.task.trim().toLowerCase() === wanted
      )
    }
  }

  const deps: OfficeToolDeps = {
    tasks: taskStore,
    questions: questionHub,
    template,
    advisorRoles: () => options.advisorRoles ?? ['ba', 'sa', 'techlead', 'dba'],
    askRole: async (advisorRole, from, question) => {
      asks.push({ role: advisorRole, from, question })
      return `Answer from ${advisorRole}`
    },
    createDeveloper: async (input) => {
      createdDevelopers.push(input)
      const developer: OfficeDeveloperInfo = { sessionId: `dev-${++developerCounter}`, name: input.name, state: 'starting' }
      developers.push(developer)
      return { sessionId: developer.sessionId, name: developer.name }
    },
    listDevelopers: () => [...developers],
    sendPrompt: async (target, prompt) => {
      if (options.sendPromptFails === true) throw new Error('session is closed')
      prompts.push({ sessionId: target, text: prompt })
    },
    sendStep: async (taskId, target, label, prompt) => {
      steps.push({ taskId, sessionId: target, label, text: prompt })
    },
    saveReport: async (taskId, markdown) => {
      reports.push({ taskId, markdown })
    },
    repos: () => [...repos],
    reviewer: () => reviewer,
    findDeveloper: (nameOrId) => {
      const wanted = nameOrId.trim().toLowerCase()
      const matches = developers.filter(
        (developer) => developer.sessionId === nameOrId.trim() || developer.name.trim().toLowerCase() === wanted
      )
      return matches.length === 1 ? matches[0] : undefined
    },
    techLeadSession: () => techLead,
    log: (tool, detail) => {
      logs.push({ tool, detail })
    }
  }

  const tools = createOfficeTools({ role, sessionId }, deps)

  const addTask = (input: {
    readonly id: string
    readonly title?: string
    readonly description?: string
    readonly status?: OfficeTaskStatus
    readonly developerSession?: string
    readonly origin?: 'user' | 'techlead'
    readonly parentId?: string
    readonly repoId?: string
    readonly notes?: readonly string[]
  }): OfficeTask => {
    const task: OfficeTask = {
      id: input.id,
      title: input.title ?? 'Build API',
      description: input.description ?? 'Add an endpoint.',
      status: input.status ?? 'planning',
      ...(input.developerSession !== undefined ? { developerSession: input.developerSession } : {}),
      notes: input.notes ?? [],
      createdAt: ++clock,
      updatedAt: clock,
      origin: input.origin ?? 'techlead',
      ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
      ...(input.repoId !== undefined ? { repoId: input.repoId } : {})
    }
    tasks.push(task)
    return task
  }

  return {
    tools,
    deps,
    tasks,
    questions,
    developers,
    prompts,
    steps,
    reports,
    asks,
    createdDevelopers,
    logs,
    sessionId,
    addTask,
    addDeveloper: (developer: OfficeDeveloperInfo) => {
      developers.push(developer)
    },
    answerQuestion: (id: string, answer: string): OfficeQuestion => {
      const index = questions.findIndex((question) => question.id === id)
      if (index < 0) throw new Error(`No question with id ${id}.`)
      const answered: OfficeQuestion = { ...questions[index], status: 'answered', answer, answeredAt: ++clock }
      questions[index] = answered
      return answered
    },
    setTechLead: (id: string | undefined) => {
      techLead = id
    },
    run: async (name: string, args: Record<string, unknown> = {}): Promise<string> => {
      const tool = tools.find((candidate) => candidate.name === name)
      if (tool === undefined) throw new Error(`No tool ${name}.`)
      return tool.run(args)
    }
  }
}

const names = (role: OfficeRole, options: SetupOptions = {}): string[] =>
  setup(role, options).tools.map((tool) => tool.name).sort()

describe('createOfficeTools tool lists', () => {
  it('gives a developer only ask, list_tasks and report', () => {
    expect(names('developer')).toEqual(['office_ask', 'office_list_tasks', 'office_report'].sort())
  })

  it('gives the Tech Lead all of its tools', () => {
    expect(names('techlead')).toEqual(
      [
        'office_ask',
        'office_assign',
        'office_create_developer',
        'office_create_task',
        'office_list_developers',
        'office_list_questions',
        'office_list_repos',
        'office_list_tasks',
        'office_raise_question',
        'office_resume_task',
        'office_set_task_status'
      ].sort()
    )
  })

  it('gives ba, sa and dba only ask and list_tasks', () => {
    for (const role of ['ba', 'sa', 'dba'] as const) {
      expect(names(role)).toEqual(['office_ask', 'office_list_tasks'])
    }
  })

  it('gives a custom adviser only ask and list_tasks', () => {
    const po: OfficeRoleTemplate = {
      ...DEFAULT_OFFICE_TEMPLATES.ba,
      role: 'custom-po',
      title: 'Product Owner',
      hubFolder: 'po'
    }
    expect(names('custom-po', { templateOverrides: { 'custom-po': po } })).toEqual(['office_ask', 'office_list_tasks'])
  })
})

describe('office_ask', () => {
  it('asks an allowed adviser and prefixes the answer with its title', async () => {
    const { run, asks, logs } = setup('developer')
    const answer = await run('office_ask', { role: 'techlead', question: ' Which port? ' })

    expect(answer).toBe('Tech Lead answers: Answer from techlead')
    expect(asks).toEqual([{ role: 'techlead', from: 'developer', question: 'Which port?' }])
    expect(logs.map((entry) => entry.tool)).toEqual(['office_ask'])
  })

  it('refuses a role the caller may not ask and lists the allowed ones', async () => {
    const { run, asks } = setup('ba')
    await expect(run('office_ask', { role: 'dba', question: 'Which index?' })).rejects.toThrow(
      'ba may not ask dba; ask techlead instead.'
    )
    expect(asks).toEqual([])
  })

  it('refuses asking yourself even when the template allows it', async () => {
    const baWithSelf: OfficeRoleTemplate = { ...DEFAULT_OFFICE_TEMPLATES.ba, mayAsk: ['ba', 'techlead'] }
    const { run, asks } = setup('ba', { templateOverrides: { ba: baWithSelf } })
    await expect(run('office_ask', { role: 'ba', question: 'What did the user mean?' })).rejects.toThrow(
      'cannot ask yourself'
    )
    expect(asks).toEqual([])
  })

  it('rejects a role that is not an adviser', async () => {
    const { run } = setup('techlead')
    await expect(run('office_ask', { role: 'developer', question: 'What now?' })).rejects.toThrow(
      '"role" must be one of ba, sa, techlead, dba.'
    )
  })

  it('offers and asks a custom adviser from the current list, with its title in the description', async () => {
    const po: OfficeRoleTemplate = {
      ...DEFAULT_OFFICE_TEMPLATES.ba,
      role: 'custom-po',
      title: 'Product Owner',
      hubFolder: 'po'
    }
    const lead: OfficeRoleTemplate = { ...DEFAULT_OFFICE_TEMPLATES.techlead, mayAsk: ['custom-po'] }
    const { run, tools, asks } = setup('techlead', {
      advisorRoles: ['techlead', 'custom-po'],
      templateOverrides: { techlead: lead, 'custom-po': po }
    })

    const ask = tools.find((tool) => tool.name === 'office_ask')
    expect(ask?.description).toContain('Product Owner (custom-po)')
    expect((ask?.inputSchema.properties as Record<string, { enum?: readonly string[] }>).role.enum).toEqual([
      'techlead',
      'custom-po'
    ])

    expect(await run('office_ask', { role: 'custom-po', question: 'Which scope?' })).toBe(
      'Product Owner answers: Answer from custom-po'
    )
    expect(asks).toEqual([{ role: 'custom-po', from: 'techlead', question: 'Which scope?' }])
  })

  it('refuses an adviser that exists by shape but is switched off now', async () => {
    const { run, asks } = setup('techlead', { advisorRoles: ['techlead', 'ba'] })
    await expect(run('office_ask', { role: 'dba', question: 'Which index?' })).rejects.toThrow(
      'dba is not an adviser now; ask techlead, ba.'
    )
    expect(asks).toEqual([])
  })
})

describe('office_list_tasks', () => {
  it('says "No tasks." when the store is empty', async () => {
    const { run } = setup('ba')
    expect(await run('office_list_tasks')).toBe('No tasks.')
  })

  it('shows id, status, title and the assigned developer name', async () => {
    const { run, addTask, addDeveloper } = setup('ba')
    addTask({ id: 't1', title: 'Build API', status: 'assigned', developerSession: 'dev-1' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'working' })

    expect(await run('office_list_tasks')).toBe('- t1: assigned, "Build API", developer Alice')
  })

  it('shows the parent and "on hold" when the parent waits for the person', async () => {
    const { run, deps, addTask, addDeveloper } = setup('ba')
    addTask({ id: 'p1', title: 'User task', origin: 'user' })
    addTask({ id: 't1', title: 'Build API', status: 'assigned', developerSession: 'dev-1', parentId: 'p1' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'working' })
    await deps.questions.raise({ task: 'p1', askedBy: 'techlead', text: 'Which port?' })

    expect(await run('office_list_tasks')).toBe(
      '- p1: planning, "User task", on hold\n- t1: assigned, "Build API", parent p1, on hold, developer Alice'
    )
  })

  it('shows "on hold" for a task with its own open question', async () => {
    const { run, deps, addTask } = setup('ba')
    addTask({ id: 't1' })
    await deps.questions.raise({ task: 't1', askedBy: 'techlead', text: 'Which port?' })

    expect(await run('office_list_tasks')).toBe('- t1: planning, "Build API", on hold')
  })
})

describe('office_report', () => {
  it('updates the task note and tells the Tech Lead as a recorded step', async () => {
    const { run, addTask, steps, tasks, logs } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })

    const answer = await run('office_report', { task_id: 't1', status: 'in-progress', message: 'Half done.' })

    expect(answer).toBe('Task t1 is now in-progress; the Tech Lead was told.')
    expect(tasks[0].status).toBe('in-progress')
    expect(tasks[0].notes).toEqual(['Half done.'])
    expect(steps).toEqual([
      {
        taskId: 't1',
        sessionId: 'lead-1',
        label: 'dev-1 reported in-progress',
        text: '[Office] dev-1 reported on t1: in-progress - Half done.'
      }
    ])
    expect(logs.map((entry) => entry.tool)).toEqual(['office_report'])
  })

  it('uses the developer name in the step label and text', async () => {
    const { run, addTask, addDeveloper, steps } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'working' })

    await run('office_report', { task_id: 't1', status: 'review', message: 'Ready.' })

    expect(steps[0].label).toBe('Alice reported review')
    expect(steps[0].text).toBe('[Office] Alice reported on t1: review - Ready.')
  })

  it('maps done to review because only the Tech Lead closes a task', async () => {
    const { run, addTask, steps, tasks } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })

    await run('office_report', { task_id: 't1', status: 'done', message: 'Implemented and tested.' })

    expect(tasks[0].status).toBe('review')
    expect(tasks[0].notes).toEqual(['Implemented and tested.'])
    expect(steps[0].text).toContain('reported on t1: done - Implemented and tested.')
  })

  it('maps blocked to in-progress with a BLOCKED: note', async () => {
    const { run, addTask, steps, tasks } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })

    await run('office_report', { task_id: 't1', status: 'blocked', message: 'No database access.' })

    expect(tasks[0].status).toBe('in-progress')
    expect(tasks[0].notes).toEqual(['BLOCKED: No database access.'])
    expect(steps[0].text).toContain('reported on t1: blocked - No database access.')
  })

  it("refuses another developer's task", async () => {
    const { run, addTask, steps, tasks } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-2' })

    await expect(run('office_report', { task_id: 't1', status: 'in-progress', message: 'Mine now.' })).rejects.toThrow(
      'Task t1 is not assigned to you (session dev-1).'
    )
    expect(tasks[0].status).toBe('assigned')
    expect(tasks[0].notes).toEqual([])
    expect(steps).toEqual([])
  })

  it('still updates the task when there is no Tech Lead session to tell', async () => {
    const { run, addTask, steps, tasks } = setup('developer', { techLeadSession: null })
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })

    const answer = await run('office_report', { task_id: 't1', status: 'review', message: 'Ready.' })

    expect(answer).toBe('Task t1 is now review.')
    expect(tasks[0].status).toBe('review')
    expect(steps).toEqual([])
  })

  it('refuses to report while its task waits for the real person', async () => {
    const { run, deps, addTask, steps, tasks } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })
    await deps.questions.raise({ task: 't1', askedBy: 'techlead', text: 'Which port?' })

    await expect(run('office_report', { task_id: 't1', status: 'in-progress', message: 'Still going.' })).rejects.toThrow(
      'Task t1 is on hold until the real person answers; wait for the Tech Lead.'
    )
    expect(tasks[0].status).toBe('assigned')
    expect(tasks[0].notes).toEqual([])
    expect(steps).toEqual([])
  })

  it('refuses to report while its parent waits for the real person', async () => {
    const { run, deps, addTask } = setup('developer')
    addTask({ id: 'p1', origin: 'user' })
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1', parentId: 'p1' })
    await deps.questions.raise({ task: 'p1', askedBy: 'techlead', text: 'Which port?' })

    await expect(run('office_report', { task_id: 't1', status: 'in-progress', message: 'Still going.' })).rejects.toThrow(
      'on hold until the real person answers'
    )
  })

  it('rejects an unknown report status', async () => {
    const { run, addTask } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })
    await expect(run('office_report', { task_id: 't1', status: 'finished', message: 'x' })).rejects.toThrow(
      '"status" must be one of in-progress, review, done, blocked.'
    )
  })
})

describe('office_assign', () => {
  it('assigns the task and records the brief as the task step', async () => {
    const { run, addTask, addDeveloper, tasks, steps, prompts, logs } = setup('techlead')
    addTask({ id: 't1', title: 'Build API', description: 'Add a /health endpoint.' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })

    const answer = await run('office_assign', {
      task_id: 't1',
      developer: 'Alice',
      instructions: 'Use Express.'
    })

    expect(answer).toBe('Assigned task t1 to Alice (session dev-1).')
    expect(tasks[0].status).toBe('assigned')
    expect(tasks[0].developerSession).toBe('dev-1')
    expect(prompts).toEqual([])
    expect(steps).toHaveLength(1)
    expect(steps[0].taskId).toBe('t1')
    expect(steps[0].sessionId).toBe('dev-1')
    expect(steps[0].label).toBe('Assignment to Alice')
    expect(steps[0].text).toContain('t1')
    expect(steps[0].text).toContain('Build API')
    expect(steps[0].text).toContain('Add a /health endpoint.')
    expect(steps[0].text).toContain('Use Express.')
    expect(steps[0].text).toContain(
      'Report progress and the result with the office_report tool; ask the Tech Lead with office_ask when blocked, never the user.'
    )
    expect(logs.map((entry) => entry.tool)).toEqual(['office_assign'])
  })

  it('refuses to assign a task whose question is pending by title', async () => {
    const { run, deps, addTask, addDeveloper, tasks, steps } = setup('techlead')
    addTask({ id: 't1', title: 'Build API' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })
    await deps.questions.raise({ task: 'Build API', askedBy: 'techlead', text: 'Which port?' })

    await expect(run('office_assign', { task_id: 't1', developer: 'Alice' })).rejects.toThrow(
      'Task t1 is pending the real person\'s answer'
    )
    expect(tasks[0].status).toBe('planning')
    expect(steps).toEqual([])
  })

  it('refuses to assign a task whose question is pending by id', async () => {
    const { run, deps, addTask, addDeveloper, tasks, steps } = setup('techlead')
    addTask({ id: 't1', title: 'Build API' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })
    await deps.questions.raise({ task: 't1', askedBy: 'techlead', text: 'Which port?' })

    await expect(run('office_assign', { task_id: 't1', developer: 'Alice' })).rejects.toThrow('pending')
    expect(tasks[0].status).toBe('planning')
    expect(steps).toEqual([])
  })

  it('refuses to assign a sub-task whose parent waits for the real person', async () => {
    const { run, deps, addTask, addDeveloper, tasks, steps } = setup('techlead')
    addTask({ id: 'p1', origin: 'user' })
    addTask({ id: 't1', parentId: 'p1' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })
    await deps.questions.raise({ task: 'p1', askedBy: 'techlead', text: 'Which port?' })

    await expect(run('office_assign', { task_id: 't1', developer: 'Alice' })).rejects.toThrow('pending')
    expect(tasks[1].status).toBe('planning')
    expect(steps).toEqual([])
  })

  it('refuses an unknown developer with a plain message', async () => {
    const { run, addTask, tasks } = setup('techlead')
    addTask({ id: 't1' })

    await expect(run('office_assign', { task_id: 't1', developer: 'Ghost' })).rejects.toThrow(
      "No single developer matches 'Ghost'."
    )
    expect(tasks[0].status).toBe('planning')
  })
})

describe('tech lead task and developer tools', () => {
  it('creates a task in planning and returns its id', async () => {
    const { run, tasks } = setup('techlead')
    const answer = await run('office_create_task', { title: ' Build API ', description: ' Add it. ' })

    expect(answer).toBe('Created task t1 (planning).')
    expect(tasks[0]).toMatchObject({
      id: 't1',
      title: 'Build API',
      description: 'Add it.',
      status: 'planning',
      origin: 'techlead'
    })
  })

  it('creates a sub-task with its parent and the parent repo by default', async () => {
    const { run, addTask, tasks } = setup('techlead', { repos: [{ id: 'repo-a', name: 'Repo A', path: 'C:\\a' }] })
    addTask({ id: 'p1', origin: 'user', repoId: 'repo-a' })

    await run('office_create_task', { title: 'Sub', description: 'Do it.', parent_id: 'p1' })

    expect(tasks[1]).toMatchObject({ origin: 'techlead', parentId: 'p1', repoId: 'repo-a' })
  })

  it('lets an explicit repo_id win over the parent repo', async () => {
    const { run, addTask, tasks } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' }
      ]
    })
    addTask({ id: 'p1', origin: 'user', repoId: 'repo-a' })

    await run('office_create_task', { title: 'Sub', description: 'Do it.', parent_id: 'p1', repo_id: 'repo-b' })

    expect(tasks[1].repoId).toBe('repo-b')
  })

  it('rejects an unknown parent or repo', async () => {
    const { run, tasks } = setup('techlead', { repos: [{ id: 'repo-a', name: 'Repo A', path: 'C:\\a' }] })

    await expect(run('office_create_task', { title: 'Sub', description: 'Do it.', parent_id: 't9' })).rejects.toThrow(
      'No task with id t9.'
    )
    await expect(run('office_create_task', { title: 'Sub', description: 'Do it.', repo_id: 'nope' })).rejects.toThrow(
      'No repo with id nope; choose one of repo-a.'
    )
    expect(tasks).toEqual([])
  })

  it('creates a developer with an optional cwd and returns its session', async () => {
    const { run, createdDevelopers } = setup('techlead')
    const answer = await run('office_create_developer', { name: 'Bob', cwd: 'C:\\work' })

    expect(answer).toBe('Developer Bob created (session dev-1).')
    expect(createdDevelopers).toEqual([{ name: 'Bob', cwd: 'C:\\work' }])
  })

  it('gives a developer its own new worktree of the named repo', async () => {
    const { run, createdDevelopers } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' }
      ]
    })

    const answer = await run('office_create_developer', { name: 'Bob', repo_id: 'repo-b' })

    expect(createdDevelopers[0]).toEqual({ name: 'Bob', repoId: 'repo-b' })
    expect(answer).toContain('new worktree of Repo B')
    expect(answer).toContain('its own branch')
  })

  it("uses the task's repo when no repo_id is given", async () => {
    const { run, addTask, createdDevelopers } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' }
      ]
    })
    addTask({ id: 't1', repoId: 'repo-b' })

    await run('office_create_developer', { name: 'Bob', task_id: 't1' })

    expect(createdDevelopers[0]).toEqual({ name: 'Bob', repoId: 'repo-b' })
  })

  it('uses the only repo when no repo_id and no task repo are given', async () => {
    const { run, createdDevelopers } = setup('techlead', {
      repos: [{ id: 'repo-a', name: 'Repo A', path: 'C:\\a' }]
    })

    await run('office_create_developer', { name: 'Bob' })

    expect(createdDevelopers[0]).toEqual({ name: 'Bob', repoId: 'repo-a' })
  })

  it('leaves the repo unset when several exist and none is named', async () => {
    const { run, createdDevelopers } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' }
      ]
    })

    const answer = await run('office_create_developer', { name: 'Bob' })

    expect(createdDevelopers[0]).toEqual({ name: 'Bob' })
    expect(answer).toBe('Developer Bob created (session dev-1).')
  })

  it('passes both repo_id and worktree_id; the existing worktree wins in the service', async () => {
    const { run, createdDevelopers } = setup('techlead', {
      repos: [{ id: 'repo-a', name: 'Repo A', path: 'C:\\a' }]
    })

    const answer = await run('office_create_developer', { name: 'Bob', repo_id: 'repo-a', worktree_id: 'wt-1' })

    expect(createdDevelopers[0]).toEqual({ name: 'Bob', worktreeId: 'wt-1', repoId: 'repo-a' })
    expect(answer).toBe('Developer Bob created (session dev-1).')
  })

  it('rejects an unknown repo or task for a developer', async () => {
    const { run, createdDevelopers } = setup('techlead', { repos: [{ id: 'repo-a', name: 'Repo A', path: 'C:\\a' }] })

    await expect(run('office_create_developer', { name: 'Bob', repo_id: 'nope' })).rejects.toThrow(
      'No repo with id nope; choose one of repo-a.'
    )
    await expect(run('office_create_developer', { name: 'Bob', task_id: 't9' })).rejects.toThrow('No task with id t9.')
    expect(createdDevelopers).toEqual([])
  })

  it('lists repos with id, name and path, or says there are none', async () => {
    const empty = setup('techlead')
    expect(await empty.run('office_list_repos')).toBe('No repos.')

    const filled = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\work\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\work\\b' }
      ]
    })
    expect(await filled.run('office_list_repos')).toBe(
      '- repo-a: Repo A, C:\\work\\a\n- repo-b: Repo B, C:\\work\\b'
    )
  })

  it('lists developers with state and current task', async () => {
    const { run, addDeveloper } = setup('techlead')
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'working', taskId: 't1' })
    addDeveloper({ sessionId: 'dev-2', name: 'Bob', state: 'idle' })

    expect(await run('office_list_developers')).toBe('- Alice: working, task t1\n- Bob: idle, no task')
  })

  it('sets a status with a note and refuses pending-question as a hand-set status', async () => {
    const { run, addTask, tasks } = setup('techlead')
    addTask({ id: 't1' })

    expect(await run('office_set_task_status', { task_id: 't1', status: 'done', note: 'Tests pass.' })).toBe(
      'Task t1 is now done.'
    )
    expect(tasks[0].status).toBe('done')
    expect(tasks[0].notes).toEqual(['Tests pass.'])

    await expect(run('office_set_task_status', { task_id: 't1', status: 'pending-question' })).rejects.toThrow(
      '"status" must be one of planning, assigned, in-progress, review, done, cancelled.'
    )
  })
})

describe('office_set_task_status reports and reviews', () => {
  it('requires a report to close a task the user submitted', async () => {
    const { run, addTask, tasks, reports } = setup('techlead')
    addTask({ id: 't1', origin: 'user' })

    await expect(run('office_set_task_status', { task_id: 't1', status: 'done' })).rejects.toThrow(
      'A task the user submitted needs a report'
    )
    await expect(run('office_set_task_status', { task_id: 't1', status: 'done', report: '   ' })).rejects.toThrow(
      'A task the user submitted needs a report'
    )
    expect(tasks[0].status).toBe('planning')
    expect(reports).toEqual([])
  })

  it('closes a user task with its report and saves the markdown', async () => {
    const { run, addTask, tasks, reports } = setup('techlead')
    addTask({ id: 't1', origin: 'user' })
    const report = '# Done\n\nAdded the endpoint.\n\nTests: 12 passed.'

    expect(await run('office_set_task_status', { task_id: 't1', status: 'done', report })).toBe('Task t1 is now done.')
    expect(tasks[0].status).toBe('done')
    expect(reports).toEqual([{ taskId: 't1', markdown: report }])
  })

  it('rejects a report over the length cap', async () => {
    const { run, addTask, tasks } = setup('techlead')
    addTask({ id: 't1', origin: 'user' })

    await expect(
      run('office_set_task_status', { task_id: 't1', status: 'done', report: 'x'.repeat(20001) })
    ).rejects.toThrow('at most 20000 characters')
    expect(tasks[0].status).toBe('planning')
  })

  it('refuses done until the workflow reviewer is recorded in a note', async () => {
    const { run, addTask, tasks } = setup('techlead', { reviewer: 'sa' })
    addTask({ id: 't1' })

    await expect(run('office_set_task_status', { task_id: 't1', status: 'done' })).rejects.toThrow(
      'must be reviewed by sa before it is done'
    )
    expect(tasks[0].status).toBe('planning')

    expect(
      await run('office_set_task_status', {
        task_id: 't1',
        status: 'done',
        note: 'Reviewed by sa: approved.'
      })
    ).toBe('Task t1 is now done.')
    expect(tasks[0].status).toBe('done')
  })

  it('does not need a reviewer note when the workflow names no reviewer', async () => {
    const { run, addTask, tasks } = setup('techlead')
    addTask({ id: 't1' })

    await run('office_set_task_status', { task_id: 't1', status: 'done' })
    expect(tasks[0].status).toBe('done')
  })

  it('refuses every status but cancelled while the task is on hold', async () => {
    const { run, deps, addTask, tasks } = setup('techlead')
    addTask({ id: 't1' })
    await deps.questions.raise({ task: 't1', askedBy: 'techlead', text: 'Which port?' })

    await expect(run('office_set_task_status', { task_id: 't1', status: 'in-progress' })).rejects.toThrow(
      'Task t1 is on hold until the real person answers; only "cancelled" can be set until then.'
    )
    expect(tasks[0].status).toBe('planning')

    expect(await run('office_set_task_status', { task_id: 't1', status: 'cancelled' })).toBe('Task t1 is now cancelled.')
    expect(tasks[0].status).toBe('cancelled')
  })

  it('refuses done while its parent is on hold', async () => {
    const { run, deps, addTask } = setup('techlead')
    addTask({ id: 'p1', origin: 'user' })
    addTask({ id: 't1', parentId: 'p1' })
    await deps.questions.raise({ task: 'p1', askedBy: 'techlead', text: 'Which port?' })

    await expect(run('office_set_task_status', { task_id: 't1', status: 'done' })).rejects.toThrow('on hold')
  })
})

describe('office_raise_question and office_resume_task', () => {
  it('raises the old single question shape as one text question, pends the task, then resumes it', async () => {
    const { run, addTask, questions, tasks, logs, answerQuestion } = setup('techlead')
    addTask({ id: 't1', title: 'Build API', description: 'Add a /health endpoint.' })

    const raised = await run('office_raise_question', {
      task_id: 't1',
      question: ' Which currency? ',
      context: ' BA, SA and DBA could not answer. '
    })

    expect(raised).toBe('Question q1 raised to the Question hub; task t1 is pending until the real person answers.')
    expect(questions).toEqual([
      expect.objectContaining({
        id: 'q1',
        task: 't1',
        askedBy: 'techlead',
        text: 'Which currency?',
        context: 'BA, SA and DBA could not answer.',
        status: 'open',
        kind: 'text'
      })
    ])
    expect(tasks[0].status).toBe('pending-question')
    expect(tasks[0].notes).toEqual(['Question q1 raised to the Question hub: Which currency?'])

    await expect(run('office_resume_task', { task_id: 't1' })).rejects.toThrow(
      "Task t1 still has an open question; it stays pending the real person's answer."
    )

    answerQuestion('q1', 'EUR')

    const resumed = await run('office_resume_task', { task_id: 't1' })
    expect(resumed).toBe('Task t1 is back in progress. Latest answer for it: EUR')
    expect(tasks[0].status).toBe('in-progress')
    expect(logs.map((entry) => entry.tool)).toEqual(['office_raise_question', 'office_resume_task'])
  })

  it('raises a structured batch, pends the task and stops its developer', async () => {
    const { run, addTask, questions, tasks, prompts } = setup('techlead')
    addTask({ id: 't1', developerSession: 'dev-1' })

    const raised = await run('office_raise_question', {
      task_id: 't1',
      context: 'SA and DBA could not decide.',
      questions: [
        {
          text: 'Which database?',
          kind: 'single',
          options: [
            { id: 'pg', label: 'PostgreSQL', description: 'The proven choice.' },
            { id: 'my', label: 'MySQL' }
          ],
          recommended: 'pg',
          allow_other: true
        },
        { text: 'Which regions?', kind: 'multi', options: [{ id: 'eu', label: 'Europe' }, { id: 'us', label: 'US' }] },
        { text: 'Is the API public?', kind: 'confirm' },
        { text: 'Anything else?', kind: 'text' }
      ]
    })

    expect(raised).toBe('Questions q1, q2, q3, q4 raised to the Question hub; task t1 is pending until the real person answers.')
    expect(questions).toHaveLength(4)
    expect(questions[0]).toMatchObject({
      task: 't1',
      askedBy: 'techlead',
      text: 'Which database?',
      kind: 'single',
      recommended: 'pg',
      allowOther: true,
      options: [
        { id: 'pg', label: 'PostgreSQL', description: 'The proven choice.' },
        { id: 'my', label: 'MySQL' }
      ]
    })
    expect(questions[1]).toMatchObject({ kind: 'multi' })
    expect(questions[2]).toMatchObject({ kind: 'confirm' })
    expect(questions[3]).toMatchObject({ kind: 'text' })
    expect(new Set(questions.map((question) => question.batchId)).size).toBe(1)
    expect(tasks[0].status).toBe('pending-question')
    expect(tasks[0].notes).toEqual(['Questions q1, q2, q3, q4 raised to the Question hub: Which database?'])
    expect(prompts).toEqual([
      {
        sessionId: 'dev-1',
        text: '[Office] Task t1 is on hold until the real person answers. Stop working on it and wait; the Tech Lead will tell you when to continue.'
      }
    ])
  })

  it('holds the parent task too, unless it is done, cancelled or already pending', async () => {
    const { run, addTask, tasks } = setup('techlead')
    addTask({ id: 'p1', origin: 'user', status: 'assigned' })
    addTask({ id: 't1', parentId: 'p1', status: 'in-progress' })

    await run('office_raise_question', {
      task_id: 't1',
      context: 'No role could answer.',
      questions: [{ text: 'Which port?', kind: 'text' }]
    })

    expect(tasks[0]).toMatchObject({
      status: 'pending-question',
      notes: ['On hold: sub-task t1 waits for your answers']
    })
    expect(tasks[1].status).toBe('pending-question')
  })

  it('does not re-hold a parent that is done or already pending', async () => {
    const done = setup('techlead')
    done.addTask({ id: 'p1', origin: 'user', status: 'done' })
    done.addTask({ id: 't1', parentId: 'p1' })
    await done.run('office_raise_question', {
      task_id: 't1',
      context: 'No role could answer.',
      questions: [{ text: 'Which port?', kind: 'text' }]
    })
    expect(done.tasks[0]).toMatchObject({ status: 'done', notes: [] })

    const pending = setup('techlead')
    pending.addTask({ id: 'p1', origin: 'user', status: 'pending-question' })
    pending.addTask({ id: 't1', parentId: 'p1' })
    await pending.run('office_raise_question', {
      task_id: 't1',
      context: 'No role could answer.',
      questions: [{ text: 'Which port?', kind: 'text' }]
    })
    expect(pending.tasks[0]).toMatchObject({ status: 'pending-question', notes: [] })
  })

  it('keeps the hold when the developer session cannot be told', async () => {
    const { run, addTask, tasks, prompts } = setup('techlead', { sendPromptFails: true })
    addTask({ id: 't1', developerSession: 'dev-1' })

    const raised = await run('office_raise_question', {
      task_id: 't1',
      context: 'No role could answer.',
      questions: [{ text: 'Which port?', kind: 'text' }]
    })

    expect(raised).toContain('pending until the real person answers')
    expect(tasks[0].status).toBe('pending-question')
    expect(prompts).toEqual([])
  })

  it('rejects a bad batch before raising anything', async () => {
    const { run, addTask, questions, tasks } = setup('techlead')
    addTask({ id: 't1' })

    await expect(
      run('office_raise_question', {
        task_id: 't1',
        context: 'None knew.',
        questions: [{ text: 'Which port?', kind: 'single' }]
      })
    ).rejects.toThrow('kind "single" needs options')
    await expect(
      run('office_raise_question', {
        task_id: 't1',
        context: 'None knew.',
        questions: [{ text: 'Which port?', kind: 'choice' }]
      })
    ).rejects.toThrow('"kind" must be one of single, multi, text, confirm')
    await expect(
      run('office_raise_question', {
        task_id: 't1',
        context: 'None knew.',
        questions: [{ text: 'Which port?', kind: 'single', options: [{ id: 'a', label: 'A' }], recommended: 'b' }]
      })
    ).rejects.toThrow('"recommended" must be one of its option ids')
    await expect(
      run('office_raise_question', {
        task_id: 't1',
        context: 'None knew.',
        questions: Array.from({ length: 11 }, (_, index) => ({ text: `Question ${index}?`, kind: 'text' }))
      })
    ).rejects.toThrow('between 1 and 10 questions')
    expect(questions).toEqual([])
    expect(tasks[0].status).toBe('planning')
  })

  it('resumes a task that never had a question and says no answer was found', async () => {
    const { run, addTask, tasks, tools } = setup('techlead')
    addTask({ id: 't1' })

    const resume = tools.find((tool) => tool.name === 'office_resume_task')
    expect(resume?.description).toContain('automatically')

    expect(await run('office_resume_task', { task_id: 't1' })).toBe(
      'Task t1 is back in progress. No answered question was found for it.'
    )
    expect(tasks[0].status).toBe('in-progress')
  })

  it('does not raise a question for an unknown task', async () => {
    const { run, questions } = setup('techlead')
    await expect(
      run('office_raise_question', {
        task_id: 't9',
        context: 'No role could answer.',
        questions: [{ text: 'Why?', kind: 'text' }]
      })
    ).rejects.toThrow('No task with id t9.')
    expect(questions).toEqual([])
  })

  it('lists open and answered questions, with the answer when answered', async () => {
    const { run, deps, answerQuestion } = setup('techlead')
    await deps.questions.raise({ task: 't1', askedBy: 'techlead', text: 'Which currency?', context: 'None knew.' })
    await deps.questions.raise({ task: 't2', askedBy: 'techlead', text: 'Which port?', context: 'None knew.' })
    answerQuestion('q1', 'use 8080')

    expect(await run('office_list_questions')).toBe(
      '- q1: answered, task t1, "Which currency?", answer: use 8080\n- q2: open, task t2, "Which port?"'
    )
  })
})
