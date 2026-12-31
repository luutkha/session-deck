// Office mode (D101): the interfaces the Office pieces share, so they can be built and tested apart. Types only.
// Claude Code first: an Office session is a Claude session launched with the role's system prompt and an MCP config
// that points at ONE shared Office MCP server; the headers of the config say which role and session is calling.
import type {
  OfficeAdvisorRole,
  OfficeConfig,
  OfficeQuestionKind,
  OfficeQuestionOption,
  OfficeRole,
  OfficeRoleTemplate,
  OfficeTaskAction,
  OfficeTaskEvent,
  OfficeTaskIssue,
  OfficeTaskIntent,
  OfficeTaskLanded,
  OfficeTaskPaused,
  OfficeTaskPriority,
  OfficeTaskOrigin,
  OfficeTaskPlan,
  OfficeTaskReport,
  OfficeTaskStuck,
  OfficeTaskStatus,
  OfficeTaskStep,
  OfficeTestResult,
  OfficeReviewResult,
  OfficeTaskPr,
  OfficeQueuedDeveloper,
  OfficeRepoCommands,
  OfficeFlowRoute,
  OfficeTaskSize,
  OfficeTaskRisk
} from '../../shared/officeTypes'
import type { QuestionHub } from './questionHub'

export const OFFICE_ROLE_HEADER = 'x-office-role'
export const OFFICE_SESSION_HEADER = 'x-office-session'

export type { OfficeTaskStatus }

export interface OfficeTask {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly status: OfficeTaskStatus
  /** The developer session working on it (session id), once assigned. */
  readonly developerSession?: string
  /** Ticket-bound Tester session for this task (session id), once created. */
  readonly testerSession?: string
  /** Optional external ticket id (for example SHGHL-1234). */
  readonly ticketId?: string
  /** Optional routing intent for PM/Tech Lead. */
  readonly intent?: OfficeTaskIntent
  /** D119: for a test-only task, the branch, tag or commit to test. */
  readonly testRef?: string
  /** Current adviser owner after PM handoff (absent = still with PM / unowned). */
  readonly ownerRole?: OfficeAdvisorRole
  /** Short log lines (what the Tech Lead or a developer reported), newest last, capped. */
  readonly notes: readonly string[]
  readonly createdAt: number
  readonly updatedAt: number
  /** D102: absent in old files = 'user'. */
  readonly origin: OfficeTaskOrigin
  /** D102: the user task a Tech Lead sub-task belongs to. */
  readonly parentId?: string
  /** D102: the repo the task is about (Code mode repo id). */
  readonly repoId?: string
  /** D102: the status a task had before it was put on hold for questions (restored when they are all answered). */
  readonly heldFrom?: OfficeTaskStatus
  /** D102: the last prompt sent for this task (Retry sends it again). */
  readonly lastStep?: OfficeTaskStep
  /** D102: the completion report (user tasks only). */
  readonly report?: OfficeTaskReport
  /** D103: advisers consulted for this task, in order, no repeats. */
  readonly consulted?: readonly OfficeAdvisorRole[]
  /** D103: the Tester's latest verdict. */
  readonly test?: OfficeTestResult
  /** D104: created, status changes and notes with their time, oldest first, capped (TASK_EVENTS_MAX). */
  readonly events?: readonly OfficeTaskEvent[]
  /** D104: task ids that must be done before this one may be assigned. */
  readonly dependsOn?: readonly string[]
  /** D104: the plan waiting for / given the person's approval. */
  readonly plan?: OfficeTaskPlan
  /** D104: merged into the base branch from the task card. */
  readonly landed?: OfficeTaskLanded
  /** D105 */
  readonly paused?: OfficeTaskPaused
  readonly stuck?: OfficeTaskStuck
  readonly priority?: OfficeTaskPriority
  readonly issue?: OfficeTaskIssue
  readonly reviewed?: { readonly at: number }
  /** D105: this task's own spend cap, USD (raised by Continue after a budget pause). */
  readonly budgetUsd?: number
  readonly testStale?: boolean
  /** D106: every repo of a task that spans several; repoId is always repoIds[0] when both exist. */
  readonly repoIds?: readonly string[]
  /** D120: acceptance criteria (the Tester checks each one). */
  readonly acceptance?: readonly string[]
  /** D120: the reviewer's latest verdict. */
  readonly review?: OfficeReviewResult
  /** D120: the PR opened for it (landMode 'pr'). */
  readonly pr?: OfficeTaskPr
  /** D120: dispatch counter; bumped each time work is sent to a developer or Tester for this task. */
  readonly attempt?: number
  /** D120: a developer waiting for a free slot. */
  readonly queuedDeveloper?: OfficeQueuedDeveloper
  /** D120: the newest long-brief file written for it. */
  readonly briefPath?: string
  /** D120: the 80% budget warning was given (once per task). */
  readonly budgetWarned?: boolean
  /** D121: the route of the person's flow, chosen at submit (absent = the built-in flow). */
  readonly flowRouteId?: string
  /** D121: index into the route's steps of the step in progress. */
  readonly flowStep?: number
  /** D122: the route copied at submit (the engine follows this copy; absent = look flowRouteId up, older tasks). */
  readonly flowRoute?: OfficeFlowRoute
  readonly flowVersion?: number
  /** D122 */
  readonly size?: OfficeTaskSize
  readonly scope?: readonly string[]
  readonly scopeWait?: readonly string[]
  readonly risk?: OfficeTaskRisk
  readonly syncBase?: { readonly at: number; readonly base: string }
  readonly adviserCostUsd?: number
}

