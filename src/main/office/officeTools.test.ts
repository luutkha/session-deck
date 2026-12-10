import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_OFFICE_TEMPLATES } from '../../shared/officeTemplates'
import type { OfficeAdvisorRole, OfficeQuestion, OfficeQueuedDeveloper, OfficeReviewResult, OfficeRole, OfficeRoleTemplate, OfficeTaskIssue, OfficeTaskPaused, OfficeTaskPlan, OfficeTaskPr, OfficeTaskPriority, OfficeTestResult } from '../../shared/officeTypes'
import { isBuiltinRole } from '../../shared/officeTypes'
import type {
  OfficeCreateDeveloperInput,
  OfficeDeveloperInfo,
  OfficeFlowEvent,
  OfficeFlowOutcome,
  OfficeQuestionDraft,
  OfficeTask,
  OfficeTaskCreateInput,
  OfficeTaskPatch,
  OfficeTaskStatus,
  OfficeToolDeps
} from './officeContract'
import { createOfficeTools, setAskWaitMs } from './officeTools'

afterEach(() => {
  setAskWaitMs()
})

function deferredAnswer() {
  let resolve: (value: string) => void = () => undefined
  let reject: (error: unknown) => void = () => undefined
  const promise = new Promise<string>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20))

interface SetupOptions {
  readonly sessionId?: string
  /** D117: display name used for ticket-bound Tester reclaim. */
  readonly sessionName?: string
  /** D117: which tester session ids still exist (default: all bound ids exist). */
  readonly testerSessionExists?: (sessionId: string) => boolean
  readonly templateOverrides?: Partial<Record<OfficeRole, OfficeRoleTemplate>>
  /** null means no Tech Lead session exists. */
  readonly techLeadSession?: string | null
  /** D102: the advisers that exist now. */
  readonly advisorRoles?: readonly OfficeAdvisorRole[]
  readonly repos?: readonly { readonly id: string; readonly name: string; readonly path: string }[]
  readonly reviewer?: OfficeAdvisorRole | ''
  /** Simulates a closed developer session: the hold still stands, but the notice cannot be typed. */
  readonly sendPromptFails?: boolean
  /** D103: the workflow requires a passing Tester verdict before done. */
  readonly testBeforeDone?: boolean
  /** D103: the folder of each developer session (unknown ids are not listed). */
  readonly developerFolders?: Readonly<Record<string, string>>
  /** Simulates the Tester switched off: ensureTester rejects with this message. */
  readonly testerOff?: string
  /** Simulates a closed Tech Lead session: the verdict still stands, but the step cannot be typed. */
  readonly sendStepFails?: boolean
  /** D104: the workflow asks the person to approve the plan before developers start. */
  readonly approvePlan?: boolean
  /** D104: simulates project memory that cannot be written: saveLessons rejects with this message. */
  readonly saveLessonsFails?: string
  /** Simulates adviser ask timeout/failure from Office wiring. */
  readonly askRoleFails?: string
  /** Override adviser ask behavior per call (used for retry/reroute tests). */
  readonly askRoleImpl?: (role: OfficeAdvisorRole, from: OfficeRole, question: string) => Promise<string>
  /** Optional adviser routing hint from workflow rules. */
  readonly suggestAdvisor?: (question: string, except?: OfficeAdvisorRole) => OfficeAdvisorRole | undefined
  /** D120: false when the max parallel developers cap is reached. */
  readonly developerSlotFree?: () => boolean
  /** D120: true when the person wrote a Jira guide; absent keeps the old D114 behaviour. */
  readonly jiraEnabled?: () => boolean
  /** D120: the app's auto-flow; handled events skip the usual Tech Lead/PM notify. */
  readonly flowEvent?: (event: OfficeFlowEvent) => Promise<OfficeFlowOutcome>
  /** D121: every adviser that may review. */
  readonly reviewerRoles?: readonly OfficeAdvisorRole[]
  /** D121: the adviser expected to review a task now. */
  readonly expectedReviewer?: (task: OfficeTask) => OfficeAdvisorRole | undefined
  /** D123: simulates a task with nobody to nudge (the wiring's own error text). */
  readonly nudgeFails?: string
}

