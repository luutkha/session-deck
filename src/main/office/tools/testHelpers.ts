// The fake office the Office tool tests share: a task store, a Question hub and the deps the tools need. One fake,

// so every tool test sees the same office and a refused tool can be read from the notes it left behind.

import { DEFAULT_OFFICE_TEMPLATES } from '../../../shared/officeTemplates'
import type {
  OfficeAdvisorRole,
  OfficeQuestion,
  OfficeQueuedDeveloper,
  OfficeReviewResult,
  OfficeRole,
  OfficeRoleTemplate,
  OfficeTaskIssue,
  OfficeTaskPaused,
  OfficeTaskPlan,
  OfficeTaskPr,
  OfficeTaskPriority,
  OfficeTestResult,
} from '../../../shared/officeTypes'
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
  OfficeToolDeps,
} from '../officeContract'
import { isBuiltinRole } from '../../../shared/officeTypes'
import { createOfficeTools } from '../officeTools'

export function deferredAnswer() {
  let resolve: (value: string) => void = () => undefined
  let reject: (error: unknown) => void = () => undefined
  const promise = new Promise<string>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

export const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20))

export interface SetupOptions {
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

export function setup(role: OfficeRole, options: SetupOptions = {}) {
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

export const names = (role: OfficeRole, options: SetupOptions = {}): string[] =>
  setup(role, options).tools.map((tool) => tool.name).sort()