export interface OfficeTaskCreateInput {
  readonly title: string
  readonly description: string
  /** Default 'techlead' (the tool path); the person's submit passes 'user'. */
  readonly origin?: OfficeTaskOrigin
  readonly parentId?: string
  readonly repoId?: string
  /** D104: ids of existing tasks that must be done first (unknown ids are refused by the tool, not the store). */
  readonly dependsOn?: readonly string[]
  /** D106: several repos; repoId (when given) must be the first. */
  readonly repoIds?: readonly string[]
  /** D105: start in 'backlog' instead of 'planning'. */
  readonly backlog?: boolean
  readonly priority?: OfficeTaskPriority
  readonly issue?: OfficeTaskIssue
  /** Optional external ticket id (for example SHGHL-1234). */
  readonly ticketId?: string
  /** Optional routing intent for PM/Tech Lead. */
  readonly intent?: OfficeTaskIntent
  /** D119 */
  readonly testRef?: string
  /** D120 */
  readonly acceptance?: readonly string[]
  /** D121 */
  readonly flowRouteId?: string
  /** D122 */
  readonly flowRoute?: OfficeFlowRoute
  readonly flowVersion?: number
  readonly scope?: readonly string[]
}

export interface OfficeTaskPatch {
  readonly status?: OfficeTaskStatus
  readonly developerSession?: string
  readonly testerSession?: string
  readonly note?: string
  /** null clears it. */
  readonly heldFrom?: OfficeTaskStatus | null
  readonly lastStep?: OfficeTaskStep
  readonly report?: OfficeTaskReport
  readonly repoId?: string
  /** D103: appended to `consulted` when not already in it. */
  readonly consulted?: OfficeAdvisorRole
  /** Current adviser owner; null clears it. */
  readonly ownerRole?: OfficeAdvisorRole | null
  /** Routing intent (PM handoff may promote a task to test). */
  readonly intent?: OfficeTaskIntent
  readonly test?: OfficeTestResult
  /** D104 */
  readonly plan?: OfficeTaskPlan
  /** D104 */
  readonly landed?: OfficeTaskLanded
  /**
   * D104: the only way a finished task changes status again: a 'cancelled' task goes back to `status` (which must be
   * given and active). A 'done' task is never reopened.
   */
  readonly reopen?: true
  /** D105: backlog tasks only (a GitHub issue re-import). */
  readonly title?: string
  readonly description?: string
  /** D105: null clears it. */
  readonly paused?: OfficeTaskPaused | null
  readonly stuck?: OfficeTaskStuck | null
  readonly priority?: OfficeTaskPriority
  readonly reviewed?: { readonly at: number }
  readonly budgetUsd?: number
  readonly testStale?: boolean
  /** D120 */
  readonly acceptance?: readonly string[]
  readonly review?: OfficeReviewResult
  /** null clears it. */
  readonly pr?: OfficeTaskPr | null
  readonly attempt?: number
  /** null clears it. */
  readonly queuedDeveloper?: OfficeQueuedDeveloper | null
  /** null clears it. */
  readonly briefPath?: string | null
  readonly budgetWarned?: boolean
  /** D121: null clears it. */
  readonly flowRouteId?: string | null
  readonly flowStep?: number
  /** D122: null clears each. */
  readonly flowRoute?: OfficeFlowRoute | null
  readonly flowVersion?: number | null
  readonly size?: OfficeTaskSize
  readonly scope?: readonly string[]
  readonly scopeWait?: readonly string[] | null
  readonly risk?: OfficeTaskRisk | null
  readonly syncBase?: { readonly at: number; readonly base: string } | null
  readonly adviserCostUsd?: number
}