function setup(role: OfficeRole, options: SetupOptions = {}) {
  let clock = 1000
  let taskCounter = 0
  let developerCounter = 0
  let questionCounter = 0
  let batchCounter = 0
  let testerRequests = 0
  const tasks: OfficeTask[] = []
  const questions: OfficeQuestion[] = []
  const developers: OfficeDeveloperInfo[] = []
  const prompts: { readonly sessionId: string; readonly text: string }[] = []
  const steps: { readonly taskId: string; readonly sessionId: string; readonly label: string; readonly text: string }[] = []
  const reports: { readonly taskId: string; readonly markdown: string }[] = []
  const asks: { readonly role: string; readonly from: string; readonly question: string }[] = []
  const createdDevelopers: OfficeCreateDeveloperInput[] = []
  const logs: { readonly tool: string; readonly detail: string; readonly taskId?: string }[] = []
  const planNotices: string[] = []
  const savedLessons: { readonly taskId: string; readonly lessons: readonly string[] }[] = []
  const cancelled: { readonly taskId: string; readonly byRole: OfficeRole }[] = []
  const nudges: { readonly taskId: string; readonly message?: string }[] = []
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
        // D105: a backlog task waits for the person's Start.
        status: input.backlog === true ? 'backlog' : 'planning',
        notes: [],
        createdAt: ++clock,
        updatedAt: clock,
        origin: input.origin ?? 'user',
        ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
        ...(input.repoId !== undefined ? { repoId: input.repoId } : {}),
        ...(input.repoIds !== undefined ? { repoIds: input.repoIds } : {}),
        ...(input.dependsOn !== undefined ? { dependsOn: input.dependsOn } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.issue !== undefined ? { issue: input.issue } : {}),
        ...(input.acceptance !== undefined ? { acceptance: input.acceptance } : {}),
        ...(input.flowRoute !== undefined ? { flowRoute: input.flowRoute } : {}),
        ...(input.flowVersion !== undefined ? { flowVersion: input.flowVersion } : {}),
        ...(input.scope !== undefined ? { scope: input.scope } : {})
      }
      tasks.push(task)
      return task
    },
    update: async (id: string, patch: OfficeTaskPatch): Promise<OfficeTask> => {
      const index = tasks.findIndex((task) => task.id === id)
      if (index < 0) throw new Error(`No task with id ${id}.`)
      const current = tasks[index]
      const consulted =
        patch.consulted === undefined || current.consulted?.includes(patch.consulted) === true
          ? current.consulted
          : [...(current.consulted ?? []), patch.consulted]
      // D105: null clears a pause, which a spread alone cannot do.
      const paused = patch.paused === undefined ? current.paused : patch.paused === null ? undefined : patch.paused
      const stuck = patch.stuck === undefined ? current.stuck : patch.stuck === null ? undefined : patch.stuck
      const ownerRole =
        patch.ownerRole === undefined
          ? current.ownerRole
          : patch.ownerRole === null
            ? undefined
            : patch.ownerRole
      let updated: OfficeTask = {
        ...current,
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.developerSession !== undefined ? { developerSession: patch.developerSession } : {}),
        ...(patch.testerSession !== undefined ? { testerSession: patch.testerSession } : {}),
        ...(patch.note !== undefined ? { notes: [...current.notes, patch.note] } : {}),
        ...(patch.heldFrom !== undefined && patch.heldFrom !== null ? { heldFrom: patch.heldFrom } : {}),
        ...(patch.lastStep !== undefined ? { lastStep: patch.lastStep } : {}),
        ...(patch.report !== undefined ? { report: patch.report } : {}),
        ...(patch.repoId !== undefined ? { repoId: patch.repoId } : {}),
        ...(consulted !== undefined ? { consulted } : {}),
        ...(patch.test !== undefined ? { test: patch.test } : {}),
        ...(patch.plan !== undefined ? { plan: patch.plan } : {}),
        ...(paused !== undefined ? { paused } : {}),
        ...(stuck !== undefined ? { stuck } : {}),
        ...(ownerRole !== undefined ? { ownerRole } : {}),
        ...(patch.intent !== undefined ? { intent: patch.intent } : {}),
        ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
        ...(patch.reviewed !== undefined ? { reviewed: patch.reviewed } : {}),
        ...(patch.budgetUsd !== undefined ? { budgetUsd: patch.budgetUsd } : {}),
        ...(patch.testStale !== undefined ? { testStale: patch.testStale } : {}),
        ...(patch.acceptance !== undefined ? { acceptance: patch.acceptance } : {}),
        ...(patch.review !== undefined ? { review: patch.review } : {}),
        ...(patch.pr !== undefined && patch.pr !== null ? { pr: patch.pr } : {}),
        ...(patch.attempt !== undefined ? { attempt: patch.attempt } : {}),
        ...(patch.queuedDeveloper !== undefined && patch.queuedDeveloper !== null
          ? { queuedDeveloper: patch.queuedDeveloper }
          : {}),
        ...(patch.briefPath !== undefined && patch.briefPath !== null ? { briefPath: patch.briefPath } : {}),
        ...(patch.budgetWarned !== undefined ? { budgetWarned: patch.budgetWarned } : {}),
        ...(patch.flowRouteId !== undefined && patch.flowRouteId !== null ? { flowRouteId: patch.flowRouteId } : {}),
        ...(patch.flowStep !== undefined ? { flowStep: patch.flowStep } : {}),
        ...(patch.flowRoute !== undefined && patch.flowRoute !== null ? { flowRoute: patch.flowRoute } : {}),
        ...(patch.flowVersion !== undefined && patch.flowVersion !== null ? { flowVersion: patch.flowVersion } : {}),
        ...(patch.size !== undefined ? { size: patch.size } : {}),
        ...(patch.scope !== undefined ? { scope: patch.scope } : {}),
        ...(patch.scopeWait !== undefined && patch.scopeWait !== null ? { scopeWait: patch.scopeWait } : {}),
        ...(patch.risk !== undefined && patch.risk !== null ? { risk: patch.risk } : {}),
        ...(patch.syncBase !== undefined && patch.syncBase !== null ? { syncBase: patch.syncBase } : {}),
        ...(patch.adviserCostUsd !== undefined ? { adviserCostUsd: patch.adviserCostUsd } : {}),
        updatedAt: ++clock
      }
      if (patch.ownerRole === null) {
        const { ownerRole: _cleared, ...rest } = updated
        updated = rest
      }
      if (patch.pr === null) {
        const { pr: _cleared, ...rest } = updated
        updated = rest
      }
      if (patch.queuedDeveloper === null) {
        const { queuedDeveloper: _cleared, ...rest } = updated
        updated = rest
      }
      if (patch.briefPath === null) {
        const { briefPath: _cleared, ...rest } = updated
        updated = rest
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
    readonly flow?: OfficeQuestion['flow']
    readonly expiresAt?: number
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
      ...(input.batchId !== undefined ? { batchId: input.batchId } : {}),
      ...(input.flow !== undefined ? { flow: input.flow } : {}),
      ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {})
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
      readonly flow?: OfficeQuestion['flow']
      readonly expiresAt?: number
    }): Promise<OfficeQuestion> => addQuestionRecord(input),
    raiseBatch: async (input: {
      readonly task: string
      readonly askedBy: OfficeRole
      readonly context?: string
      readonly questions: readonly OfficeQuestionDraft[]
      readonly flow?: OfficeQuestion['flow']
      readonly expiresAt?: number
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
          ...(input.flow !== undefined ? { flow: input.flow } : {}),
          ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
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
    approvePlan: () => options.approvePlan === true,
    notifyPlan: (taskId) => {
      planNotices.push(taskId)
    },
    saveLessons: async (taskId, lessons) => {
      if (options.saveLessonsFails !== undefined) throw new Error(options.saveLessonsFails)
      savedLessons.push({ taskId, lessons })
    },
    // D119: the one cancel path; the fake keeps the tool from patching the status itself.
    cancelTask: async (taskId, byRole) => {
      cancelled.push({ taskId, byRole })
      const index = tasks.findIndex((task) => task.id === taskId)
      if (index < 0) throw new Error(`No task with id ${taskId}.`)
      tasks[index] = { ...tasks[index], status: 'cancelled', updatedAt: ++clock }
    },
    advisorRoles: () => options.advisorRoles ?? ['ba', 'sa', 'techlead', 'dba'],
    askRole: async (advisorRole, from, question) => {
      if (options.askRoleImpl !== undefined) return options.askRoleImpl(advisorRole, from, question)
      if (options.askRoleFails !== undefined) throw new Error(options.askRoleFails)
      asks.push({ role: advisorRole, from, question })
      return `Answer from ${advisorRole}`
    },
    suggestAdvisor: (question, except) => options.suggestAdvisor?.(question, except),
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
    // D123: the PM's office_nudge reaches the wiring's own nudge for the task's current owner.
    nudgeTask: async (taskId, message) => {
      if (options.nudgeFails !== undefined) throw new Error(options.nudgeFails)
      nudges.push({ taskId, ...(message !== undefined ? { message } : {}) })
    },
    sendStep: async (taskId, target, label, prompt) => {
      if (options.sendStepFails === true) throw new Error('session is closed')
      steps.push({ taskId, sessionId: target, label, text: prompt })
    },
    saveReport: async (taskId, markdown) => {
      reports.push({ taskId, markdown })
      const index = tasks.findIndex((task) => task.id === taskId)
      if (index < 0) throw new Error(`No task with id ${taskId}.`)
      const summaryLine = markdown.trim().split('\n').find((line) => line.trim().length > 0) ?? taskId
      tasks[index] = {
        ...tasks[index],
        report: { summary: summaryLine.replace(/^#\s*/, '').slice(0, 120), at: ++clock, read: false },
        notes: [...tasks[index].notes, 'Report ready']
      }
    },
    repos: () => [...repos],
    reviewer: () => reviewer,
    testBeforeDone: () => options.testBeforeDone === true,
    developerFolder: (target) => options.developerFolders?.[target],
    ensureTester: async () => {
      if (options.testerOff !== undefined) throw new Error(options.testerOff)
      testerRequests += 1
      return { sessionId: 'tester-1', name: 'Tester', created: false }
    },
    ensureAdvisor: async (advisorRole) => {
      const sessionId = `${advisorRole}-session`
      return { sessionId, name: template(advisorRole).title }
    },
    handoffBrief: (task, advisorRole, expected, constraints) => {
      const extra = constraints.length > 0 ? ` [${constraints}]` : ''
      return `Handoff ${task.id} -> ${advisorRole}: ${expected}${extra}`
    },
    findDeveloper: (nameOrId) => {
      const wanted = nameOrId.trim().toLowerCase()
      const matches = developers.filter(
        (developer) => developer.sessionId === nameOrId.trim() || developer.name.trim().toLowerCase() === wanted
      )
      return matches.length === 1 ? matches[0] : undefined
    },
    techLeadSession: () => techLead,
    pmSession: () => 'pm-session',
    testerSessionExists: options.testerSessionExists,
    ...(options.flowEvent !== undefined ? { flowEvent: options.flowEvent } : {}),
    ...(options.reviewerRoles !== undefined ? { reviewerRoles: () => options.reviewerRoles ?? [] } : {}),
    ...(options.expectedReviewer !== undefined ? { expectedReviewer: options.expectedReviewer } : {}),
    ...(options.developerSlotFree !== undefined ? { developerSlotFree: options.developerSlotFree } : {}),
    ...(options.jiraEnabled !== undefined ? { jiraEnabled: options.jiraEnabled } : {}),
    log: (tool, detail, taskId) => {
      logs.push({ tool, detail, ...(taskId !== undefined ? { taskId } : {}) })
    }
  }

  const tools = createOfficeTools(
    { role, sessionId, ...(options.sessionName !== undefined ? { sessionName: options.sessionName } : {}) },
    deps
  )

  const addTask = (input: {
    readonly id: string
    readonly title?: string
    readonly description?: string
    readonly status?: OfficeTaskStatus
    readonly developerSession?: string
    readonly testerSession?: string
    readonly origin?: 'user' | 'techlead'
    readonly parentId?: string
    readonly repoId?: string
    readonly repoIds?: readonly string[]
    readonly notes?: readonly string[]
    readonly consulted?: readonly OfficeAdvisorRole[]
    readonly test?: OfficeTestResult
    readonly dependsOn?: readonly string[]
    readonly plan?: OfficeTaskPlan
    readonly priority?: OfficeTaskPriority
    readonly paused?: OfficeTaskPaused
    readonly issue?: OfficeTaskIssue
    readonly testStale?: boolean
    readonly intent?: 'build' | 'test'
    readonly ownerRole?: OfficeAdvisorRole
    readonly ticketId?: string
    readonly testRef?: string
    readonly report?: OfficeTask['report']
    readonly acceptance?: readonly string[]
    readonly review?: OfficeReviewResult
    readonly pr?: OfficeTaskPr
    readonly attempt?: number
    readonly queuedDeveloper?: OfficeQueuedDeveloper
    readonly briefPath?: string
    readonly budgetWarned?: boolean
    readonly flowRouteId?: string
    readonly flowStep?: number
    readonly flowRoute?: OfficeTask['flowRoute']
    readonly flowVersion?: number
    readonly size?: OfficeTask['size']
    readonly scope?: readonly string[]
  }): OfficeTask => {
    const task: OfficeTask = {
      id: input.id,
      title: input.title ?? 'Build API',
      description: input.description ?? 'Add an endpoint.',
      status: input.status ?? 'planning',
      ...(input.developerSession !== undefined ? { developerSession: input.developerSession } : {}),
      ...(input.testerSession !== undefined ? { testerSession: input.testerSession } : {}),
      notes: input.notes ?? [],
      createdAt: ++clock,
      updatedAt: clock,
      origin: input.origin ?? 'techlead',
      ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
      ...(input.repoId !== undefined ? { repoId: input.repoId } : {}),
      ...(input.repoIds !== undefined ? { repoIds: input.repoIds } : {}),
      ...(input.consulted !== undefined ? { consulted: input.consulted } : {}),
      ...(input.test !== undefined ? { test: input.test } : {}),
      ...(input.dependsOn !== undefined ? { dependsOn: input.dependsOn } : {}),
      ...(input.plan !== undefined ? { plan: input.plan } : {}),
      ...(input.priority !== undefined ? { priority: input.priority } : {}),
      ...(input.paused !== undefined ? { paused: input.paused } : {}),
      ...(input.issue !== undefined ? { issue: input.issue } : {}),
      ...(input.testStale !== undefined ? { testStale: input.testStale } : {}),
      ...(input.intent !== undefined ? { intent: input.intent } : {}),
      ...(input.ownerRole !== undefined ? { ownerRole: input.ownerRole } : {}),
      ...(input.ticketId !== undefined ? { ticketId: input.ticketId } : {}),
      ...(input.testRef !== undefined ? { testRef: input.testRef } : {}),
      ...(input.report !== undefined ? { report: input.report } : {}),
      ...(input.acceptance !== undefined ? { acceptance: input.acceptance } : {}),
      ...(input.review !== undefined ? { review: input.review } : {}),
      ...(input.pr !== undefined ? { pr: input.pr } : {}),
      ...(input.attempt !== undefined ? { attempt: input.attempt } : {}),
      ...(input.queuedDeveloper !== undefined ? { queuedDeveloper: input.queuedDeveloper } : {}),
      ...(input.briefPath !== undefined ? { briefPath: input.briefPath } : {}),
      ...(input.budgetWarned !== undefined ? { budgetWarned: input.budgetWarned } : {}),
      ...(input.flowRouteId !== undefined ? { flowRouteId: input.flowRouteId } : {}),
      ...(input.flowStep !== undefined ? { flowStep: input.flowStep } : {}),
      ...(input.flowRoute !== undefined ? { flowRoute: input.flowRoute } : {}),
      ...(input.flowVersion !== undefined ? { flowVersion: input.flowVersion } : {}),
      ...(input.size !== undefined ? { size: input.size } : {}),
      ...(input.scope !== undefined ? { scope: input.scope } : {})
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
    planNotices,
    savedLessons,
    cancelled,
    nudges,
    sessionId,
    addTask,
    testerRequests: () => testerRequests,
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
  it('gives a developer only ask, list_tasks, report and get_task', () => {
    expect(names('developer')).toEqual(['office_ask', 'office_get_task', 'office_list_tasks', 'office_report'].sort())
  })

  it('gives the Tech Lead all of its tools', () => {
    expect(names('techlead')).toEqual(
      [
        'office_ask',
        'office_assign',
        'office_assign_developer',
        'office_create_developer',
        'office_create_task',
        'office_get_task',
        'office_list_developers',
        'office_list_questions',
        'office_list_repos',
        'office_list_tasks',
        'office_raise_question',
        'office_request_test',
        'office_resume_task',
        'office_set_task_status',
        'office_submit_plan'
      ].sort()
    )
  })

  it('gives the Tester ask, list_tasks, report, test_report, get_task and Question hub tools', () => {
    expect(names('tester')).toEqual(
      [
        'office_ask',
        'office_get_task',
        'office_list_questions',
        'office_list_tasks',
        'office_raise_question',
        'office_report',
        'office_resume_task',
        'office_test_report'
      ].sort()
    )
  })

  it('D116: gives BA ask, list_tasks, report, get_task and Question hub tools', () => {
    expect(names('ba')).toEqual(
      [
        'office_ask',
        'office_get_task',
        'office_list_questions',
        'office_list_tasks',
        'office_raise_question',
        'office_report',
        'office_resume_task'
      ].sort()
    )
  })

  it('gives sa and dba ask, list_tasks, report and get_task', () => {
    for (const role of ['sa', 'dba'] as const) {
      expect(names(role)).toEqual(['office_ask', 'office_get_task', 'office_list_tasks', 'office_report'])
    }
  })

  it('gives PM ask, list_tasks, handoff, nudge, raise_question, set_task_status and get_task', () => {
    expect(names('pm')).toEqual(
      [
        'office_ask',
        'office_get_task',
        'office_handoff',
        'office_list_tasks',
        'office_nudge',
        'office_raise_question',
        'office_set_task_status'
      ].sort()
    )
  })

  it('gives a custom adviser ask, list_tasks, report and get_task', () => {
    const po: OfficeRoleTemplate = {
      ...DEFAULT_OFFICE_TEMPLATES.ba,
      role: 'custom-po',
      title: 'Product Owner',
      hubFolder: 'po'
    }
    expect(names('custom-po', { templateOverrides: { 'custom-po': po } })).toEqual([
      'office_ask',
      'office_get_task',
      'office_list_tasks',
      'office_report'
    ])
  })

  it('D120: adds office_review_report only to the workflow reviewer', () => {
    expect(names('sa', { reviewer: 'sa' })).toContain('office_review_report')
    // Another adviser keeps its usual list; no reviewer means nobody gets the tool.
    expect(names('dba', { reviewer: 'sa' })).not.toContain('office_review_report')
    expect(names('sa')).not.toContain('office_review_report')
  })

  it('D121: lists office_review_report for every review role of the flow', () => {
    expect(names('dba', { reviewerRoles: ['sa', 'dba'] })).toContain('office_review_report')
    expect(names('sa', { reviewerRoles: ['sa', 'dba'] })).toContain('office_review_report')
    // A role outside the listed reviewers keeps its usual list.
    expect(names('ba', { reviewerRoles: ['sa', 'dba'] })).not.toContain('office_review_report')
  })
})

describe('office_handoff', () => {
  it('records owner and sends a brief to Tech Lead', async () => {
    const { run, addTask, steps, tasks } = setup('pm', {
      advisorRoles: ['pm', 'techlead', 'ba', 'sa', 'dba', 'tester']
    })
    addTask({ id: 't1', status: 'planning', origin: 'user' })

    const result = await run('office_handoff', {
      task_id: 't1',
      role: 'techlead',
      expected: 'Ship the API',
      constraints: 'No schema change'
    })

    expect(result).toContain('Tech Lead')
    expect(tasks[0]?.ownerRole).toBe('techlead')
    expect(steps).toEqual([
      {
        taskId: 't1',
        sessionId: 'techlead-session',
        label: 'Handoff to Tech Lead',
        text: 'Handoff t1 -> techlead: Ship the API [No schema change]'
      }
    ])
  })

  it('hands tester ownership to the ticket-bound Tester session', async () => {
    const { run, addTask, steps, tasks } = setup('pm', {
      advisorRoles: ['pm', 'techlead', 'tester']
    })
    addTask({ id: 't2', status: 'planning', origin: 'user', intent: 'build' })

    const result = await run('office_handoff', {
      task_id: 't2',
      role: 'tester',
      expected: 'Verify SHGHL-1'
    })

    expect(result).toContain('Tester')
    expect(tasks[0]?.ownerRole).toBe('tester')
    expect(tasks[0]?.intent).toBe('test')
    expect(tasks[0]?.testerSession).toBe('tester-1')
    expect(steps[0]?.sessionId).toBe('tester-1')
    expect(steps[0]?.label).toBe('Handoff to Tester')
  })

  it('refuses handoff from non-PM roles', async () => {
    const { run, addTask } = setup('ba', { advisorRoles: ['pm', 'ba', 'techlead'] })
    addTask({ id: 't3' })
    await expect(
      run('office_handoff', { task_id: 't3', role: 'techlead', expected: 'Plan it' })
    ).rejects.toThrow('No tool office_handoff')
  })

  it('D119: refuses a task on hold for the real person', async () => {
    const { run, deps, addTask, tasks, steps } = setup('pm', {
      advisorRoles: ['pm', 'techlead', 'ba']
    })
    addTask({ id: 't1' })
    await deps.questions.raise({ task: 't1', askedBy: 'techlead', text: 'Which port?' })

    await expect(
      run('office_handoff', { task_id: 't1', role: 'techlead', expected: 'Ship it' })
    ).rejects.toThrow('Task t1 is on hold until the real person answers; hand it off after the answers.')
    expect(tasks[0].ownerRole).toBeUndefined()
    expect(steps).toEqual([])
  })

  it('D119: refuses a sub-task whose parent is on hold', async () => {
    const { run, deps, addTask, tasks, steps } = setup('pm', {
      advisorRoles: ['pm', 'techlead', 'ba']
    })
    addTask({ id: 'p1', origin: 'user' })
    addTask({ id: 't1', parentId: 'p1' })
    await deps.questions.raise({ task: 'p1', askedBy: 'techlead', text: 'Which port?' })

    await expect(
      run('office_handoff', { task_id: 't1', role: 'ba', expected: 'Write the requirements' })
    ).rejects.toThrow('on hold until the real person answers')
    expect(tasks[1].ownerRole).toBeUndefined()
    expect(steps).toEqual([])
  })

  it('D119: refuses a paused task, or a sub-task of a paused one', async () => {
    const { run, addTask, tasks, steps } = setup('pm', {
      advisorRoles: ['pm', 'techlead', 'ba']
    })
    addTask({ id: 't1', paused: { reason: 'quota', at: 5 } })
    addTask({ id: 'p2', origin: 'user', paused: { reason: 'budget', at: 5 } })
    addTask({ id: 't2', parentId: 'p2' })

    await expect(
      run('office_handoff', { task_id: 't1', role: 'techlead', expected: 'Ship it' })
    ).rejects.toThrow('Task t1 is paused (quota): the person must press Continue first.')
    await expect(
      run('office_handoff', { task_id: 't2', role: 'techlead', expected: 'Ship it' })
    ).rejects.toThrow('Task p2 is paused (budget): the person must press Continue first.')
    expect(tasks.every((task) => task.ownerRole === undefined)).toBe(true)
    expect(steps).toEqual([])
  })
})

describe('office_nudge (D123)', () => {
  it('lets the PM nudge the task owner and carries its message', async () => {
    const { run, addTask, nudges, logs } = setup('pm', { advisorRoles: ['pm', 'techlead'] })
    addTask({ id: 't1', title: 'Dark mode', status: 'in-progress', ownerRole: 'techlead' })

    const result = await run('office_nudge', { task_id: 't1', message: ' Any news on the theme?' })

    expect(nudges).toEqual([{ taskId: 't1', message: 'Any news on the theme?' }])
    expect(result).toContain('task t1')
    expect(result).toContain('techlead')
    expect(logs.filter((entry) => entry.tool === 'office_nudge')).toHaveLength(1)
  })

  it('sends no message when the PM gives none', async () => {
    const { run, addTask, nudges } = setup('pm', { advisorRoles: ['pm'] })
    addTask({ id: 't1', status: 'in-progress' })

    await run('office_nudge', { task_id: 't1' })

    expect(nudges).toEqual([{ taskId: 't1' }])
  })

  it('is PM-only', async () => {
    const { run, addTask } = setup('techlead', { advisorRoles: ['pm', 'techlead'] })
    addTask({ id: 't1', status: 'in-progress' })

    await expect(run('office_nudge', { task_id: 't1' })).rejects.toThrow('No tool office_nudge')
  })

  it('refuses an unknown task and a finished one', async () => {
    const { run, addTask, nudges } = setup('pm', { advisorRoles: ['pm'] })

    await expect(run('office_nudge', { task_id: 'gone' })).rejects.toThrow('No task with id gone.')

    addTask({ id: 'done-1', status: 'done' })
    await expect(run('office_nudge', { task_id: 'done-1' })).rejects.toThrow('Task done-1 is done')
    expect(nudges).toEqual([])
  })

  it('surfaces the wiring error when there is no owner to nudge', async () => {
    const { run, addTask } = setup('pm', {
      advisorRoles: ['pm'],
      nudgeFails: 'There is no one to nudge for this task yet.'
    })
    addTask({ id: 't1', status: 'planning' })

    await expect(run('office_nudge', { task_id: 't1' })).rejects.toThrow('There is no one to nudge')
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

  it('records the consulted adviser and the question on the task when task_id is given', async () => {
    const { run, addTask, tasks } = setup('techlead')
    addTask({ id: 't1' })

    const answer = await run('office_ask', { role: 'sa', question: 'Which shape?', task_id: 't1' })

    expect(answer).toBe('Solution Architect answers: Answer from sa')
    expect(tasks[0].consulted).toEqual(['sa'])
    expect(tasks[0].notes).toEqual(['Consulted Solution Architect: Which shape?'])
  })

  it('records the role once, however often it is asked', async () => {
    const { run, addTask, tasks } = setup('techlead')
    addTask({ id: 't1' })

    await run('office_ask', { role: 'sa', question: 'Which shape?', task_id: 't1' })
    await run('office_ask', { role: 'sa', question: 'And which store?', task_id: 't1' })

    expect(tasks[0].consulted).toEqual(['sa'])
    expect(tasks[0].notes).toEqual(['Consulted Solution Architect: Which shape?', 'Consulted Solution Architect: And which store?'])
  })

  it('clips a long consulted question to 120 characters', async () => {
    const { run, addTask, tasks } = setup('techlead')
    addTask({ id: 't1' })
    const question = 'Why '.repeat(60).trim()

    await run('office_ask', { role: 'sa', question, task_id: 't1' })

    expect(tasks[0].notes?.[0]).toBe(`Consulted Solution Architect: ${'Why '.repeat(29)}Why…`)
    expect(tasks[0].notes?.[0].length).toBeLessThanOrEqual('Consulted Solution Architect: '.length + 120)
  })

  it('still answers when the task_id names no task, and records nothing', async () => {
    const { run, asks } = setup('techlead')

    expect(await run('office_ask', { role: 'sa', question: 'Which shape?', task_id: 't9' })).toBe(
      'Solution Architect answers: Answer from sa'
    )
    expect(asks).toHaveLength(1)
  })

  it('does not record a consulted adviser when no task_id is given', async () => {
    const { run, addTask, tasks } = setup('techlead')
    addTask({ id: 't1' })

    await run('office_ask', { role: 'sa', question: 'Which shape?' })

    expect(tasks[0].consulted).toBeUndefined()
    expect(tasks[0].notes).toEqual([])
  })

  it('D119: a timed-out ask is not retried, not rerouted, and answers busy', async () => {
    let calls = 0
    const { run, addTask, tasks } = setup('techlead', {
      askRoleImpl: async () => {
        calls += 1
        throw new Error('Office could not get an answer from sa: the adviser did not finish within 300 s')
      },
      suggestAdvisor: () => 'ba'
    })
    addTask({ id: 't1' })

    await expect(run('office_ask', { role: 'sa', question: 'Which shape?', task_id: 't1' })).resolves.toBe(
      'Solution Architect is busy and did not answer within the wait. Continue without it, ask another role, or try again later.'
    )
    expect(calls).toBe(1)
    expect(tasks[0].consulted).toBeUndefined()
    expect(tasks[0].stuck).toBeUndefined()
    expect(tasks[0].notes).toEqual([])
  })

  it('D119: an adviser cut by the usage limit is busy too, without a retry', async () => {
    let calls = 0
    const { run, addTask, tasks } = setup('techlead', {
      askRoleImpl: async () => {
        calls += 1
        throw new Error("Office could not get an answer from sa: the adviser hit Claude's usage limit")
      },
      suggestAdvisor: () => 'ba'
    })
    addTask({ id: 't1' })

    const answer = await run('office_ask', { role: 'sa', question: 'Which shape?', task_id: 't1' })

    expect(answer).toContain('is busy and did not answer within the wait')
    expect(calls).toBe(1)
    expect(tasks[0].notes).toEqual([])
  })

  it('D119: sends the task id with the question so the asked role can read it', async () => {
    const { run, addTask, asks } = setup('techlead')
    addTask({ id: 't1' })

    await run('office_ask', { role: 'sa', question: 'Which shape?', task_id: 't1' })

    expect(asks).toEqual([{ role: 'sa', from: 'techlead', question: 'Task t1: Which shape?' }])
  })

  it('D119: mentions office_get_task in the ask description', () => {
    const { tools } = setup('techlead')
    const ask = tools.find((tool) => tool.name === 'office_ask')
    expect(ask?.description).toContain('office_get_task')
  })

  it('still retries a transient ask failure that is not a timeout', async () => {
    let calls = 0
    const { run, addTask, tasks } = setup('techlead', {
      askRoleImpl: async (askedRole) => {
        calls += 1
        if (askedRole === 'sa' && calls === 1) throw new Error('temporary socket error')
        return `Answer from ${askedRole}`
      }
    })
    addTask({ id: 't1' })

    await expect(run('office_ask', { role: 'sa', question: 'Which shape?', task_id: 't1' })).resolves.toBe(
      'Solution Architect answers: Answer from sa'
    )
    expect(calls).toBe(2)
    expect(tasks[0].stuck).toBeUndefined()
  })

  it('retries once and succeeds without marking the task stuck', async () => {
    let calls = 0
    const { run, addTask, tasks } = setup('techlead', {
      askRoleImpl: async (askedRole) => {
        calls += 1
        if (askedRole === 'sa' && calls === 1) throw new Error('temporary timeout')
        return `Answer from ${askedRole}`
      }
    })
    addTask({ id: 't1' })

    await expect(run('office_ask', { role: 'sa', question: 'Which shape?', task_id: 't1' })).resolves.toBe(
      'Solution Architect answers: Answer from sa'
    )
    expect(calls).toBe(2)
    expect(tasks[0].stuck).toBeUndefined()
  })

  it('D120: a failed ask is reported, not rerouted to another adviser', async () => {
    let calls = 0
    const { run, addTask, tasks } = setup('techlead', {
      askRoleImpl: async (askedRole) => {
        calls += 1
        if (askedRole === 'sa') throw new Error('sa timeout')
        return `Answer from ${askedRole}`
      },
      suggestAdvisor: () => 'ba'
    })
    addTask({ id: 't1' })

    await expect(run('office_ask', { role: 'sa', question: 'Which shape?', task_id: 't1' })).rejects.toThrow(
      'sa timeout Ask another role with office_ask, or tell the PM.'
    )
    expect(calls).toBe(2)
    expect(tasks[0].consulted).toBeUndefined()
    expect(tasks[0].stuck).toMatchObject({ role: 'sa', count: 1 })
  })

  it('D120: after 60 s the asker carries on and the late answer is typed into its session', async () => {
    setAskWaitMs(1)
    const late = deferredAnswer()
    const { run, addTask, tasks, prompts } = setup('techlead', {
      askRoleImpl: async () => late.promise
    })
    addTask({ id: 't1' })

    const answer = await run('office_ask', { role: 'sa', question: 'Which shape?', task_id: 't1' })

    expect(answer).toBe(
      'Solution Architect is still working on it; carry on. Its answer will be typed into your session as "[Office] Answer from Solution Architect ...".'
    )
    expect(tasks[0].consulted).toBeUndefined()

    late.resolve('Use the port from settings.')
    await flush()

    expect(prompts).toEqual([
      {
        sessionId: 'techlead-1',
        text: '[Office] Answer from Solution Architect (task t1): Use the port from settings.'
      }
    ])
    expect(tasks[0].consulted).toEqual(['sa'])
    expect(tasks[0].notes).toEqual(['Consulted Solution Architect: Which shape?'])
  })

  it('D120: a late failure is typed into the asker its session and marks the task stuck', async () => {
    setAskWaitMs(1)
    const late = deferredAnswer()
    const { run, addTask, tasks, prompts } = setup('techlead', {
      askRoleImpl: async () => late.promise
    })
    addTask({ id: 't1' })

    await run('office_ask', { role: 'sa', question: 'Which shape?', task_id: 't1' })

    late.reject(new Error('the adviser crashed'))
    await flush()

    expect(prompts[0]?.text).toBe(
      '[Office] Solution Architect could not answer: the adviser crashed. Continue without it or ask another role.'
    )
    expect(tasks[0].stuck).toMatchObject({ role: 'sa', count: 1 })
    expect(tasks[0].consulted).toBeUndefined()
  })

  it('blocks broad adviser tours for test-only tasks', async () => {
    const pmTemplate: OfficeRoleTemplate = { ...DEFAULT_OFFICE_TEMPLATES.pm, mayAsk: ['sa', 'techlead'] }
    const { run, addTask } = setup('pm', {
      templateOverrides: { pm: pmTemplate },
      advisorRoles: ['pm', 'sa', 'techlead']
    })
    addTask({ id: 't1', intent: 'test' })

    await expect(run('office_ask', { role: 'sa', question: 'Any architecture input?', task_id: 't1' })).rejects.toThrow(
      'Task t1 is test-only: ask tester or techlead first, and ask sa only for a concrete blocker.'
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

  it('shows the repos of a task that spans several, and nothing for one repo', async () => {
    const { run, addTask } = setup('ba')
    addTask({ id: 't1', repoId: 'repo-a', repoIds: ['repo-a', 'repo-b'] })
    addTask({ id: 't2', repoId: 'repo-a' })

    expect(await run('office_list_tasks')).toBe(
      '- t1: planning, "Build API", repos repo-a, repo-b\n- t2: planning, "Build API"'
    )
  })

  it('shows the Tester verdict and the consulted advisers when they exist', async () => {
    const { run, addTask } = setup('ba')
    addTask({
      id: 't1',
      title: 'Build API',
      status: 'review',
      consulted: ['ba', 'sa'],
      test: { verdict: 'pass', summary: 'All green.', at: 1234 }
    })

    expect(await run('office_list_tasks')).toBe(
      '- t1: review, "Build API", tested pass, consulted: ba, sa'
    )
  })

  it('shows a failed verdict and leaves both parts out when absent', async () => {
    const { run, addTask } = setup('ba')
    addTask({ id: 't1', test: { verdict: 'fail', summary: 'One red.', at: 1234 } })
    addTask({ id: 't2' })

    expect(await run('office_list_tasks')).toBe(
      '- t1: planning, "Build API", tested fail\n- t2: planning, "Build API"'
    )
  })

  it('shows the unfinished dependencies and the plan status', async () => {
    const { run, addTask } = setup('ba')
    addTask({ id: 't0', title: 'Setup', status: 'done' })
    addTask({
      id: 't1',
      title: 'Build API',
      dependsOn: ['t0', 't2'],
      plan: { text: 'The plan.', at: 1, status: 'waiting' }
    })
    addTask({ id: 't2', title: 'Database', status: 'in-progress' })

    expect(await run('office_list_tasks')).toBe(
      '- t0: done, "Setup"\n- t1: planning, "Build API", blocked by t2, plan: waiting\n- t2: in-progress, "Database"'
    )
  })

  it('shows the backlog with its priority and issue, a pause and a stale test', async () => {
    const { run, addTask } = setup('ba')
    addTask({
      id: 't1',
      status: 'backlog',
      priority: 2,
      issue: { number: 42, url: 'https://github.com/acme/app/issues/42' }
    })
    addTask({
      id: 't2',
      status: 'in-progress',
      paused: { reason: 'budget', at: 5 },
      test: { verdict: 'pass', summary: 'All green.', at: 6 },
      testStale: true
    })

    expect(await run('office_list_tasks')).toBe(
      '- t1: backlog, "Build API", priority 2, issue #42\n- t2: in-progress, "Build API", paused: budget, tested pass, test stale'
    )
  })
})

describe('office_report', () => {
  it('updates the task note and tells the Tech Lead as a recorded step', async () => {
    const { run, addTask, steps, tasks, logs } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })

    const answer = await run('office_report', { task_id: 't1', status: 'in-progress', message: 'Half done.' })

    expect(answer).toBe('Task t1 is now in-progress; the office was told.')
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

  it('maps blocked to in-progress with a BLOCKED: note, stuck mark, and Question-hub hint', async () => {
    const { run, addTask, steps, tasks } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })

    const answer = await run('office_report', {
      task_id: 't1',
      status: 'blocked',
      message: 'No database access.'
    })

    expect(tasks[0].status).toBe('in-progress')
    expect(tasks[0].notes).toEqual(['BLOCKED: No database access.'])
    expect(tasks[0].stuck).toMatchObject({
      role: 'techlead',
      message: 'No database access.',
      count: 1
    })
    expect(steps[0].text).toContain('reported on t1: blocked - No database access.')
    expect(answer).toContain('office_ask')
    expect(answer).toContain('office_raise_question')
  })

  it('marks tester-owned blocked reports as stuck on tester and hints ask-first then raise', async () => {
    const { run, addTask, tasks } = setup('tester')
    addTask({
      id: 't1',
      status: 'in-progress',
      ownerRole: 'tester',
      testerSession: 'tester-1',
      intent: 'test'
    })

    const answer = await run('office_report', {
      task_id: 't1',
      status: 'blocked',
      message: 'Nothing to test on V2 staging.'
    })

    expect(tasks[0].status).toBe('in-progress')
    expect(tasks[0].stuck).toMatchObject({ role: 'tester', count: 1 })
    expect(answer).toContain('office_ask')
    expect(answer).toContain('Never ask the real person in your session')
  })

  it('D117: ticket-named Tester can office_report after rebound from an older session', async () => {
    const { run, addTask, tasks } = setup('tester', {
      sessionId: '8f057d50',
      sessionName: 'Tester · SHGHL-4231'
    })
    addTask({
      id: '88e081fb',
      status: 'in-progress',
      ownerRole: 'tester',
      intent: 'test',
      ticketId: 'SHGHL-4231',
      testerSession: '906abecb'
    })

    const answer = await run('office_report', {
      task_id: '88e081fb',
      status: 'in-progress',
      message: 'PASS evidence ready.'
    })

    expect(tasks[0].testerSession).toBe('8f057d50')
    expect(answer).toContain('88e081fb')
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

  it('records a report on a budget-paused task and tells the developer to stop', async () => {
    const { run, addTask, tasks, steps, logs } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1', paused: { reason: 'budget', at: 5 } })

    const answer = await run('office_report', { task_id: 't1', status: 'review', message: 'Stopped at the endpoint.' })

    expect(answer).toBe(
      'Task t1 is now review; the office was told. The task is paused: the budget was reached; stop and wait.'
    )
    expect(tasks[0].status).toBe('review')
    expect(tasks[0].notes).toEqual(['Stopped at the endpoint.'])
    expect(steps).toHaveLength(1)
    expect(logs.map((entry) => entry.tool)).toEqual(['office_report'])
  })

  it('says nothing about a pause that is not the budget', async () => {
    const { run, addTask } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1', paused: { reason: 'quota', at: 5 } })

    expect(await run('office_report', { task_id: 't1', status: 'review', message: 'Cut off.' })).toBe(
      'Task t1 is now review; the office was told.'
    )
  })

  it('D119: an adviser done records the deliverable and hands the task back to the PM in planning', async () => {
    const { run, addTask, tasks, steps, logs } = setup('ba')
    addTask({ id: 't1', status: 'in-progress', ownerRole: 'ba' })

    const answer = await run('office_report', {
      task_id: 't1',
      status: 'done',
      message: 'Requirements are ready'
    })

    expect(answer).toBe('Task t1 is back with the PM in planning; the PM was told.')
    expect(tasks[0].status).toBe('planning')
    expect(tasks[0].ownerRole).toBe('pm')
    expect(tasks[0].stuck).toBeUndefined()
    expect(tasks[0].notes).toEqual(['Requirements are ready'])
    expect(steps).toEqual([
      {
        taskId: 't1',
        sessionId: 'pm-session',
        label: 'Business Analyst finished t1',
        text: '[Office] Business Analyst finished its part of task t1: Requirements are ready. Decide the next owner with office_handoff, or close it.'
      }
    ])
    expect(logs.map((entry) => entry.tool)).toEqual(['office_report'])
  })

  it('D119: an adviser blocked marks the task stuck and tells the PM', async () => {
    const { run, addTask, tasks, steps } = setup('sa')
    addTask({ id: 't1', status: 'in-progress', ownerRole: 'sa' })

    const answer = await run('office_report', {
      task_id: 't1',
      status: 'blocked',
      message: 'The schema owner is unknown.'
    })

    expect(answer).toBe('Task t1 is now in-progress and marked stuck; the PM was told.')
    expect(tasks[0].status).toBe('in-progress')
    expect(tasks[0].ownerRole).toBe('sa')
    expect(tasks[0].notes).toEqual(['BLOCKED: The schema owner is unknown.'])
    expect(tasks[0].stuck).toMatchObject({ role: 'sa', message: 'The schema owner is unknown.', count: 1 })
    expect(steps[0]).toMatchObject({ sessionId: 'pm-session', label: 'Solution Architect is blocked on t1' })
    expect(steps[0].text).toContain('[Office] Solution Architect is blocked on task t1: The schema owner is unknown.')
  })

  it('D119: a custom adviser can hand its task back too', async () => {
    const po: OfficeRoleTemplate = {
      ...DEFAULT_OFFICE_TEMPLATES.ba,
      role: 'custom-po',
      title: 'Product Owner',
      hubFolder: 'po'
    }
    const { run, addTask, tasks } = setup('custom-po', { templateOverrides: { 'custom-po': po } })
    addTask({ id: 't1', status: 'in-progress', ownerRole: 'custom-po' })

    await run('office_report', { task_id: 't1', status: 'done', message: 'Scope agreed' })

    expect(tasks[0]).toMatchObject({ status: 'planning', ownerRole: 'pm' })
  })

  it('D119: refuses an adviser report when another role owns the task', async () => {
    const { run, addTask, tasks, steps } = setup('ba')
    addTask({ id: 't1', status: 'in-progress', ownerRole: 'sa' })

    await expect(
      run('office_report', { task_id: 't1', status: 'done', message: 'Mine now.' })
    ).rejects.toThrow('Task t1 is not assigned to you (session ba-1).')
    expect(tasks[0].status).toBe('in-progress')
    expect(tasks[0].notes).toEqual([])
    expect(steps).toEqual([])
  })

  it('D119: refuses an adviser report while the task waits for the real person', async () => {
    const { run, deps, addTask, tasks } = setup('ba')
    addTask({ id: 't1', status: 'in-progress', ownerRole: 'ba' })
    await deps.questions.raise({ task: 't1', askedBy: 'techlead', text: 'Which port?' })

    await expect(
      run('office_report', { task_id: 't1', status: 'done', message: 'Ready.' })
    ).rejects.toThrow('Task t1 is on hold until the real person answers')
    expect(tasks[0].ownerRole).toBe('ba')
  })

  it('D120: refuses a report from an older dispatch', async () => {
    const { run, addTask, tasks } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1', attempt: 3 })

    await expect(
      run('office_report', { task_id: 't1', status: 'in-progress', message: 'Old work.', attempt: 2 })
    ).rejects.toThrow(
      'This report is for attempt 2, but task t1 is on attempt 3: a newer assignment replaced yours. Stop and wait.'
    )
    expect(tasks[0].status).toBe('assigned')
    expect(tasks[0].notes).toEqual([])

    await run('office_report', { task_id: 't1', status: 'in-progress', message: 'Current work.', attempt: 3 })
    expect(tasks[0].notes).toEqual(['Current work.'])
  })

  it('D120: a handled developer-done flow skips the Tech Lead step and returns its text', async () => {
    const events: OfficeFlowEvent[] = []
    const { run, addTask, steps, tasks } = setup('developer', {
      flowEvent: async (event) => {
        events.push(event)
        return { handled: true, text: 'The app sent it to the Tester.' }
      }
    })
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })

    const answer = await run('office_report', { task_id: 't1', status: 'done', message: 'Implemented and tested.' })

    expect(events).toEqual([
      { kind: 'developer-done', taskId: 't1', by: 'dev-1', message: 'Implemented and tested.' }
    ])
    expect(steps).toEqual([])
    expect(answer).toBe('Task t1 is now review. The app sent it to the Tester.')
    expect(tasks[0].status).toBe('review')
  })

  it('D120: an unhandled or absent developer-done flow still tells the Tech Lead', async () => {
    const unhandled = setup('developer', {
      flowEvent: async () => ({ handled: false, text: 'Not mine.' })
    })
    unhandled.addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })
    await unhandled.run('office_report', { task_id: 't1', status: 'done', message: 'Implemented.' })
    expect(unhandled.steps).toHaveLength(1)
    expect(unhandled.steps[0]?.label).toBe('dev-1 reported done')

    // No flow dep at all keeps the old behaviour of the version before D120.
    const absent = setup('developer')
    absent.addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })
    await absent.run('office_report', { task_id: 't1', status: 'done', message: 'Implemented.' })
    expect(absent.steps).toHaveLength(1)
    expect(absent.steps[0]?.text).toBe('[Office] dev-1 reported on t1: done - Implemented.')
  })
})

describe('office_get_task', () => {
  it('D119: returns the task in full for any role, with the last 10 notes', async () => {
    const { run, addTask, tasks } = setup('developer', {
      repos: [{ id: 'repo-a', name: 'Repo A', path: 'C:\\a' }]
    })
    addTask({
      id: 't1',
      title: 'Build API',
      description: 'Add /health.\nThen its tests.',
      status: 'in-progress',
      intent: 'test',
      ticketId: 'SHGHL-1',
      testRef: 'release/1.2',
      repoIds: ['repo-a', 'repo-b'],
      ownerRole: 'tester',
      parentId: 'p1',
      notes: Array.from({ length: 12 }, (_, index) => `note ${String(index + 1)}`),
      test: { verdict: 'pass', summary: 'All green.', at: 1 },
      plan: { text: 'The plan.', at: 1, status: 'approved' },
      report: { summary: 'QA PASS', at: 1, read: false }
    })

    const answer = await run('office_get_task', { task_id: 't1' })

    expect(answer).toContain('Task t1: Build API')
    expect(answer).toContain('Status: in-progress')
    expect(answer).toContain('Intent: test')
    expect(answer).toContain('Ticket: SHGHL-1')
    expect(answer).toContain('Test ref: release/1.2')
    expect(answer).toContain('Repos: Repo A, repo-b')
    expect(answer).toContain('Owner: tester')
    expect(answer).toContain('Parent: p1')
    expect(answer).toContain('Add /health.\nThen its tests.')
    expect(answer).toContain('Last notes (10 of 12):')
    expect(answer).not.toContain('note 2\n')
    expect(answer).toContain('- note 3')
    expect(answer).toContain('- note 12')
    expect(answer).toContain('Test: pass — All green.')
    expect(answer).toContain('Plan: approved')
    expect(answer).toContain('Report: QA PASS')
    // Read-only: reading must not add a note of its own.
    expect(tasks[0].notes).toHaveLength(12)
  })

  it('D120: shows the acceptance criteria, their results, the review and the PR', async () => {
    const { run, addTask } = setup('developer')
    addTask({
      id: 't1',
      acceptance: ['Answers 200', 'Logs the request'],
      test: {
        verdict: 'pass',
        summary: 'Both held.',
        at: 3,
        criteria: [
          { index: 0, pass: true, note: '200 seen.' },
          { index: 1, pass: false, note: 'No log yet.' }
        ],
        commands: [{ command: 'npm test', exitCode: 0 }]
      },
      review: { verdict: 'approve', summary: 'Small diff.', at: 4, by: 'sa' },
      pr: {
        url: 'https://github.com/acme/repo/pull/7',
        number: 7,
        state: 'open',
        checks: 'fail',
        failing: ['lint', 'build'],
        checkedAt: 5
      }
    })

    const answer = await run('office_get_task', { task_id: 't1' })

    expect(answer).toContain('Acceptance:\n- 1. Answers 200\n- 2. Logs the request')
    expect(answer).toContain('Criteria results:\n- #0 pass: 200 seen.\n- #1 fail: No log yet.')
    expect(answer).toContain('Review: approve by sa — Small diff.')
    expect(answer).toContain('PR: https://github.com/acme/repo/pull/7, open, checks fail (failing: lint, build)')
  })

  it('D119: says none for the fields a fresh task does not have', async () => {
    const { run, addTask } = setup('sa')
    addTask({ id: 't1' })

    const answer = await run('office_get_task', { task_id: 't1' })

    expect(answer).toContain('Intent: none')
    expect(answer).toContain('Ticket: none')
    expect(answer).toContain('Test ref: none')
    expect(answer).toContain('Repos: none')
    expect(answer).toContain('Owner: none')
    expect(answer).toContain('Parent: none')
    expect(answer).toContain('Last notes (0 of 0):\n- none')
    expect(answer).toContain('Test: none')
    expect(answer).toContain('Plan: none')
    expect(answer).toContain('Report: none')
  })

  it('D121: shows the flow route and the step in progress', async () => {
    const { run, addTask } = setup('developer')
    addTask({ id: 't1', flowRouteId: 'feature', flowStep: 2 })
    addTask({ id: 't2' })

    const answer = await run('office_get_task', { task_id: 't1' })

    expect(answer).toContain('Flow: feature step 3')
    expect(await run('office_get_task', { task_id: 't2' })).not.toContain('Flow:')
  })

  it('D119: rejects an unknown task', async () => {
    const { run } = setup('tester')
    await expect(run('office_get_task', { task_id: 't9' })).rejects.toThrow('No task with id t9.')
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
    // D105: the developer knows a pause means stop, not spend more.
    expect(steps[0].text).toContain('If the office pauses this task (budget, usage limit or an app restart), stop and wait for the person.')
    expect(logs.map((entry) => entry.tool)).toEqual(['office_assign'])
  })

  it('D120: bumps the dispatch attempt and the brief names it', async () => {
    const { run, addTask, addDeveloper, tasks, steps } = setup('techlead')
    addTask({ id: 't1', attempt: 2 })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })

    await run('office_assign', { task_id: 't1', developer: 'Alice' })

    expect(tasks[0].attempt).toBe(3)
    expect(steps[0].text).toContain('(attempt 3)')
    expect(steps[0].text).toContain('pass attempt 3 to office_report')
  })

  it('D120: logs the task id with office_assign and office_report', async () => {
    const assign = setup('techlead')
    assign.addTask({ id: 't1' })
    assign.addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })

    await assign.run('office_assign', { task_id: 't1', developer: 'Alice' })

    expect(assign.logs.find((entry) => entry.tool === 'office_assign')?.taskId).toBe('t1')

    const report = setup('developer')
    report.addTask({ id: 't2', status: 'assigned', developerSession: 'dev-1' })

    await report.run('office_report', { task_id: 't2', status: 'in-progress', message: 'Half done.' })

    expect(report.logs.find((entry) => entry.tool === 'office_report')?.taskId).toBe('t2')
  })

  it('refuses a backlog task and a paused task: the person starts and continues those', async () => {
    const { run, addTask, addDeveloper, tasks, steps } = setup('techlead')
    addTask({ id: 't1', status: 'backlog' })
    addTask({ id: 't2', paused: { reason: 'quota', at: 5 } })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })

    await expect(run('office_assign', { task_id: 't1', developer: 'Alice' })).rejects.toThrow(
      'Task t1 is in the backlog; the person starts it.'
    )
    await expect(run('office_assign', { task_id: 't2', developer: 'Alice' })).rejects.toThrow(
      'Task t2 is paused (quota): the person must press Continue first.'
    )
    expect(tasks[0].status).toBe('backlog')
    expect(tasks[1].status).toBe('planning')
    expect(steps).toEqual([])
  })

  it('refuses a sub-task whose parent is paused', async () => {
    const { run, addTask, addDeveloper, tasks, steps } = setup('techlead')
    addTask({ id: 'p1', origin: 'user', paused: { reason: 'budget', at: 5 } })
    addTask({ id: 't1', parentId: 'p1' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })

    await expect(run('office_assign', { task_id: 't1', developer: 'Alice' })).rejects.toThrow(
      'Task p1 is paused (budget): the person must press Continue first.'
    )
    expect(tasks[1].status).toBe('planning')
    expect(steps).toEqual([])
  })

  it('tells the model in the tool descriptions that the person owns the backlog and a pause', () => {
    const { tools } = setup('techlead')
    const assign = tools.find((tool) => tool.name === 'office_assign')
    const create = tools.find((tool) => tool.name === 'office_create_developer')
    const status = tools.find((tool) => tool.name === 'office_set_task_status')
    expect(assign?.description).toContain('backlog')
    expect(assign?.description).toContain('paused')
    expect(create?.description).toContain('backlog')
    expect(status?.description).toContain('only the person moves a task to the backlog')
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

  it('refuses to assign a task blocked by unfinished dependencies', async () => {
    const { run, addTask, addDeveloper, tasks, steps } = setup('techlead')
    addTask({ id: 't1', dependsOn: ['t0', 't2'] })
    addTask({ id: 't0', status: 'done' })
    addTask({ id: 't2', status: 'review' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })

    await expect(run('office_assign', { task_id: 't1', developer: 'Alice' })).rejects.toThrow(
      'Task t1 is blocked by t2: finish those first.'
    )
    expect(tasks[0].status).toBe('planning')
    expect(steps).toEqual([])
  })

  it('assigns a task whose dependencies are all done', async () => {
    const { run, addTask, addDeveloper, tasks } = setup('techlead')
    addTask({ id: 't1', dependsOn: ['t0'] })
    addTask({ id: 't0', status: 'done' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })

    await run('office_assign', { task_id: 't1', developer: 'Alice' })

    expect(tasks[0].status).toBe('assigned')
  })

  it('refuses to assign while the plan has not been approved, when plan approval is on', async () => {
    const { run, addTask, addDeveloper, tasks, steps } = setup('techlead', { approvePlan: true })
    addTask({ id: 't1' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })

    await expect(run('office_assign', { task_id: 't1', developer: 'Alice' })).rejects.toThrow(
      "Task t1 waits for the person's approval of the plan: send it with office_submit_plan and wait."
    )
    expect(tasks[0].status).toBe('planning')
    expect(steps).toEqual([])
  })

  it('assigns without an approved plan when plan approval is off', async () => {
    const { run, addTask, addDeveloper, tasks } = setup('techlead')
    addTask({ id: 't1' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })

    await run('office_assign', { task_id: 't1', developer: 'Alice' })

    expect(tasks[0].status).toBe('assigned')
  })

  it('refuses a sub-task when neither it nor its parent has an approved plan', async () => {
    const { run, addTask, addDeveloper, tasks } = setup('techlead', { approvePlan: true })
    addTask({ id: 'p1', origin: 'user', plan: { text: 'Parent plan.', at: 1, status: 'waiting' } })
    addTask({ id: 't1', parentId: 'p1' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })

    await expect(run('office_assign', { task_id: 't1', developer: 'Alice' })).rejects.toThrow(
      "Task t1 waits for the person's approval of the plan"
    )
    expect(tasks[1].status).toBe('planning')
  })

  it('assigns a sub-task with no plan of its own once the parent plan is approved', async () => {
    const { run, addTask, addDeveloper, tasks } = setup('techlead', { approvePlan: true })
    addTask({ id: 'p1', origin: 'user', plan: { text: 'Parent plan.', at: 1, status: 'approved' } })
    addTask({ id: 't1', parentId: 'p1' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })

    await run('office_assign', { task_id: 't1', developer: 'Alice' })

    expect(tasks[1].status).toBe('assigned')
  })
})

