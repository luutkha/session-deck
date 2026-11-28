import { describe, expect, it } from 'vitest'
import { DEFAULT_OFFICE_TEMPLATES } from '../../shared/officeTemplates'
import type { OfficeQuestion, OfficeRole, OfficeRoleTemplate } from '../../shared/officeTypes'
import type { OfficeDeveloperInfo, OfficeTask, OfficeTaskStatus, OfficeToolDeps } from './officeContract'
import { createOfficeTools } from './officeTools'

interface SetupOptions {
  readonly sessionId?: string
  readonly templateOverrides?: Partial<Record<OfficeRole, OfficeRoleTemplate>>
  /** null means no Tech Lead session exists. */
  readonly techLeadSession?: string | null
}

function setup(role: OfficeRole, options: SetupOptions = {}) {
  let clock = 1000
  let taskCounter = 0
  let developerCounter = 0
  let questionCounter = 0
  const tasks: OfficeTask[] = []
  const questions: OfficeQuestion[] = []
  const developers: OfficeDeveloperInfo[] = []
  const prompts: { readonly sessionId: string; readonly text: string }[] = []
  const asks: { readonly role: string; readonly from: string; readonly question: string }[] = []
  const createdDevelopers: { readonly name: string; readonly worktreeId?: string; readonly cwd?: string }[] = []
  const logs: { readonly tool: string; readonly detail: string }[] = []
  const sessionId = options.sessionId ?? (role === 'developer' ? 'dev-1' : `${role}-1`)
  let techLead = options.techLeadSession === undefined ? 'lead-1' : options.techLeadSession ?? undefined

  const template = (wanted: OfficeRole): OfficeRoleTemplate =>
    options.templateOverrides?.[wanted] ?? DEFAULT_OFFICE_TEMPLATES[wanted]

  const taskStore = {
    list: async (): Promise<readonly OfficeTask[]> => [...tasks],
    get: async (id: string): Promise<OfficeTask | undefined> => tasks.find((task) => task.id === id),
    create: async (input: { readonly title: string; readonly description: string }): Promise<OfficeTask> => {
      const task: OfficeTask = {
        id: `t${++taskCounter}`,
        title: input.title,
        description: input.description,
        status: 'planning',
        notes: [],
        createdAt: ++clock,
        updatedAt: clock
      }
      tasks.push(task)
      return task
    },
    update: async (
      id: string,
      patch: { readonly status?: OfficeTaskStatus; readonly developerSession?: string; readonly note?: string }
    ): Promise<OfficeTask> => {
      const index = tasks.findIndex((task) => task.id === id)
      if (index < 0) throw new Error(`No task with id ${id}.`)
      const current = tasks[index]
      const updated: OfficeTask = {
        ...current,
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.developerSession !== undefined ? { developerSession: patch.developerSession } : {}),
        ...(patch.note !== undefined ? { notes: [...current.notes, patch.note] } : {}),
        updatedAt: ++clock
      }
      tasks[index] = updated
      return updated
    }
  }

  // Mirrors QuestionHub's rules: an open question matches its task by trimmed, case-insensitive text.
  const questionHub = {
    list: async (): Promise<readonly OfficeQuestion[]> => [...questions],
    raise: async (input: {
      readonly task: string
      readonly askedBy: OfficeRole
      readonly text: string
      readonly context?: string
    }): Promise<OfficeQuestion> => {
      const question: OfficeQuestion = {
        id: `q${++questionCounter}`,
        task: input.task,
        askedBy: input.askedBy,
        text: input.text,
        context: input.context ?? '',
        status: 'open',
        createdAt: ++clock
      }
      questions.push(question)
      return question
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
      prompts.push({ sessionId: target, text: prompt })
    },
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
  }): OfficeTask => {
    const task: OfficeTask = {
      id: input.id,
      title: input.title ?? 'Build API',
      description: input.description ?? 'Add an endpoint.',
      status: input.status ?? 'planning',
      ...(input.developerSession !== undefined ? { developerSession: input.developerSession } : {}),
      notes: [],
      createdAt: ++clock,
      updatedAt: clock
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

const names = (role: OfficeRole): string[] => setup(role).tools.map((tool) => tool.name).sort()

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
})