export interface OfficeTaskStore {
  list(): Promise<readonly OfficeTask[]>
  get(id: string): Promise<OfficeTask | undefined>
  create(input: OfficeTaskCreateInput): Promise<OfficeTask>
  /** Changes the given fields and/or appends a note. Throws a plain Error for an unknown id. */
  update(id: string, patch: OfficeTaskPatch): Promise<OfficeTask>
}

/** D102: one question of a batch the Tech Lead raises (office_raise_question). */
export interface OfficeQuestionDraft {
  readonly text: string
  readonly kind: OfficeQuestionKind
  readonly options?: readonly OfficeQuestionOption[]
  readonly recommended?: string
  readonly allowOther?: boolean
}

/** Who is calling a tool: read from the request headers by the host. */
export interface OfficeCaller {
  readonly role: OfficeRole
  readonly sessionId: string
  /**
   * D117: display name of the caller's session (e.g. `Tester · SHGHL-4231`).
   * Used so a ticket-bound Tester can reclaim a task whose `testerSession` still points at an older session.
   */
  readonly sessionName?: string
}

export interface OfficeDeveloperInfo {
  readonly sessionId: string
  readonly name: string
  /** 'working' | 'idle' | 'sleeping' | 'closed' ... free text from the runtime, for the Tech Lead to read. */
  readonly state: string
  readonly taskId?: string
}