describe('office_assign_developer', () => {
  it('creates a developer and assigns the task in one call', async () => {
    const { run, addTask, tasks, steps, createdDevelopers, developers, logs } = setup('techlead')
    addTask({ id: 't1', title: 'Build API' })

    const answer = await run('office_assign_developer', {
      task_id: 't1',
      name: 'Bob',
      instructions: 'Use Express.'
    })

    expect(answer).toContain('Developer Bob · t1 created (session dev-1).')
    expect(answer).toContain('Assigned task t1 to Bob · t1.')
    expect(createdDevelopers).toEqual([{ name: 'Bob · t1', taskId: 't1' }])
    expect(developers.map((developer) => developer.name)).toEqual(['Bob · t1'])
    expect(tasks[0].status).toBe('assigned')
    expect(tasks[0].developerSession).toBe('dev-1')
    expect(steps).toHaveLength(1)
    expect(steps[0]).toMatchObject({ taskId: 't1', sessionId: 'dev-1', label: 'Assignment to Bob · t1' })
    expect(steps[0].text).toContain('Use Express.')
    expect(logs.map((entry) => entry.tool)).toEqual(['office_assign_developer', 'office_assign_developer'])
  })

  it('D120: stores acceptance criteria and bumps the attempt', async () => {
    const { run, addTask, tasks, steps } = setup('techlead')
    addTask({ id: 't1' })

    await run('office_assign_developer', {
      task_id: 't1',
      name: 'Bob',
      acceptance: [' Answers 200 ', '', 'Logs the request']
    })

    expect(tasks[0].acceptance).toEqual(['Answers 200', 'Logs the request'])
    expect(tasks[0].attempt).toBe(1)
    expect(steps[0].text).toContain('(attempt 1)')
    expect(steps[0].text).toContain('pass attempt 1 to office_report')
  })

  it('D120: refuses too many or too long acceptance criteria before creating a developer', async () => {
    const { run, addTask, createdDevelopers, tasks } = setup('techlead')
    addTask({ id: 't1' })

    await expect(
      run('office_assign_developer', {
        task_id: 't1',
        name: 'Bob',
        acceptance: Array.from({ length: 21 }, (_, index) => `Criterion ${String(index)}`)
      })
    ).rejects.toThrow('"acceptance" must have at most 20 criteria.')
    await expect(
      run('office_assign_developer', { task_id: 't1', name: 'Bob', acceptance: ['x'.repeat(301)] })
    ).rejects.toThrow('Each acceptance criterion must be at most 300 characters.')
    expect(createdDevelopers).toEqual([])
    expect(tasks[0].status).toBe('planning')
  })

  it('D120: queues the work instead of creating a developer when all slots are busy', async () => {
    const { run, addTask, tasks, steps, createdDevelopers } = setup('techlead', { developerSlotFree: () => false })
    addTask({ id: 't1' })

    const answer = await run('office_assign_developer', { task_id: 't1', name: 'Bob' })

    expect(createdDevelopers).toEqual([])
    expect(steps).toEqual([])
    expect(tasks[0].status).toBe('assigned')
    expect(tasks[0].queuedDeveloper).toMatchObject({ name: 'Bob' })
    expect(tasks[0].notes).toEqual(['Queued: waiting for a free developer slot'])
    expect(answer).toContain('is queued for Bob')
  })

  it('passes repo_id and agent to the developer', async () => {
    const { run, addTask, createdDevelopers } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' }
      ]
    })
    addTask({ id: 't1', repoId: 'repo-b' })

    await run('office_assign_developer', { task_id: 't1', name: 'Bob', repo_id: 'repo-b', agent: 'opencode' })

    expect(createdDevelopers).toEqual([{ name: 'Bob · t1', repoId: 'repo-b', agent: 'opencode', taskId: 't1' }])
  })

  it('rejects an unknown agent before creating anything', async () => {
    const { run, addTask, createdDevelopers, tasks } = setup('techlead')
    addTask({ id: 't1' })

    await expect(
      run('office_assign_developer', { task_id: 't1', name: 'Bob', agent: 'gemini' })
    ).rejects.toThrow('"agent" must be one of claude, opencode, cursor.')
    expect(createdDevelopers).toEqual([])
    expect(tasks[0].status).toBe('planning')
  })

  it('D106: refuses a task across several repos without repo_id, before creating a developer', async () => {
    const { run, addTask, createdDevelopers, tasks } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' }
      ]
    })
    addTask({ id: 't1', repoIds: ['repo-a', 'repo-b'] })

    await expect(run('office_assign_developer', { task_id: 't1', name: 'Bob' })).rejects.toThrow(
      'Task t1 spans several repositories (repo-a, repo-b): pass repo_id to say which one this developer works in.'
    )
    expect(createdDevelopers).toEqual([])
    expect(tasks[0].status).toBe('planning')
  })

  it('runs the office_assign checks before creating a developer', async () => {
    const backlog = setup('techlead')
    backlog.addTask({ id: 't1', status: 'backlog' })
    await expect(backlog.run('office_assign_developer', { task_id: 't1', name: 'Bob' })).rejects.toThrow(
      'Task t1 is in the backlog; the person starts it.'
    )
    expect(backlog.createdDevelopers).toEqual([])

    const paused = setup('techlead')
    paused.addTask({ id: 't2', paused: { reason: 'quota', at: 5 } })
    await expect(paused.run('office_assign_developer', { task_id: 't2', name: 'Bob' })).rejects.toThrow(
      'Task t2 is paused (quota): the person must press Continue first.'
    )
    expect(paused.createdDevelopers).toEqual([])

    const held = setup('techlead')
    held.addTask({ id: 't3' })
    await held.deps.questions.raise({ task: 't3', askedBy: 'techlead', text: 'Which port?' })
    await expect(held.run('office_assign_developer', { task_id: 't3', name: 'Bob' })).rejects.toThrow(
      "Task t3 is pending the real person's answer; resume it with office_resume_task before assigning it."
    )
    expect(held.createdDevelopers).toEqual([])

    const blocked = setup('techlead')
    blocked.addTask({ id: 't4', dependsOn: ['t0'] })
    blocked.addTask({ id: 't0', status: 'in-progress' })
    await expect(blocked.run('office_assign_developer', { task_id: 't4', name: 'Bob' })).rejects.toThrow(
      'Task t4 is blocked by t0: finish those first.'
    )
    expect(blocked.createdDevelopers).toEqual([])

    const plan = setup('techlead', { approvePlan: true })
    plan.addTask({ id: 't5' })
    await expect(plan.run('office_assign_developer', { task_id: 't5', name: 'Bob' })).rejects.toThrow(
      "Task t5 waits for the person's approval of the plan"
    )
    expect(plan.createdDevelopers).toEqual([])
  })

  it('says plainly that the developer was created when only the assignment failed', async () => {
    const { run, addTask, createdDevelopers, developers, tasks } = setup('techlead', { sendStepFails: true })
    addTask({ id: 't1' })

    const answer = await run('office_assign_developer', { task_id: 't1', name: 'Bob' })

    expect(answer).toContain('Developer Bob · t1 (session dev-1) was created')
    expect(answer).toContain('assigning task t1 failed: session is closed')
    expect(answer).toContain('Use office_assign with "Bob · t1" to finish it.')
    expect(createdDevelopers).toHaveLength(1)
    expect(developers.map((developer) => developer.name)).toEqual(['Bob · t1'])
    // The task is assigned in the store, but the developer never got its brief: the Tech Lead must finish it.
    expect(tasks[0].status).toBe('assigned')
  })

  it('is Tech Lead only', async () => {
    const { run, addTask } = setup('ba')
    addTask({ id: 't1' })
    await expect(run('office_assign_developer', { task_id: 't1', name: 'Bob' })).rejects.toThrow(
      'No tool office_assign_developer'
    )
  })
})