describe('office_report', () => {
  it('updates the task note and tells the Tech Lead', async () => {
    const { run, addTask, prompts, tasks, logs } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })

    const answer = await run('office_report', { task_id: 't1', status: 'in-progress', message: 'Half done.' })

    expect(answer).toBe('Task t1 is now in-progress; the Tech Lead was told.')
    expect(tasks[0].status).toBe('in-progress')
    expect(tasks[0].notes).toEqual(['Half done.'])
    expect(prompts).toEqual([{ sessionId: 'lead-1', text: '[Office] dev-1 reported on t1: in-progress - Half done.' }])
    expect(logs.map((entry) => entry.tool)).toEqual(['office_report'])
  })

  it('maps done to review because only the Tech Lead closes a task', async () => {
    const { run, addTask, prompts, tasks } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })

    await run('office_report', { task_id: 't1', status: 'done', message: 'Implemented and tested.' })

    expect(tasks[0].status).toBe('review')
    expect(tasks[0].notes).toEqual(['Implemented and tested.'])
    expect(prompts[0].text).toContain('reported on t1: done - Implemented and tested.')
  })

  it('maps blocked to in-progress with a BLOCKED: note', async () => {
    const { run, addTask, prompts, tasks } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })

    await run('office_report', { task_id: 't1', status: 'blocked', message: 'No database access.' })

    expect(tasks[0].status).toBe('in-progress')
    expect(tasks[0].notes).toEqual(['BLOCKED: No database access.'])
    expect(prompts[0].text).toContain('reported on t1: blocked - No database access.')
  })

  it("refuses another developer's task", async () => {
    const { run, addTask, prompts, tasks } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-2' })

    await expect(run('office_report', { task_id: 't1', status: 'in-progress', message: 'Mine now.' })).rejects.toThrow(
      'Task t1 is not assigned to you (session dev-1).'
    )
    expect(tasks[0].status).toBe('assigned')
    expect(tasks[0].notes).toEqual([])
    expect(prompts).toEqual([])
  })

  it('still updates the task when there is no Tech Lead session to tell', async () => {
    const { run, addTask, prompts, tasks } = setup('developer', { techLeadSession: null })
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })

    const answer = await run('office_report', { task_id: 't1', status: 'review', message: 'Ready.' })

    expect(answer).toBe('Task t1 is now review.')
    expect(tasks[0].status).toBe('review')
    expect(prompts).toEqual([])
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
  it('assigns the task and sends the id, title, description, instructions and report rule', async () => {
    const { run, addTask, addDeveloper, tasks, prompts, logs } = setup('techlead')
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
    expect(prompts).toHaveLength(1)
    expect(prompts[0].sessionId).toBe('dev-1')
    expect(prompts[0].text).toContain('t1')
    expect(prompts[0].text).toContain('Build API')
    expect(prompts[0].text).toContain('Add a /health endpoint.')
    expect(prompts[0].text).toContain('Use Express.')
    expect(prompts[0].text).toContain(
      'Report progress and the result with the office_report tool; ask the Tech Lead with office_ask when blocked, never the user.'
    )
    expect(logs.map((entry) => entry.tool)).toEqual(['office_assign'])
  })

  it('refuses to assign a task whose question is pending by title', async () => {
    const { run, deps, addTask, addDeveloper, tasks, prompts } = setup('techlead')
    addTask({ id: 't1', title: 'Build API' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })
    await deps.questions.raise({ task: 'Build API', askedBy: 'techlead', text: 'Which port?' })

    await expect(run('office_assign', { task_id: 't1', developer: 'Alice' })).rejects.toThrow(
      'Task t1 is pending the real person\'s answer'
    )
    expect(tasks[0].status).toBe('planning')
    expect(prompts).toEqual([])
  })

  it('refuses to assign a task whose question is pending by id', async () => {
    const { run, deps, addTask, addDeveloper, tasks, prompts } = setup('techlead')
    addTask({ id: 't1', title: 'Build API' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })
    await deps.questions.raise({ task: 't1', askedBy: 'techlead', text: 'Which port?' })

    await expect(run('office_assign', { task_id: 't1', developer: 'Alice' })).rejects.toThrow('pending')
    expect(tasks[0].status).toBe('planning')
    expect(prompts).toEqual([])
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
    expect(tasks[0]).toMatchObject({ id: 't1', title: 'Build API', description: 'Add it.', status: 'planning' })
  })

  it('creates a developer with an optional cwd and returns its session', async () => {
    const { run, createdDevelopers } = setup('techlead')
    const answer = await run('office_create_developer', { name: 'Bob', cwd: 'C:\\work' })

    expect(answer).toBe('Developer Bob created (session dev-1).')
    expect(createdDevelopers).toEqual([{ name: 'Bob', cwd: 'C:\\work' }])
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

describe('office_raise_question and office_resume_task', () => {
  it('raises a question, pends the task, then resumes it with the latest answer', async () => {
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
        status: 'open'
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

  it('resumes a task that never had a question and says no answer was found', async () => {
    const { run, addTask, tasks } = setup('techlead')
    addTask({ id: 't1' })

    expect(await run('office_resume_task', { task_id: 't1' })).toBe(
      'Task t1 is back in progress. No answered question was found for it.'
    )
    expect(tasks[0].status).toBe('in-progress')
  })

  it('does not raise a question for an unknown task', async () => {
    const { run, questions } = setup('techlead')
    await expect(
      run('office_raise_question', { task_id: 't9', question: 'Why?', context: 'No role could answer.' })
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