/** What the Office tools need from the rest of the app (all injected, so tests use fakes). */
export interface OfficeToolDeps {
  readonly tasks: OfficeTaskStore
  readonly questions: Pick<QuestionHub, 'raise' | 'raiseBatch' | 'isTaskPending' | 'list'>
  /** D104: the workflow asks the person to approve the plan before developers start. */
  readonly approvePlan: () => boolean
  /** D104: tells the person a plan waits for approval (notice + the question sound). */
  readonly notifyPlan: (taskId: string) => void
  /** D104: appends lessons of a finished task to the project memory (Tech Lead hub). */
  readonly saveLessons: (taskId: string, lessons: readonly string[]) => Promise<void>
  /**
   * D119: the ONE cancel path (the window's Cancel and every tool's "cancelled" use it): withdraws the task's and its
   * sub-tasks' open questions, cancels its active sub-tasks, stops and parks their sessions, and tells the owner once.
   */
  readonly cancelTask: (taskId: string, byRole: OfficeRole) => Promise<void>
  readonly template: (role: OfficeRole) => OfficeRoleTemplate
  /** D102: the advisers that exist now (Tech Lead, enabled built-ins, custom roles). */
  readonly advisorRoles: () => readonly OfficeAdvisorRole[]
  /**
   * Types `question` into the main session of an adviser role and resolves with its answer text. Rejects (plain message) on timeout.
   * D118: asking `tester` requires `taskId` so the ticket-bound Tester session is used (never a bare "Tester").
   */
  readonly askRole: (
    role: OfficeAdvisorRole,
    from: OfficeRole,
    question: string,
    options?: { readonly taskId?: string }
  ) => Promise<string>
  /** Suggests the best adviser role for a question from workflow routing; undefined = no match. */
  readonly suggestAdvisor: (question: string, except?: OfficeAdvisorRole) => OfficeAdvisorRole | undefined
  /**
   * Creates a developer session (Claude). D102: with a repoId it gets its own new git worktree of that repo (Code
   * mode); without one it works in the Office folder.
   */
  readonly createDeveloper: (input: OfficeCreateDeveloperInput) => Promise<{ readonly sessionId: string; readonly name: string }>
  readonly listDevelopers: () => readonly OfficeDeveloperInfo[]
  /** Types a prompt into a session without waiting for the answer. */
  readonly sendPrompt: (sessionId: string, text: string) => Promise<void>
  /**
   * D123: sends a status check to the current owner of a task (the PM's office_nudge) and records it as the task's last
   * step; a message, when given, is appended to the nudge text. Rejects with a clear message when nobody owns it.
   */
  readonly nudgeTask: (taskId: string, message?: string) => Promise<void>
  /**
   * D102: sends a prompt for a task and records it as the task's last step (Retry sends it again). Same errors as
   * sendPrompt.
   */
  readonly sendStep: (taskId: string, sessionId: string, label: string, text: string) => Promise<void>
  /** D102: saves the completion report of a user task (reports/<id>.md), marks it unread, notifies the person. */
  readonly saveReport: (taskId: string, markdown: string) => Promise<void>
  /** D102: the office repos the Tech Lead may name (id, name, path). */
  readonly repos: () => readonly { readonly id: string; readonly name: string; readonly path: string }[]
  /** D102: the workflow's reviewer ('' = none). */
  readonly reviewer: () => OfficeAdvisorRole | ''
  /** D103: the workflow requires a passing Tester report before done (false while the Tester is off). */
  readonly testBeforeDone: () => boolean
  /** D103: the folder a developer session works in (its worktree), undefined when unknown. */
  readonly developerFolder: (sessionId: string) => string | undefined
  /** D110: ticket-bound Tester session for a task (created or revived); rejects when Tester is switched off. */
  readonly ensureTester: (
    task: OfficeTask
  ) => Promise<{ readonly sessionId: string; readonly name: string; readonly created: boolean }>
  /** Ensures an adviser session exists (PM handoff). */
  readonly ensureAdvisor: (
    role: OfficeAdvisorRole
  ) => Promise<{ readonly sessionId: string; readonly name: string }>
  /** Builds the prompt typed into a handoff target. */
  readonly handoffBrief: (
    task: OfficeTask,
    role: OfficeAdvisorRole,
    expected: string,
    constraints: string
  ) => string
  /** Resolves a developer by name or id (undefined when none or ambiguous). */
  readonly findDeveloper: (nameOrId: string) => OfficeDeveloperInfo | undefined
  /** The Tech Lead's main session id, if it exists (developers report there). */
  readonly techLeadSession: () => string | undefined
  /** The PM's main session id, if it exists. */
  readonly pmSession: () => string | undefined
  /**
   * D117: true when a Tester session id still exists in the store (even if closed).
   * Missing/false means the task's bound Tester is gone and any matching Tester may reclaim it.
   */
  readonly testerSessionExists?: (sessionId: string) => boolean
  /** D120: taskId (when the call is about one task) puts the line in that task's activity log. */
  readonly log: (tool: string, detail: string, taskId?: string) => void
  /**
   * D120 (workflow.autoFlow): the app makes the obvious next move after a report. `handled: true` means the app did it
   * (and told whoever needs to know), so the tool must NOT also wake the Tech Lead/PM; `text` goes back to the caller.
   * Absent or `handled: false` = the old behaviour (tell the Tech Lead/PM).
   */
  readonly flowEvent?: (event: OfficeFlowEvent) => Promise<OfficeFlowOutcome>
  /** D120: false when workflow.maxParallelDevelopers is reached (the developer is queued instead of created). */
  readonly developerSlotFree?: () => boolean
  /** D120: the repo's build/test/setup commands (absent = none set). */
  readonly repoCommands?: (repoId: string) => OfficeRepoCommands | undefined
  /** D120: true when the person wrote a Jira guide (Jira features on). */
  readonly jiraEnabled?: () => boolean
  /**
   * D121: every adviser that may review: the workflow reviewer plus each 'review' step's role in the person's flow.
   * office_review_report is listed for these roles (absent = only reviewer()).
   */
  readonly reviewerRoles?: () => readonly OfficeAdvisorRole[]
  /**
   * D121: the adviser expected to review this task now (its flow's current review step), or undefined when the task
   * follows no flow (then reviewer() is expected).
   */
  readonly expectedReviewer?: (task: OfficeTask) => OfficeAdvisorRole | undefined
  /** D122: workflow.reviewerRunsCode (absent = true). */
  readonly reviewerRunsCode?: () => boolean
}