describe('office_request_test', () => {
  it('sends the task, folder and latest reports to the Tester and notes the request', async () => {
    const { run, addTask, tasks, steps, logs, testerRequests } = setup('techlead', {
      developerFolders: { 'dev-1': 'C:\\work\\wt-1' }
    })
    addTask({
      id: 't1',
      title: 'Build API',
      description: 'Add /health and its tests.',
      status: 'review',
      developerSession: 'dev-1',
      notes: ['First report.', 'Second report.', 'Third report.', 'Fourth report.']
    })

    const answer = await run('office_request_test', { task_id: 't1', instructions: 'Try a cold database.' })

    expect(answer).toBe('Asked Tester to test task t1; the verdict will arrive with office_test_report.')
    expect(testerRequests()).toBe(1)
    expect(steps).toHaveLength(1)
    expect(steps[0]).toMatchObject({ taskId: 't1', sessionId: 'tester-1', label: 'Test request to Tester' })
    const prompt = steps[0].text
    expect(prompt).toContain('[Office] Test task t1: Build API')
    expect(prompt).toContain('Add /health and its tests.')
    expect(prompt).toContain('Developer folder: C:\\work\\wt-1')
    // Only the last three reports are context; the older one would just be noise.
    expect(prompt).not.toContain('First report.')
    expect(prompt).toContain('- Second report.')
    expect(prompt).toContain('- Fourth report.')
    expect(prompt).toContain('Try a cold database.')
    expect(prompt).toContain('Then call office_test_report with verdict pass or fail')
    expect(prompt).toContain('Do not edit code or commit.')
    expect(tasks[0].notes).toContain('Test requested from the Tester')
    expect(logs.map((entry) => entry.tool)).toEqual(['office_request_test'])
  })

  it('D120: bumps the attempt and asks the Tester to report that attempt', async () => {
    const { run, addTask, tasks, steps } = setup('techlead', { developerFolders: { 'dev-1': 'C:\\work' } })
    addTask({ id: 't1', developerSession: 'dev-1', attempt: 4 })

    await run('office_request_test', { task_id: 't1' })

    expect(tasks[0].attempt).toBe(5)
    expect(steps[0].text).toContain('This is attempt 5')
    expect(steps[0].text).toContain('pass attempt 5 to office_test_report')
  })

  it('leaves the instructions section out when none are given', async () => {
    const { run, addTask, steps } = setup('techlead', { developerFolders: { 'dev-1': 'C:\\work' } })
    addTask({ id: 't1', developerSession: 'dev-1' })

    await run('office_request_test', { task_id: 't1' })

    expect(steps[0].text).not.toContain('Instructions:')
    expect(steps[0].text).toContain('Developer folder: C:\\work')
  })

  it('refuses a task that has no developer work yet', async () => {
    const { run, addTask, steps } = setup('techlead')
    addTask({ id: 't1' })

    await expect(run('office_request_test', { task_id: 't1' })).rejects.toThrow(
      'Task t1 has no developer work to test yet.'
    )
    expect(steps).toEqual([])
  })

  it('refuses while the task or its parent is on hold for the real person', async () => {
    const { run, deps, addTask, steps } = setup('techlead', { developerFolders: { 'dev-1': 'C:\\work' } })
    addTask({ id: 'p1', origin: 'user' })
    addTask({ id: 't1', developerSession: 'dev-1', parentId: 'p1' })
    await deps.questions.raise({ task: 'p1', askedBy: 'techlead', text: 'Which port?' })

    await expect(run('office_request_test', { task_id: 't1' })).rejects.toThrow(
      "Task t1 is pending the real person's answer; resume it with office_resume_task before requesting a test."
    )
    expect(steps).toEqual([])
  })

  it("passes on the reason the Tester cannot be asked", async () => {
    const { run, addTask, steps } = setup('techlead', {
      developerFolders: { 'dev-1': 'C:\\work' },
      testerOff: 'The Tester is switched off in the office workflow.'
    })
    addTask({ id: 't1', developerSession: 'dev-1' })

    await expect(run('office_request_test', { task_id: 't1' })).rejects.toThrow(
      'The Tester is switched off in the office workflow.'
    )
    expect(steps).toEqual([])
  })

  it("refuses when the developer's folder is not known", async () => {
    const { run, addTask, steps } = setup('techlead')
    addTask({ id: 't1', developerSession: 'dev-1' })

    await expect(run('office_request_test', { task_id: 't1' })).rejects.toThrow(
      "The developer's folder is not known."
    )
    expect(steps).toEqual([])
  })
})