/** D120: what happened that the app may act on by itself (officeFlow.ts decides, officeWiring.ts acts). */
export type OfficeFlowEvent =
  | { readonly kind: 'developer-done'; readonly taskId: string; readonly by: string; readonly message: string }
  | {
      readonly kind: 'test-verdict'
      readonly taskId: string
      readonly verdict: 'pass' | 'fail'
      readonly summary: string
    }
  | {
      readonly kind: 'review-verdict'
      readonly taskId: string
      readonly verdict: 'approve' | 'changes'
      readonly summary: string
    }
  /** D121: the person answered an 'approve' step of their flow in the Question hub. */
  | {
      readonly kind: 'person-approved'
      readonly taskId: string
      readonly approved: boolean
      readonly text: string
      /** D122: the step and attempt the approval was raised for (absent = older question: matched to the current step). */
      readonly step?: number
      readonly attempt?: number
    }

export interface OfficeFlowOutcome {
  readonly handled: boolean
  /** One line for the caller, e.g. "The app sent it to the Tester." */
  readonly text: string
}

/**
 * D105: what Jarvis's Office tools call (src/main/jarvis/officeJarvisTools.ts). Each returns a short text for Jarvis;
 * failures throw a plain Error.
 */
export interface OfficeJarvisApi {
  /** Sends a task to the team (or the backlog); returns its id and where it went. repo = an office repo id or name. */
  submitTask(input: {
    readonly title: string
    readonly description: string
    readonly repo?: string
    readonly backlog?: boolean
    readonly intent?: 'build' | 'test'
    readonly ticketId?: string
    /** D120: acceptance criteria (validated again by the wiring). */
    readonly acceptance?: readonly string[]
  }): Promise<string>
  /** Active tasks, one line each (id, status, title, badges); finished ones too when asked. */
  listTasks(includeFinished: boolean): Promise<string>
  /** Runs a task action on a task given by id or exact title. */
  taskAction(task: string, action: OfficeTaskAction): Promise<string>
  /** Open questions with their ids, kinds and options. */
  listQuestions(): Promise<string>
  /** Answers one question (option ids and/or text, as the Question hub takes them). */
  answerQuestion(questionId: string, selected: readonly string[], text: string): Promise<string>

  // ---- D109: everything else the Office screen can do, so Jarvis controls the whole Office ----------------------
  /** One readable overview: advisers (agent, model, session state), developers, task counts, repos, errors, phone page. */
  getState(): Promise<string>
  /** The Office settings as pretty JSON (what office_update_settings changes). */
  getSettings(): Promise<string>
  /**
   * Merges a partial settings object into the current settings (top-level keys replace; `workflow`, `developer`,
   * `budget` and `remoteAnswers` merge one level; `templates` merges per role, a role set to null resets it), validates it
   * with the same rules as the Setup screen, saves it and refreshes the window. Returns what changed.
   */
  updateSettings(patch: Readonly<Record<string, unknown>>): Promise<string>
  /** Creates or edits a role: a built-in role's override, or a custom role (id `custom-...`, created when new). */
  setRole(role: string, fields: Readonly<Record<string, unknown>>): Promise<string>
  /** Resets a built-in role to the shipped template, or deletes a custom role. */
  resetRole(role: string): Promise<string>
  /** Starts (or revives) every adviser. */
  startTeam(): Promise<string>
  /** Destroys adviser sessions only (developers stay). */
  resetTeam(): Promise<string>
  /** Starts the adviser on a new conversation (its hub stays). */
  freshAdvisor(role: string): Promise<string>
  /** A new developer; repo = an office repo id or name; agent = claude | opencode | cursor (default: Developer settings). */
  createDeveloper(name: string, repo?: string, agent?: string): Promise<string>
  /**
   * One developer's model and/or extra instructions; a field left out keeps its current value (null = back to the
   * Developer settings).
   */
  setDeveloperConfig(developer: string, config: { readonly model?: string; readonly extraInstructions?: string } | null): Promise<string>
  /** Closes a finished developer (folder and branch stay). */
  cleanupDeveloper(developer: string): Promise<string>
  /** Adds a git repo folder to the office (and to Code mode). */
  addRepo(folder: string): Promise<string>
  /** Removes a repo from the office list only. */
  removeRepo(repo: string): Promise<string>
  /** Imports the repo's open GitHub issues into the backlog. */
  importIssues(repo: string): Promise<string>
  /** Asks the Tech Lead to change a waiting plan. */
  planFeedback(task: string, text: string): Promise<string>
  /** 0 none, 1 low, 2 normal, 3 high. */
  setPriority(task: string, priority: number): Promise<string>
  /** The task's completion report (markdown), marked read. */
  readReport(task: string): Promise<string>
  /** Saves the task as a task template. */
  saveTaskTemplate(task: string): Promise<string>
  /** Lists (no id) or deletes (id) task templates. */
  taskTemplates(deleteId?: string): Promise<string>
  /** Release notes for the last `days` days (saved under office/release-notes). */
  releaseNotes(days: number): Promise<string>
  /** Clears the Office error banner. */
  dismissErrors(): Promise<string>
  /** Writes the shareable Office config (templates and flow) to a file path Jarvis names. */
  exportConfig(path: string): Promise<string>
  /** Reads an Office config file: without apply it lists the changes; with apply it saves them. */
  importConfig(path: string, apply: boolean): Promise<string>
}

/**
 * D103: knowledge building, as Jarvis's two tools see it. Jarvis scans the folder with its own file tools and writes
 * the notes itself; Office only says where each role's notes go and records when it started and finished.
 */
export interface OfficeKnowledgeApi {
  /** Marks the folder as building and returns the instructions Jarvis follows (every adviser's hub path and focus). Throws for a folder that does not exist. */
  startBuild(folder: string): Promise<string>
  /** Marks the folder ready with Jarvis's short summary of what it wrote. */
  finishBuild(folder: string, summary: string): Promise<string>
}

/** D102: what creating a developer takes (IPC, tool, service). */
export interface OfficeCreateDeveloperInput {
  readonly name: string
  /** An existing worktree to work in (wins over repoId). */
  readonly worktreeId?: string
  /** D102: a repo the developer gets its own new worktree of. */
  readonly repoId?: string
  readonly cwd?: string
  /** D106: the agent (absent = the Developer settings' agent). */
  readonly agent?: import('../../shared/officeTypes').OfficeDeveloperAgent
  /** D122: the task the developer is created for, so its size or route can pick the model and effort. */
  readonly taskId?: string
}