describe('office_test_report', () => {
  it('records a passing verdict on the task and tells the Tech Lead', async () => {
    const { run, addTask, tasks, steps, logs } = setup('tester')
    addTask({ id: 't1', status: 'review', developerSession: 'dev-1' })

    const answer = await run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'All green.' })

    expect(answer).toBe('Recorded task t1: PASS. The office was told.')
    expect(tasks[0].test).toEqual({ verdict: 'pass', summary: 'All green.', at: expect.any(Number) })
    expect(tasks[0].notes).toEqual(['Tested by Tester: PASS — All green.'])
    expect(steps).toEqual([
      {
        taskId: 't1',
        sessionId: 'lead-1',
        label: 'Tester verdict',
        text: '[Office] Tester verdict on t1: PASS\nAll green.\nYou may close the task when everything else is done.'
      }
    ])
    expect(logs.map((entry) => entry.tool)).toContain('office_test_report')
    expect(tasks[0].testerSession).toBe('tester-1')
  })

  it('asks the Tech Lead to send the failures back after a failed verdict', async () => {
    const { run, addTask, tasks, steps } = setup('tester')
    addTask({ id: 't1', status: 'review', developerSession: 'dev-1' })

    const answer = await run('office_test_report', { task_id: 't1', verdict: 'fail', summary: 'login.test.ts: expected 200, got 500.' })

    expect(answer).toBe('Recorded task t1: FAIL. The office was told.')
    expect(tasks[0].test).toMatchObject({ verdict: 'fail' })
    expect(tasks[0].notes).toEqual(['Tested by Tester: FAIL — login.test.ts: expected 200, got 500.'])
    expect(steps[0].text).toBe(
      '[Office] Tester verdict on t1: FAIL\nlogin.test.ts: expected 200, got 500.\nSend the failures to the developer and request a new test after the fix.'
    )
  })

  it('keeps the first 2000 characters of the summary and clips the note to 300', async () => {
    const { run, addTask, tasks } = setup('tester')
    addTask({ id: 't1' })
    const summary = 'x'.repeat(2500)

    await run('office_test_report', { task_id: 't1', verdict: 'pass', summary })

    expect(tasks[0].test?.summary).toHaveLength(2000)
    expect(tasks[0].notes[0]).toBe(`Tested by Tester: PASS — ${'x'.repeat(299)}…`)
  })

  it('still records the verdict when there is no Tech Lead session', async () => {
    const { run, addTask, tasks, steps } = setup('tester', { techLeadSession: null })
    addTask({ id: 't1' })

    const answer = await run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'All green.' })

    expect(answer).toBe('Recorded task t1: PASS.')
    expect(tasks[0].test).toMatchObject({ verdict: 'pass' })
    expect(steps).toEqual([])
  })

  it('still records the verdict when the Tech Lead cannot be told', async () => {
    const { run, addTask, tasks, steps } = setup('tester', { sendStepFails: true })
    addTask({ id: 't1' })

    const answer = await run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'All green.' })

    expect(answer).toBe('Recorded task t1: PASS.')
    expect(tasks[0].test).toMatchObject({ verdict: 'pass' })
    expect(steps).toEqual([])
  })

  it('rejects a summary that is empty or over the cap, and an unknown verdict', async () => {
    const { run, addTask, tasks } = setup('tester')
    addTask({ id: 't1' })

    await expect(run('office_test_report', { task_id: 't1', verdict: 'pass', summary: '   ' })).rejects.toThrow(
      '"summary" is required.'
    )
    await expect(
      run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'x'.repeat(8001) })
    ).rejects.toThrow('"summary" must be at most 8000 characters.')
    await expect(run('office_test_report', { task_id: 't1', verdict: 'maybe', summary: 'Why not.' })).rejects.toThrow(
      '"verdict" must be one of pass, fail.'
    )
    expect(tasks[0].test).toBeUndefined()
    expect(tasks[0].notes).toEqual([])
  })

  it('rejects an unknown task', async () => {
    const { run } = setup('tester')
    await expect(run('office_test_report', { task_id: 't9', verdict: 'pass', summary: 'Fine.' })).rejects.toThrow(
      'No task with id t9.'
    )
  })

  it('D114: test-only pass saves the Reports inbox and stays in review without a ticket', async () => {
    const { run, addTask, tasks, reports, questions } = setup('tester')
    addTask({
      id: 't1',
      status: 'in-progress',
      origin: 'user',
      intent: 'test',
      ownerRole: 'tester',
      testerSession: 'tester-1'
    })

    const answer = await run('office_test_report', {
      task_id: 't1',
      verdict: 'pass',
      summary: 'All acceptance criteria held.'
    })

    expect(tasks[0].status).toBe('review')
    expect(tasks[0].report).toMatchObject({ read: false })
    expect(reports).toHaveLength(1)
    expect(reports[0].markdown).toContain('# QA Build API: PASS')
    expect(reports[0].markdown).toContain('All acceptance criteria held.')
    expect(questions).toEqual([])
    expect(answer).toContain('Reports inbox updated')
    expect(answer).toContain('office_raise_question')
  })

  it('D114: test-only pass with ticketId raises a Jira go confirm to the Question hub', async () => {
    const { run, addTask, tasks, reports, questions, steps } = setup('tester')
    addTask({
      id: 't1',
      title: 'QA SHGHL-4559',
      status: 'in-progress',
      origin: 'user',
      intent: 'test',
      ownerRole: 'tester',
      ticketId: 'SHGHL-4559',
      testerSession: 'tester-1'
    })

    const answer = await run('office_test_report', {
      task_id: 't1',
      verdict: 'pass',
      summary: '## SHGHL-4559 QA Report\n\nBoth ACs passed.'
    })

    expect(tasks[0].status).toBe('pending-question')
    expect(reports[0].markdown.startsWith('## SHGHL-4559')).toBe(true)
    expect(questions).toHaveLength(1)
    expect(questions[0]).toMatchObject({
      task: 't1',
      askedBy: 'tester',
      kind: 'confirm',
      recommended: 'yes',
      text: 'Post the QA comment to Jira for SHGHL-4559?'
    })
    expect(answer).toContain('Question hub is waiting for go')
    expect(steps[0].text).toContain('Waiting for you on whether to post the Jira QA comment')
  })

  it('D114: test-only fail saves the report and stays in progress without a Jira ask', async () => {
    const { run, addTask, tasks, reports, questions } = setup('tester')
    addTask({
      id: 't1',
      status: 'in-progress',
      origin: 'user',
      intent: 'test',
      ownerRole: 'tester',
      ticketId: 'SHGHL-4559',
      testerSession: 'tester-1'
    })

    await run('office_test_report', {
      task_id: 't1',
      verdict: 'fail',
      summary: 'AC1 returned 500.'
    })

    expect(tasks[0].status).toBe('in-progress')
    expect(reports).toHaveLength(1)
    expect(questions).toEqual([])
  })

  it('D117: ticket-named Tester rebinds testerSession then files pass', async () => {
    const { run, addTask, tasks, reports, logs } = setup('tester', {
      sessionId: '8f057d50',
      sessionName: 'Tester · SHGHL-4231'
    })
    addTask({
      id: '88e081fb',
      title: 'QA SHGHL-4231',
      status: 'in-progress',
      origin: 'user',
      intent: 'test',
      ownerRole: 'tester',
      ticketId: 'SHGHL-4231',
      testerSession: '906abecb'
    })

    const answer = await run('office_test_report', {
      task_id: '88e081fb',
      verdict: 'pass',
      summary: '# QA SHGHL-4231: PASS\n\n5/5.'
    })

    expect(tasks[0].testerSession).toBe('8f057d50')
    expect(tasks[0].test?.verdict).toBe('pass')
    expect(reports).toHaveLength(1)
    expect(answer).toContain('Reports inbox updated')
    expect(logs.some((entry) => entry.tool === 'office_tester_claim')).toBe(true)
  })

  it('D117: refuses reclaim when the session name does not match the ticket', async () => {
    const { run, addTask, tasks } = setup('tester', {
      sessionId: 'other-tester',
      sessionName: 'Tester'
    })
    addTask({
      id: 't1',
      status: 'in-progress',
      intent: 'test',
      ownerRole: 'tester',
      ticketId: 'SHGHL-4231',
      testerSession: '906abecb'
    })

    await expect(
      run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'ok' })
    ).rejects.toThrow(/bound to another Tester session/)
    expect(tasks[0].testerSession).toBe('906abecb')
    expect(tasks[0].test).toBeUndefined()
  })

  it('D117: reclaim when the bound Tester session is gone', async () => {
    const { run, addTask, tasks } = setup('tester', {
      sessionId: 'live-tester',
      sessionName: 'Tester',
      testerSessionExists: () => false
    })
    addTask({
      id: 't1',
      status: 'in-progress',
      intent: 'test',
      ownerRole: 'tester',
      ticketId: 'SHGHL-4231',
      testerSession: 'dead-tester'
    })

    await run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'ok' })
    expect(tasks[0].testerSession).toBe('live-tester')
    expect(tasks[0].test?.verdict).toBe('pass')
  })

  it('D120: a handled test-verdict flow skips the Tech Lead step', async () => {
    const events: OfficeFlowEvent[] = []
    const { run, addTask, steps } = setup('tester', {
      flowEvent: async (event) => {
        events.push(event)
        return { handled: true, text: 'The app sent the failures to the developer.' }
      }
    })
    // A build task (no intent 'test', no Tester owner) is what the auto flow may route on.
    addTask({ id: 't1', status: 'review', developerSession: 'dev-1' })

    const answer = await run('office_test_report', { task_id: 't1', verdict: 'fail', summary: 'One red.' })

    expect(events).toEqual([{ kind: 'test-verdict', taskId: 't1', verdict: 'fail', summary: 'One red.' }])
    expect(steps).toEqual([])
    expect(answer).toBe('Recorded task t1: FAIL. The app sent the failures to the developer.')
  })

  it('D121: a handled test-only PASS flow skips the Jira go and the close', async () => {
    const events: OfficeFlowEvent[] = []
    const { run, addTask, tasks, questions, steps, reports } = setup('tester', {
      jiraEnabled: () => true,
      flowEvent: async (event) => {
        events.push(event)
        return { handled: true, text: 'The app asked you to approve.' }
      }
    })
    addTask({
      id: 't1',
      status: 'in-progress',
      origin: 'user',
      intent: 'test',
      ownerRole: 'tester',
      ticketId: 'SHGHL-1',
      testerSession: 'tester-1'
    })

    const answer = await run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'All good.' })

    expect(events).toEqual([{ kind: 'test-verdict', taskId: 't1', verdict: 'pass', summary: 'All good.' }])
    expect(questions).toEqual([])
    expect(steps).toEqual([])
    expect(reports).toHaveLength(1)
    expect(tasks[0].status).toBe('review')
    expect(answer).toBe('Recorded task t1: PASS. The app asked you to approve.')
  })

  it('D121: an unhandled test-only PASS flow keeps the Jira go question', async () => {
    const { run, addTask, questions } = setup('tester', {
      jiraEnabled: () => true,
      flowEvent: async () => ({ handled: false, text: 'Not mine.' })
    })
    addTask({
      id: 't1',
      status: 'in-progress',
      origin: 'user',
      intent: 'test',
      ownerRole: 'tester',
      ticketId: 'SHGHL-1',
      testerSession: 'tester-1'
    })

    await run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'All good.' })

    expect(questions).toHaveLength(1)
  })

  it('D120: a ticket PASS with no Jira guide closes the task and asks nobody', async () => {
    const { run, addTask, tasks, questions, steps, reports } = setup('tester', { jiraEnabled: () => false })
    addTask({
      id: 't1',
      status: 'in-progress',
      origin: 'user',
      intent: 'test',
      ownerRole: 'tester',
      ticketId: 'SHGHL-1',
      testerSession: 'tester-1'
    })

    const answer = await run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'All good.' })

    expect(questions).toEqual([])
    expect(reports).toHaveLength(1)
    expect(tasks[0].status).toBe('done')
    expect(tasks[0].notes).toContain('Closed: test-only PASS, report in the Reports inbox')
    expect(steps).toEqual([])
    expect(answer).toContain('Test-only PASS closed the task')
  })

  it('D120: with Jira on a ticket PASS still raises the D114 go confirm', async () => {
    const absent = setup('tester')
    absent.addTask({
      id: 't1',
      status: 'in-progress',
      origin: 'user',
      intent: 'test',
      ownerRole: 'tester',
      ticketId: 'SHGHL-1',
      testerSession: 'tester-1'
    })
    await absent.run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'All good.' })
    expect(absent.questions).toHaveLength(1)
    expect(absent.questions[0]).toMatchObject({ kind: 'confirm', text: 'Post the QA comment to Jira for SHGHL-1?' })
    expect(absent.tasks[0].status).toBe('pending-question')

    const on = setup('tester', { jiraEnabled: () => true })
    on.addTask({
      id: 't1',
      status: 'in-progress',
      origin: 'user',
      intent: 'test',
      ownerRole: 'tester',
      ticketId: 'SHGHL-1',
      testerSession: 'tester-1'
    })
    await on.run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'All good.' })
    expect(on.questions).toHaveLength(1)
    expect(on.tasks[0].status).toBe('pending-question')
  })

  it('D120: a pass must cover every acceptance criterion', async () => {
    const { run, addTask, tasks } = setup('tester')
    addTask({ id: 't1', status: 'review', developerSession: 'dev-1', acceptance: ['Answers 200', 'Logs the request'] })

    await expect(
      run('office_test_report', {
        task_id: 't1',
        verdict: 'pass',
        summary: 'Only the endpoint.',
        criteria: [{ index: 0, pass: true, note: '200 seen.' }]
      })
    ).rejects.toThrow('A pass needs every acceptance criterion passing: missing/failing #1.')
    expect(tasks[0].test).toBeUndefined()

    await run('office_test_report', {
      task_id: 't1',
      verdict: 'pass',
      summary: 'Both held.',
      criteria: [
        { index: 0, pass: true, note: ' 200 seen. ' },
        { index: 1, pass: true, note: 'Request logged.' }
      ],
      commands: [{ command: ' npm test ', exitCode: 0 }]
    })

    expect(tasks[0].test?.criteria).toEqual([
      { index: 0, pass: true, note: '200 seen.' },
      { index: 1, pass: true, note: 'Request logged.' }
    ])
    expect(tasks[0].test?.commands).toEqual([{ command: 'npm test', exitCode: 0 }])
  })

  it('D120: a fail verdict needs no criteria', async () => {
    const { run, addTask, tasks } = setup('tester')
    addTask({ id: 't1', status: 'review', developerSession: 'dev-1', acceptance: ['Answers 200', 'Logs the request'] })

    await run('office_test_report', { task_id: 't1', verdict: 'fail', summary: 'The endpoint returns 500.' })

    expect(tasks[0].test).toMatchObject({ verdict: 'fail' })
    expect(tasks[0].test?.criteria).toBeUndefined()
    expect(tasks[0].test?.commands).toBeUndefined()
  })
})

describe('office_review_report', () => {
  it('D120: refuses a task with no developer, a done task and a task on hold', async () => {
    const { run, deps, addTask, tasks } = setup('sa', { reviewer: 'sa' })
    addTask({ id: 't1' })
    addTask({ id: 't2', status: 'done', developerSession: 'dev-1' })
    addTask({ id: 't3', status: 'review', developerSession: 'dev-1' })

    await expect(
      run('office_review_report', { task_id: 't1', verdict: 'approve', summary: 'Looks fine.' })
    ).rejects.toThrow('Task t1 has no developer work to review yet.')
    await expect(
      run('office_review_report', { task_id: 't2', verdict: 'approve', summary: 'Looks fine.' })
    ).rejects.toThrow('Task t2 is done; there is nothing to review.')

    await deps.questions.raise({ task: 't3', askedBy: 'techlead', text: 'Which port?' })
    await expect(
      run('office_review_report', { task_id: 't3', verdict: 'approve', summary: 'Looks fine.' })
    ).rejects.toThrow('Task t3 is on hold until the real person answers; review it after the answers.')
    expect(tasks.every((task) => task.review === undefined)).toBe(true)
  })

  it('D120: saves the review, its per-file notes and the Reviewed by note', async () => {
    const { run, addTask, tasks } = setup('sa', { reviewer: 'sa' })
    addTask({ id: 't1', status: 'review', developerSession: 'dev-1' })

    const answer = await run('office_review_report', {
      task_id: 't1',
      verdict: 'approve',
      summary: 'Small and correct.',
      files: [{ path: 'src/a.ts', verdict: 'ok', note: 'Clear.' }]
    })

    expect(answer).toBe('Recorded review of task t1: APPROVE. The Tech Lead was told.')
    expect(tasks[0].review).toMatchObject({
      verdict: 'approve',
      summary: 'Small and correct.',
      by: 'sa',
      files: [{ path: 'src/a.ts', verdict: 'ok', note: 'Clear.' }]
    })
    expect(tasks[0].notes).toEqual(['Reviewed by Solution Architect: APPROVE — Small and correct.'])
  })

  it('D121: waits for the adviser the flow expects, not another listed reviewer', async () => {
    const sa = setup('sa', {
      reviewer: 'sa',
      reviewerRoles: ['sa', 'dba'],
      expectedReviewer: () => 'dba'
    })
    sa.addTask({ id: 't1', status: 'review', developerSession: 'dev-1' })

    await expect(
      sa.run('office_review_report', { task_id: 't1', verdict: 'approve', summary: 'Looks fine.' })
    ).rejects.toThrow("Task t1 waits for Database Administrator's review, not yours.")
    expect(sa.tasks[0].review).toBeUndefined()

    const dba = setup('dba', { reviewerRoles: ['sa', 'dba'], expectedReviewer: () => 'dba' })
    dba.addTask({ id: 't1', status: 'review', developerSession: 'dev-1' })
    await dba.run('office_review_report', { task_id: 't1', verdict: 'approve', summary: 'Fine.' })
    expect(dba.tasks[0].review?.by).toBe('dba')
  })

  it('D120: a handled review-verdict flow skips the Tech Lead step', async () => {
    const events: OfficeFlowEvent[] = []
    const { run, addTask, steps } = setup('sa', {
      reviewer: 'sa',
      flowEvent: async (event) => {
        events.push(event)
        return { handled: true, text: 'The app sent the changes back to the developer.' }
      }
    })
    addTask({ id: 't1', status: 'review', developerSession: 'dev-1' })

    const answer = await run('office_review_report', {
      task_id: 't1',
      verdict: 'changes',
      summary: 'Fix the error path.'
    })

    expect(events).toEqual([{ kind: 'review-verdict', taskId: 't1', verdict: 'changes', summary: 'Fix the error path.' }])
    expect(steps).toEqual([])
    expect(answer).toBe('Recorded review of task t1: CHANGES. The app sent the changes back to the developer.')
  })

  it('D120: an unhandled review-verdict flow tells the Tech Lead with "[Office] Review of"', async () => {
    const { run, addTask, steps } = setup('sa', {
      reviewer: 'sa',
      flowEvent: async () => ({ handled: false, text: '' })
    })
    addTask({ id: 't1', status: 'review', developerSession: 'dev-1' })

    await run('office_review_report', { task_id: 't1', verdict: 'approve', summary: 'Looks good.' })

    expect(steps).toEqual([
      {
        taskId: 't1',
        sessionId: 'lead-1',
        label: 'Review verdict',
        text: '[Office] Review of t1: APPROVE — Looks good.'
      }
    ])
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

  it('saves every repo of a task that spans several, with repo_id first and no repeats', async () => {
    const { run, tasks } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' }
      ]
    })

    await run('office_create_task', {
      title: 'Big change',
      description: 'Both sides.',
      repo_id: 'repo-b',
      repo_ids: ['repo-a', 'repo-b', 'repo-b']
    })

    expect(tasks[0]).toMatchObject({ repoId: 'repo-b', repoIds: ['repo-b', 'repo-a'] })
  })

  it('takes the first repo_ids entry as the task repo when none is named', async () => {
    const { run, tasks } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' }
      ]
    })

    await run('office_create_task', { title: 'Big change', description: 'Both sides.', repo_ids: ['repo-b', 'repo-a'] })

    expect(tasks[0]).toMatchObject({ repoId: 'repo-b', repoIds: ['repo-b', 'repo-a'] })
  })

  it('rejects a repo_ids entry that is not an office repo, a bad list and a repo_id outside it', async () => {
    const { run, tasks } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' },
        { id: 'repo-c', name: 'Repo C', path: 'C:\\c' }
      ]
    })

    await expect(
      run('office_create_task', { title: 'Sub', description: 'Do it.', repo_ids: ['repo-a', 'nope'] })
    ).rejects.toThrow('No repo with id nope; choose one of repo-a, repo-b, repo-c.')
    await expect(run('office_create_task', { title: 'Sub', description: 'Do it.', repo_ids: 'repo-a' })).rejects.toThrow(
      '"repo_ids" must be a list of repo ids.'
    )
    await expect(
      run('office_create_task', { title: 'Sub', description: 'Do it.', repo_id: 'repo-c', repo_ids: ['repo-a', 'repo-b'] })
    ).rejects.toThrow('repo_id repo-c must be one of repo_ids (repo-a, repo-b).')
    expect(tasks).toEqual([])
  })

  it("inherits its parent's several repos for a sub-task", async () => {
    const { run, addTask, tasks } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' }
      ]
    })
    addTask({ id: 'p1', origin: 'user', repoId: 'repo-a', repoIds: ['repo-a', 'repo-b'] })

    await run('office_create_task', { title: 'Sub', description: 'Do it.', parent_id: 'p1' })

    expect(tasks[1]).toMatchObject({ parentId: 'p1', repoId: 'repo-a', repoIds: ['repo-a', 'repo-b'] })
  })

  it("lets explicit repo_ids win over the parent's several repos", async () => {
    const { run, addTask, tasks } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' }
      ]
    })
    addTask({ id: 'p1', origin: 'user', repoId: 'repo-a', repoIds: ['repo-a', 'repo-b'] })

    await run('office_create_task', { title: 'Sub', description: 'Do it.', parent_id: 'p1', repo_ids: ['repo-b'] })

    expect(tasks[1]).toMatchObject({ repoId: 'repo-b', repoIds: ['repo-b'] })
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

  it('records the dependencies and says how many are not done', async () => {
    const { run, addTask, tasks } = setup('techlead')
    addTask({ id: 'd0', status: 'done' })
    addTask({ id: 'd1', status: 'in-progress' })

    const answer = await run('office_create_task', {
      title: 'Sub',
      description: 'Do it.',
      depends_on: ['d0', 'd1', 'd1']
    })

    expect(answer).toBe('Created task t1 (planning); blocked by 1: d1.')
    expect(tasks[2].dependsOn).toEqual(['d0', 'd1'])
  })

  it('rejects a depends_on id that names no task', async () => {
    const { run, tasks } = setup('techlead')

    await expect(
      run('office_create_task', { title: 'Sub', description: 'Do it.', depends_on: ['t9'] })
    ).rejects.toThrow('Unknown task id t9 in depends_on.')
    expect(tasks).toEqual([])
  })

  it('D120: validates acceptance criteria and trims them', async () => {
    const { run, tasks } = setup('techlead')

    await expect(
      run('office_create_task', {
        title: 'Sub',
        description: 'Do it.',
        acceptance: Array.from({ length: 21 }, (_, index) => `Criterion ${String(index)}`)
      })
    ).rejects.toThrow('"acceptance" must have at most 20 criteria.')
    await expect(
      run('office_create_task', { title: 'Sub', description: 'Do it.', acceptance: ['x'.repeat(301)] })
    ).rejects.toThrow('Each acceptance criterion must be at most 300 characters.')
    expect(tasks).toEqual([])

    await run('office_create_task', {
      title: 'Sub',
      description: 'Do it.',
      acceptance: [' Answers 200 ', '', '   ', 'Logs the request']
    })
    expect(tasks[0].acceptance).toEqual(['Answers 200', 'Logs the request'])
  })

  it('D120: refuses a new developer when all developer slots are busy', async () => {
    const { run, createdDevelopers } = setup('techlead', { developerSlotFree: () => false })

    await expect(run('office_create_developer', { name: 'Bob' })).rejects.toThrow('All developer slots are busy')
    expect(createdDevelopers).toEqual([])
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

    expect(createdDevelopers[0]).toEqual({ name: 'Bob · t1', repoId: 'repo-b', taskId: 't1' })
  })

  it('uses the only repo of a task saved with repoIds', async () => {
    const { run, addTask, createdDevelopers } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' }
      ]
    })
    addTask({ id: 't1', repoIds: ['repo-b'] })

    await run('office_create_developer', { name: 'Bob', task_id: 't1' })

    expect(createdDevelopers[0]).toEqual({ name: 'Bob · t1', repoId: 'repo-b', taskId: 't1' })
  })

  it('refuses a developer for a task across several repos until repo_id says which one', async () => {
    const { run, addTask, createdDevelopers } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' }
      ]
    })
    addTask({ id: 't1', repoIds: ['repo-a', 'repo-b'] })

    await expect(run('office_create_developer', { name: 'Bob', task_id: 't1' })).rejects.toThrow(
      'Task t1 spans several repositories (repo-a, repo-b): pass repo_id to say which one this developer works in.'
    )
    expect(createdDevelopers).toEqual([])

    await run('office_create_developer', { name: 'Bob', task_id: 't1', repo_id: 'repo-b' })

    expect(createdDevelopers[0]).toEqual({ name: 'Bob · t1', repoId: 'repo-b', taskId: 't1' })
  })

  it("refuses a repo_id that is not one of the task's repositories", async () => {
    const { run, addTask, createdDevelopers } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' },
        { id: 'repo-c', name: 'Repo C', path: 'C:\\c' }
      ]
    })
    addTask({ id: 't1', repoIds: ['repo-a', 'repo-b'] })

    await expect(
      run('office_create_developer', { name: 'Bob', task_id: 't1', repo_id: 'repo-c' })
    ).rejects.toThrow("Repo repo-c is not one of task t1's repositories (repo-a, repo-b).")
    expect(createdDevelopers).toEqual([])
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

  it('refuses to create a developer for a backlog or paused task, or a sub-task of a paused one', async () => {
    const { run, addTask, createdDevelopers } = setup('techlead')
    addTask({ id: 't1', status: 'backlog' })
    addTask({ id: 't2', paused: { reason: 'restart', at: 5 } })
    addTask({ id: 'p1', origin: 'user', paused: { reason: 'quota', at: 5 } })
    addTask({ id: 't3', parentId: 'p1' })

    await expect(run('office_create_developer', { name: 'Bob', task_id: 't1' })).rejects.toThrow(
      'Task t1 is in the backlog; the person starts it.'
    )
    await expect(run('office_create_developer', { name: 'Bob', task_id: 't2' })).rejects.toThrow(
      'Task t2 is paused (restart): the person must press Continue first.'
    )
    await expect(run('office_create_developer', { name: 'Bob', task_id: 't3' })).rejects.toThrow(
      'Task p1 is paused (quota): the person must press Continue first.'
    )
    expect(createdDevelopers).toEqual([])
  })

  it('requires task_id and an approved plan while plan approval is on', async () => {
    const { run, addTask, createdDevelopers } = setup('techlead', { approvePlan: true })
    addTask({ id: 't1' })

    await expect(run('office_create_developer', { name: 'Bob' })).rejects.toThrow(
      '"task_id" is required while the person approves plans'
    )
    await expect(run('office_create_developer', { name: 'Bob', task_id: 't1' })).rejects.toThrow(
      "Task t1 waits for the person's approval of the plan"
    )
    expect(createdDevelopers).toEqual([])

    addTask({ id: 't2', plan: { text: 'Plan.', at: 1, status: 'approved' } })
    await run('office_create_developer', { name: 'Bob', task_id: 't2' })
    expect(createdDevelopers).toHaveLength(1)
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

  it('never sets the backlog, and a backlog task can only be cancelled', async () => {
    const { run, addTask, tasks } = setup('techlead')
    addTask({ id: 't1' })
    addTask({ id: 't2', status: 'backlog' })

    await expect(run('office_set_task_status', { task_id: 't1', status: 'backlog' })).rejects.toThrow(
      'Only the person moves a task to the backlog.'
    )
    await expect(run('office_set_task_status', { task_id: 't2', status: 'in-progress' })).rejects.toThrow(
      'Task t2 is in the backlog; only "cancelled" can be set until the person starts it.'
    )
    expect(tasks[0].status).toBe('planning')
    expect(tasks[1].status).toBe('backlog')

    expect(await run('office_set_task_status', { task_id: 't2', status: 'cancelled' })).toBe('Task t2 is now cancelled.')
    expect(tasks[1].status).toBe('cancelled')
  })

  it('D119: cancelling goes through deps.cancelTask for the Tech Lead and the PM', async () => {
    const lead = setup('techlead')
    lead.addTask({ id: 't1', status: 'in-progress' })

    expect(await lead.run('office_set_task_status', { task_id: 't1', status: 'cancelled' })).toBe(
      'Task t1 is now cancelled.'
    )
    expect(lead.cancelled).toEqual([{ taskId: 't1', byRole: 'techlead' }])
    expect(lead.tasks[0].status).toBe('cancelled')

    const pm = setup('pm')
    pm.addTask({ id: 't2', status: 'review' })

    expect(await pm.run('office_set_task_status', { task_id: 't2', status: 'cancelled' })).toBe(
      'Task t2 is now cancelled.'
    )
    expect(pm.cancelled).toEqual([{ taskId: 't2', byRole: 'pm' }])
    expect(pm.tasks[0].status).toBe('cancelled')
  })
})