/** The shared Office MCP server and the per-session launch files (officeMcpHost.ts). */
export interface OfficeHost {
  /** Starts the shared MCP server. Call before any Office session can start. */
  start(): Promise<void>
  /** Trusted Claude arguments for an Office session (writes its prompt file and mcp config synchronously). Empty when not started. */
  launchArgsFor(session: { readonly id: string; readonly role: OfficeRole }): readonly string[]
  // D102: model and extra prompt per developer, extra --add-dir folders per adviser come from the host deps.
  stop(): Promise<void>
}

export interface OfficeSessionInfo {
  readonly id: string
  readonly name: string
  /** 'closed' | 'sleeping' | 'running' ... */
  readonly state: string
  /** D108: the agent the session runs on (absent = 'claude'). */
  readonly agent?: import('../../shared/officeTypes').OfficeDeveloperAgent
}

/** What the Office service needs from the session controller / store (wired in index.ts later). */
export interface OfficeSessionsApi {
  /** The existing main session of an adviser role (open or closed), if any. */
  findAdvisor(role: OfficeAdvisorRole): OfficeSessionInfo | undefined
  /** Creates a session for the role (the wiring tags it with the role and starts it). D106: developers may run on OpenCode. */
  createSession(input: {
    readonly role: OfficeRole
    readonly name: string
    readonly cwd: string
    readonly worktreeId?: string
    readonly agent?: import('../../shared/officeTypes').OfficeDeveloperAgent
  }): OfficeSessionInfo
  /** Brings a closed or sleeping session back. */
  revive(id: string): void
  /** D108: removes a session for good (an adviser whose agent changed starts a new session on the new agent). */
  remove(id: string): void
  developers(): readonly OfficeDeveloperInfo[]
}

export interface OfficeServiceDeps {
  readonly getConfig: () => OfficeConfig
  readonly template: (role: OfficeRole) => OfficeRoleTemplate
  /** Creates the role's knowledge hub folder and returns its path. */
  readonly ensureHub: (role: OfficeRole) => Promise<string>
  readonly sessions: OfficeSessionsApi
  /** Folder advisers start in (they do not edit code): the app passes a per-office folder under userData. */
  /**
   * Folder an adviser starts in. D108: per role, because a Cursor adviser keeps its tool file (.cursor/mcp.json) in its
   * own folder; developers without a repo still use the shared one (role undefined).
   */
  readonly advisorCwd: (role?: OfficeAdvisorRole) => string
  /** D102: the advisers that exist now, in start order (Tech Lead first). */
  readonly advisorRoles: () => readonly OfficeAdvisorRole[]
  /** D102: makes a new git worktree of the repo for a developer (branch from the repo's current branch). */
  readonly createWorktree: (repoId: string, name: string) => Promise<{ readonly worktreeId: string; readonly path: string }>
  /** D102: the folder of an existing worktree (undefined = unknown id). */
  readonly worktreePath: (worktreeId: string) => string | undefined
  readonly onError: (message: string) => void
}

export interface OfficeService {
  /** Makes sure the adviser role has exactly ONE main session: reuses and revives the existing one, else creates it. */
  ensureAdvisor(role: OfficeAdvisorRole): Promise<OfficeSessionInfo>
  ensureAllAdvisors(): Promise<readonly OfficeSessionInfo[]>
  /** A new developer session (many allowed); D102: a repoId gives it its own new worktree. */
  createDeveloper(input: OfficeCreateDeveloperInput): Promise<OfficeSessionInfo>
  /** Which advisers have a session now. */
  advisorSessions(): readonly { readonly role: OfficeAdvisorRole; readonly session: OfficeSessionInfo | undefined }[]
}

/** D105: everything Jarvis's Office tools reach (knowledge builds, D103, and the team, D105). */
export type OfficeJarvisDeps = OfficeKnowledgeApi & OfficeJarvisApi