describe('office_submit_plan', () => {
  it('records the plan, notes it and tells the person while it waits', async () => {
    const { run, addTask, tasks, planNotices, logs } = setup('techlead', { approvePlan: true })
    addTask({ id: 't1' })

    const answer = await run('office_submit_plan', { task_id: 't1', plan: '# Plan\n\nDo it.' })

    expect(answer).toContain('Stop here and wait')
    expect(tasks[0].plan).toMatchObject({ text: '# Plan\n\nDo it.', status: 'waiting', at: expect.any(Number) })
    expect(tasks[0].notes).toEqual(['Plan sent for approval'])
    expect(planNotices).toEqual(['t1'])
    expect(logs.map((entry) => entry.tool)).toEqual(['office_submit_plan'])
  })

  it('records the plan but says no approval is needed when the switch is off', async () => {
    const { run, addTask, tasks, planNotices } = setup('techlead')
    addTask({ id: 't1' })

    const answer = await run('office_submit_plan', { task_id: 't1', plan: 'The plan.' })

    expect(answer).toBe('Plan recorded for task t1. No approval is needed in this workflow; you may continue.')
    expect(tasks[0].plan).toMatchObject({ text: 'The plan.', status: 'approved' })
    expect(tasks[0].notes).toEqual(['Plan recorded'])
    expect(planNotices).toEqual([])
  })

  it('refuses a finished task and an oversized plan', async () => {
    const { run, addTask, tasks, planNotices } = setup('techlead', { approvePlan: true })
    addTask({ id: 't1', status: 'done' })
    addTask({ id: 't2' })

    await expect(run('office_submit_plan', { task_id: 't1', plan: 'Late.' })).rejects.toThrow(
      'Task t1 is done and cannot take a plan.'
    )
    await expect(run('office_submit_plan', { task_id: 't2', plan: 'x'.repeat(20001) })).rejects.toThrow(
      '"plan" must be at most 20000 characters.'
    )
    expect(tasks[0].plan).toBeUndefined()
    expect(tasks[1].plan).toBeUndefined()
    expect(planNotices).toEqual([])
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

  it('D114: closes a user task without a new report when the Reports inbox already has one', async () => {
    const { run, addTask, tasks, reports } = setup('techlead')
    addTask({
      id: 't1',
      origin: 'user',
      status: 'review',
      report: { summary: 'QA PASS', at: 1, read: false }
    })

    expect(await run('office_set_task_status', { task_id: 't1', status: 'done' })).toBe('Task t1 is now done.')
    expect(tasks[0].status).toBe('done')
    expect(reports).toEqual([])
  })

  it('D114: PM may close or cancel, and refuses other statuses', async () => {
    const { run, addTask, tasks } = setup('pm')
    addTask({
      id: 't1',
      origin: 'user',
      status: 'review',
      report: { summary: 'QA PASS', at: 1, read: false }
    })
    addTask({ id: 't2', origin: 'user', status: 'review' })

    expect(await run('office_set_task_status', { task_id: 't1', status: 'done' })).toBe('Task t1 is now done.')
    expect(tasks[0].status).toBe('done')
    expect(await run('office_set_task_status', { task_id: 't2', status: 'cancelled' })).toBe(
      'Task t2 is now cancelled.'
    )
    await expect(run('office_set_task_status', { task_id: 't2', status: 'in-progress' })).rejects.toThrow(
      'PM may only set status to done or cancelled.'
    )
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

  it('D120: a saved approve review satisfies the reviewer gate without a Reviewed by note', async () => {
    const { run, addTask, tasks } = setup('techlead', { reviewer: 'sa' })
    addTask({
      id: 't1',
      origin: 'user',
      status: 'review',
      report: { summary: 'QA PASS', at: 1, read: false },
      review: { verdict: 'approve', summary: 'Fine.', at: 2, by: 'sa' }
    })

    expect(await run('office_set_task_status', { task_id: 't1', status: 'done' })).toBe('Task t1 is now done.')
    expect(tasks[0].status).toBe('done')
  })

  it('does not need a reviewer note when the workflow names no reviewer', async () => {
    const { run, addTask, tasks } = setup('techlead')
    addTask({ id: 't1' })

    await run('office_set_task_status', { task_id: 't1', status: 'done' })
    expect(tasks[0].status).toBe('done')
  })

  it('refuses done without a passing Tester verdict when the workflow requires a test', async () => {
    const { run, addTask, tasks } = setup('techlead', { testBeforeDone: true })
    addTask({ id: 't1', developerSession: 'dev-1' })
    addTask({
      id: 't2',
      developerSession: 'dev-2',
      test: { verdict: 'fail', summary: 'One red.', at: 1234 }
    })

    await expect(run('office_set_task_status', { task_id: 't1', status: 'done' })).rejects.toThrow(
      'Task t1 needs a passing test from the Tester first: use office_request_test.'
    )
    await expect(run('office_set_task_status', { task_id: 't2', status: 'done' })).rejects.toThrow(
      'Task t2 needs a passing test from the Tester first: use office_request_test.'
    )
    expect(tasks[0].status).toBe('planning')
    expect(tasks[1].status).toBe('planning')
  })

  it('closes a developer task with a passing Tester verdict', async () => {
    const { run, addTask, tasks } = setup('techlead', { testBeforeDone: true })
    addTask({ id: 't1', developerSession: 'dev-1', test: { verdict: 'pass', summary: 'All green.', at: 1234 } })

    expect(await run('office_set_task_status', { task_id: 't1', status: 'done' })).toBe('Task t1 is now done.')
    expect(tasks[0].status).toBe('done')
  })

  it('does not gate a task no developer worked on, or a workflow without the test rule', async () => {
    const gated = setup('techlead', { testBeforeDone: true })
    gated.addTask({ id: 't1' })
    await gated.run('office_set_task_status', { task_id: 't1', status: 'done' })
    expect(gated.tasks[0].status).toBe('done')

    const open = setup('techlead')
    open.addTask({ id: 't1', developerSession: 'dev-1' })
    await open.run('office_set_task_status', { task_id: 't1', status: 'done' })
    expect(open.tasks[0].status).toBe('done')
  })

  it('checks the test gate before the reviewer and the report', async () => {
    const { run, addTask, tasks, reports } = setup('techlead', { testBeforeDone: true, reviewer: 'sa' })
    addTask({ id: 't1', origin: 'user', developerSession: 'dev-1' })

    await expect(run('office_set_task_status', { task_id: 't1', status: 'done' })).rejects.toThrow(
      'needs a passing test from the Tester first'
    )
    expect(tasks[0].status).toBe('planning')
    expect(reports).toEqual([])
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

  it('saves the lessons of a finished task and drops the blank ones', async () => {
    const { run, addTask, tasks, savedLessons } = setup('techlead')
    addTask({ id: 't1' })

    const answer = await run('office_set_task_status', {
      task_id: 't1',
      status: 'done',
      lessons: [' Use pnpm. ', '', '   ', 'Run the tests in the office folder.']
    })

    expect(answer).toBe('Task t1 is now done.')
    expect(tasks[0].status).toBe('done')
    expect(savedLessons).toEqual([
      { taskId: 't1', lessons: ['Use pnpm.', 'Run the tests in the office folder.'] }
    ])
  })

  it('does not save lessons when the task is not being closed', async () => {
    const { run, addTask, savedLessons } = setup('techlead')
    addTask({ id: 't1' })

    await run('office_set_task_status', { task_id: 't1', status: 'in-progress', lessons: ['A lesson.'] })

    expect(savedLessons).toEqual([])
  })

  it('closes the task even when the lessons cannot be saved', async () => {
    const { run, addTask, tasks, savedLessons } = setup('techlead', { saveLessonsFails: 'disk full' })
    addTask({ id: 't1' })

    const answer = await run('office_set_task_status', { task_id: 't1', status: 'done', lessons: ['A lesson.'] })

    expect(answer).toBe('Task t1 is now done. (lessons not saved: disk full)')
    expect(tasks[0].status).toBe('done')
    expect(savedLessons).toEqual([])
  })

  it('rejects too many lessons or one over the length cap', async () => {
    const { run, addTask, tasks, savedLessons } = setup('techlead')
    addTask({ id: 't1' })

    await expect(
      run('office_set_task_status', {
        task_id: 't1',
        status: 'done',
        lessons: Array.from({ length: 11 }, () => 'A lesson.')
      })
    ).rejects.toThrow('"lessons" must have at most 10 entries.')
    await expect(
      run('office_set_task_status', { task_id: 't1', status: 'done', lessons: ['x'.repeat(301)] })
    ).rejects.toThrow('Each lesson must be at most 300 characters.')
    expect(tasks[0].status).toBe('planning')
    expect(savedLessons).toEqual([])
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
        text: '[Office] Task t1 is on hold until the real person answers. Stop working on it and wait; the office will tell you when to continue.'
      }
    ])
  })

  it('lets a Tester raise a Question hub question for its ticket task', async () => {
    const { run, addTask, questions, tasks } = setup('tester', { sessionId: 'sess-tester' })
    addTask({
      id: 't9',
      status: 'in-progress',
      intent: 'test',
      testerSession: 'sess-tester'
    })

    const raised = await run('office_raise_question', {
      task_id: 't9',
      context: 'Acceptance criteria unclear after asking BA.',
      questions: [{ text: 'Which environments must pass?', kind: 'text' }]
    })

    expect(raised).toContain('raised to the Question hub')
    expect(questions[0]?.askedBy).toBe('tester')
    expect(tasks[0]?.status).toBe('pending-question')
  })

  it('D116: lets BA raise missing requirement decisions to the Question hub', async () => {
    const { run, addTask, questions, tasks } = setup('ba')
    addTask({ id: 't1', origin: 'user', status: 'planning' })

    const raised = await run('office_raise_question', {
      task_id: 't1',
      context: 'Task text does not name the primary user or success metric.',
      questions: [
        { text: 'Who is the primary user?', kind: 'text' },
        { text: 'What counts as done?', kind: 'text' }
      ]
    })

    expect(raised).toContain('raised to the Question hub')
    expect(questions.map((question) => question.askedBy)).toEqual(['ba', 'ba'])
    expect(tasks[0].status).toBe('pending-question')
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

describe('D122: findings, command proof, size, scope and flow approvals', () => {
  it('office_review_report: a blocking finding makes the verdict changes whatever was passed', async () => {
    const events: OfficeFlowEvent[] = []
    const { run, addTask, tasks, steps } = setup('sa', {
      reviewer: 'sa',
      flowEvent: async (event) => {
        events.push(event)
        return { handled: true, text: 'The app sent the changes back.' }
      }
    })
    addTask({ id: 't1', status: 'review', developerSession: 'dev-1' })

    const answer = await run('office_review_report', {
      task_id: 't1',
      verdict: 'approve',
      summary: 'One blocker.',
      findings: [
        { path: 'src/a.ts', severity: 'blocking', note: 'Fix the error path.' },
        { path: 'src/b.ts', severity: 'minor', note: 'Rename this.' }
      ]
    })

    expect(tasks[0].review).toMatchObject({
      verdict: 'changes',
      findings: [
        { path: 'src/a.ts', severity: 'blocking', note: 'Fix the error path.' },
        { path: 'src/b.ts', severity: 'minor', note: 'Rename this.' }
      ]
    })
    expect(events).toEqual([{ kind: 'review-verdict', taskId: 't1', verdict: 'changes', summary: 'One blocker.' }])
    expect(answer).toContain('CHANGES')
    expect(answer).toContain('because a finding is blocking')
    expect(steps).toEqual([])
  })

  it('office_review_report: with findings but none blocking the verdict is approve, and old reviews still work', async () => {
    const { run, addTask, tasks } = setup('sa', { reviewer: 'sa' })
    addTask({ id: 't1', status: 'review', developerSession: 'dev-1' })

    const answer = await run('office_review_report', {
      task_id: 't1',
      verdict: 'changes',
      summary: 'Nits only.',
      findings: [{ path: 'src/a.ts', severity: 'should', note: 'Could be simpler.' }]
    })

    expect(tasks[0].review?.verdict).toBe('approve')
    expect(answer).toContain('APPROVE')
    expect(answer).toContain('because no finding is blocking')

    await run('office_review_report', { task_id: 't1', verdict: 'approve', summary: 'No findings.' })
    expect(tasks[0].review?.verdict).toBe('approve')
    expect(tasks[0].review?.findings).toBeUndefined()
  })

  it('office_test_report: a pass on a task with a repo needs command output as proof', async () => {
    const { run, addTask, tasks } = setup('tester')
    addTask({ id: 't1', status: 'review', developerSession: 'dev-1', repoId: 'repo-a' })

    await expect(
      run('office_test_report', {
        task_id: 't1',
        verdict: 'pass',
        summary: 'All green.',
        commands: [{ command: 'npm test', exitCode: 0 }]
      })
    ).rejects.toThrow('needs the output of at least one command')
    await expect(
      run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'All green.' })
    ).rejects.toThrow('rerun the tests')
    expect(tasks[0].test).toBeUndefined()

    await run('office_test_report', {
      task_id: 't1',
      verdict: 'pass',
      summary: 'All green.',
      commands: [{ command: 'npm test', exitCode: 0, output: `old-${'x'.repeat(2100)}` }]
    })
    expect(tasks[0].test?.commands?.[0]?.output).toHaveLength(2000)
    expect(tasks[0].test?.commands?.[0]?.output?.endsWith('x')).toBe(true)
  })

  it('office_test_report: a task with no repo keeps the old rule', async () => {
    const { run, addTask, tasks } = setup('tester')
    addTask({ id: 't1', status: 'review', developerSession: 'dev-1' })

    await run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'All green.' })
    expect(tasks[0].test).toMatchObject({ verdict: 'pass' })
  })

  it('office_handoff records the PM size and mentions it in the handoff', async () => {
    const { run, addTask, tasks } = setup('pm', { advisorRoles: ['pm', 'techlead'] })
    addTask({ id: 't1' })

    const answer = await run('office_handoff', {
      task_id: 't1',
      role: 'techlead',
      expected: 'Ship it',
      size: 'M'
    })

    expect(tasks[0].size).toBe('M')
    expect(answer).toContain('Size: M')
    await expect(
      run('office_handoff', { task_id: 't1', role: 'techlead', expected: 'Ship it', size: 'XL' })
    ).rejects.toThrow('"size" must be one of S, M, L.')
  })

  it('office_create_task stores the declared scope', async () => {
    const { run, tasks } = setup('techlead')

    await run('office_create_task', {
      title: 'Sub',
      description: 'Do it.',
      scope: [' src/a.ts ', 'src/a.ts', 'src/b.ts']
    })
    expect(tasks[0].scope).toEqual(['src/a.ts', 'src/b.ts'])

    await expect(
      run('office_create_task', {
        title: 'Sub',
        description: 'Do it.',
        scope: Array.from({ length: 21 }, (_, index) => `src/${String(index)}.ts`)
      })
    ).rejects.toThrow('A scope needs 1 to 20 file paths or globs.')
    await expect(
      run('office_create_task', { title: 'Sub', description: 'Do it.', scope: ['x'.repeat(201)] })
    ).rejects.toThrow('Scope item 1 is longer than 200 characters.')
  })

  it('office_raise_question passes a flow approval and its expiry to the hub', async () => {
    const { run, addTask, questions } = setup('techlead')
    addTask({ id: 't1' })

    await run('office_raise_question', {
      task_id: 't1',
      context: 'The flow asks for your OK.',
      questions: [{ text: 'Go on?', kind: 'confirm', recommended: 'yes' }],
      flow: { task_id: 't1', step: 2, attempt: 1 },
      expires_at: 500
    })
    expect(questions[0]).toMatchObject({
      flow: { taskId: 't1', step: 2, attempt: 1 },
      expiresAt: 500
    })
  })
})
