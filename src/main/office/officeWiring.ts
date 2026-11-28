// Office mode (D101, D102): the one place where the Office pieces meet the real app. It owns the Office files under
// <userData>/office (settings, tasks, questions, hubs, developers.json, reports, the advisers' workspace), builds the
// knowledge/question hubs, the task store, the service, the shared MCP host and the Office tools, and pushes a snapshot
// to the window on every change. All IO/timers/ids come in through deps + OfficeWiringIo, so tests run on fakes and
// never touch Electron.
import { basename, dirname, isAbsolute } from 'node:path'
import type {
  OfficeAdvisorRole,
  OfficeAnswerInput,
  OfficeDeveloperConfig,
  OfficeErrorEntry,
  OfficeQuestion,
  OfficeRemoteView,
  OfficeRepoView,
  OfficeRole,
  OfficeSettingsFile,
  OfficeSnapshot,
  OfficeTaskAction,
  OfficeTaskStatus
} from '../../shared/officeTypes'
import { activeAdvisorRoles } from '../../shared/officeWorkflow'
import type { MergeResult, RuntimeState, Session, TimelineTurn } from '../../shared/types'
import { IPC } from '../../shared/ipc'
import { errorMessage, isRecord } from '../../shared/guards'
import { renderPrompt, resolveTemplate } from '../../shared/officeTemplates'
import { assertNonEmptyString, MAX_PATH_LENGTH } from '../app/ipcValidation'
import type { LaunchExtras } from '../app/startOptions'
import type { SessionController } from '../app/sessionController'
import type { SessionStore } from '../store/SessionStore'
import { validateOfficeSettings } from './officeConfigFile'
import type { OfficeKnowledgeApi, OfficeTask, OfficeTaskStore, OfficeToolDeps, OfficeSessionsApi } from './officeContract'
import { createKnowledgeHub } from './knowledgeHub'
import { buildKnowledgeInstruction, createKnowledgeStore, KNOWLEDGE_FOLDER_MAX, type KnowledgeTarget } from './officeKnowledge'
import { officeFileId, type OfficeRoleBrief } from './officeLaunch'
import { createOfficeMcpHost, type OfficeLaunchOptions } from './officeMcpHost'
import { createOfficeService } from './officeService'
import { activeTaskIdFor, buildOfficeSnapshot, officeStateText } from './officeSnapshot'
import {
  buildTechLeadTaskPrompt,
  type OfficeTaskAdviser,
  type OfficeTaskAdviserHint,
  type OfficeTaskPromptContext
} from './officeTaskPrompt'
import { createOfficeTasks } from './officeTasks'
import { createOfficeTools } from './officeTools'
import { createOfficeRemote, newRemoteToken, type OfficeRemote } from './officeRemote'
import { createQuestionHub } from './questionHub'
import {
  appendLessons,
  asAnswerInputs,
  asTaskAction,
  answeredQuestionsForTask,
  assertPromptTyped,
  buildAnswersMessage,
  createDefaultIo,
  createOfficeSettingsStore,
  findDeveloper,
  LESSONS_FILE,
  LESSONS_IN_BRIEF,
  LESSONS_MAX,
  openQuestionsForTask,
  parseDevelopersFile,
  parseLessons,
  plainError,
  questionsNotice,
  reportSummary,
  resolvedHubRoot,
  resolvedQuestionPath,
  serializeDevelopersFile,
  validateDeveloperConfig,
  type OfficeWiringIo
} from './officeWiringLogic'

export { findDeveloper } from './officeWiringLogic'
export type { OfficeWiringIo } from './officeWiringLogic'

/** A session change pushes its snapshot at most this often; a busy launch storm must not flood the renderer. */
const SNAPSHOT_THROTTLE_MS = 300
/** One model answer must arrive well before this; the Jarvis wait tool then gives up with its own message. */
const ASK_TIMEOUT_SECONDS = 300
/** Mirrors officeConfigFile's repo cap: a 51st repo would be dropped by the next parse, so keep the newest 50 here. */
const OFFICE_REPOS_MAX = 50
/** D104: the banner shows the recent failures; older ones are noise once the person may have read them. */
const ERRORS_MAX = 20
/** D104: a token shorter than this is hand-edited or broken, so it is replaced like a missing one. */
const REMOTE_TOKEN_MIN = 32
/** A task in one of these states is owned by its developer, so a nudge goes to the person doing the work. */
const DEVELOPER_OWNED_STATUSES: readonly OfficeTaskStatus[] = ['assigned', 'in-progress', 'review']

/** Two knowledge builds are for the same folder when the paths differ only in case or a trailing separator. */
function sameFolder(a: string, b: string): boolean {
  const key = (path: string): string => path.trim().replace(/[\\/]+$/, '').toLowerCase()
  return key(a) === key(b)
}

export interface OfficeWiringDeps {
  readonly userDataDir: string
  readonly store: SessionStore
  readonly controller: Pick<SessionController, 'createSession' | 'reopenSession' | 'wakeSession' | 'resumeInBackground' | 'restartSession'>
  readonly getRuntime: (id: string) => RuntimeState | undefined
  readonly runJarvisTool: (name: string, args: Readonly<Record<string, unknown>>) => Promise<string>
  readonly broadcast: (channel: string, ...args: unknown[]) => void
  readonly notify: (title: string, body: string) => void
  /** D102: plays the user's sound for an Office event (questions; reports when enabled). */
  readonly playSound: (event: 'office-question' | 'office-report') => void
  /** D102: adds a git repo to SessionDeck (Code mode's list); an already added repo is returned as is. */
  readonly addRepo: (folder: string) => Promise<{ readonly id: string; readonly name: string; readonly path: string }>
  /** D102: a new branch + worktree of the repo with no session (a developer is started there). */
  readonly createWorktree: (repoId: string, name: string) => Promise<{ readonly worktreeId: string; readonly path: string }>
  /** D103: gives Jarvis an instruction (opens/wakes it; queued behind a running turn). */
  readonly askJarvis: (message: string) => Promise<void>
  /** D104: merges the developer's worktree branch into its base (Code mode's own merge, conflicts undone). */
  readonly mergeWorktree: (worktreeId: string) => Promise<MergeResult>
  /** D104: the timeline turns of a session, for the cost a task's developers spent on it. */
  readonly turnsOf: (sessionId: string) => readonly TimelineTurn[]
  readonly onError: (where: string, error: unknown) => void
  readonly appVersion: string
}

export interface OfficeWiring {
  start(): Promise<void>
  launchExtrasFor(session: Session): LaunchExtras
  registerIpc(): void
  snapshot(): Promise<OfficeSnapshot>
  /** The real person sends a task to the Office team (IPC.officeSubmitTask); stored in 'planning', handed to the Tech Lead. */
  submitTask(input: OfficeSubmitTaskInput): Promise<OfficeSnapshot>
  /** D103: what Jarvis's office_build_knowledge / office_knowledge_done tools call. */
  readonly knowledge: OfficeKnowledgeApi
  stop(): Promise<void>
}

export interface OfficeSubmitTaskInput {
  readonly title: string
  readonly description: string
  /** D102: the office repo the task is about (an id from settings.repoIds). */
  readonly repoId?: string
}

/** What handing a task to the Tech Lead needs; injected so the body is testable without Electron or a real store. */
export interface OfficeSubmitTaskDeps {
  /** Starts (or revives) every adviser; the service reports its own failures, so this only has to resolve. */
  readonly ensureAdvisors: () => Promise<unknown>
  readonly tasks: Pick<OfficeTaskStore, 'create' | 'update'>
  /** The Tech Lead's main session id, if one exists after the advisers were ensured. */
  readonly findTechLead: () => string | undefined
  /** The brief for a stored task, built from the workflow (who to consult, the reviewer, the repo). */
  readonly brief: (task: OfficeTask) => string
  /** D102: sends a step and records it as the task's last step (Retry sends it again). */
  readonly sendStep: (taskId: string, sessionId: string, label: string, text: string) => Promise<void>
  readonly snapshot: () => Promise<OfficeSnapshot>
}

/**
 * Stores the person's task and hands it to the Tech Lead.
 *
 * It stays 'planning' (the Tech Lead splits it itself; 'assigned' would mean a developer already owns it) and gets a
 * note so the task log shows where it went. A failed send is not hidden: the task keeps a note saying so and the
 * person gets an error, because a task the Tech Lead never saw must not look delivered.
 */
export async function submitTaskToTechLead(
  deps: OfficeSubmitTaskDeps,
  input: OfficeSubmitTaskInput
): Promise<OfficeSnapshot> {
  await deps.ensureAdvisors()
  const task = await deps.tasks.create({
    title: input.title,
    description: input.description,
    origin: 'user',
    ...(input.repoId !== undefined ? { repoId: input.repoId } : {})
  })
  const techLead = deps.findTechLead()
  if (techLead === undefined) throw new Error('The Tech Lead session could not be started.')
  await deps.tasks.update(task.id, { note: 'Sent to the Tech Lead' })
  try {
    await deps.sendStep(task.id, techLead, 'Brief to the Tech Lead', deps.brief(task))
  } catch (error) {
    await deps.tasks.update(task.id, { note: `Could not reach the Tech Lead: ${errorMessage(error)}` })
    throw new Error(`Could not send the task to the Tech Lead: ${errorMessage(error)}`)
  }
  return deps.snapshot()
}

/** What saving and reading a completion report needs; injected so the file rule is tested without Electron. */
export interface OfficeReportDeps {
  readonly reportsDir: string
  readonly join: (...parts: string[]) => string
  readonly readFile: (path: string) => Promise<string | null>
  readonly writeFile: (path: string, text: string) => Promise<void>
  readonly mkdir: (path: string) => Promise<void>
  readonly tasks: Pick<OfficeTaskStore, 'get' | 'update'>
  readonly now: () => number
  readonly notify: (title: string, body: string) => void
  readonly reportSound: () => boolean
  readonly playSound: (event: 'office-report') => void
}

/**
 * D102: writes the completion report to reports/<task id>.md, marks it unread on the task (the inbox dot) and
 * announces it. The summary is what the inbox shows without reading the file; a report that is only headings falls
 * back to the task title so the row is never blank.
 */
export async function saveTaskReport(deps: OfficeReportDeps, taskId: string, markdown: string): Promise<void> {
  const task = await deps.tasks.get(taskId)
  if (task === undefined) throw new Error(`No task with id ${taskId}.`)
  const text = markdown.trim()
  if (text.length === 0) throw new Error('A report needs its text.')
  await deps.mkdir(deps.reportsDir)
  await deps.writeFile(deps.join(deps.reportsDir, `${officeFileId(taskId)}.md`), `${text}\n`)
  await deps.tasks.update(taskId, {
    report: { summary: reportSummary(text) || task.title, at: deps.now(), read: false },
    note: 'Report ready'
  })
  deps.notify('Office: task done', task.title)
  if (deps.reportSound()) deps.playSound('office-report')
}

/** D102: the report's markdown, and the inbox dot goes away. A task without a report says so instead of failing. */
export async function readTaskReport(
  deps: Pick<OfficeReportDeps, 'reportsDir' | 'join' | 'readFile' | 'tasks'>,
  taskId: string
): Promise<string> {
  const text = await deps.readFile(deps.join(deps.reportsDir, `${officeFileId(taskId)}.md`))
  if (text === null) return 'No report for this task.'
  const task = await deps.tasks.get(taskId)
  if (task?.report !== undefined && !task.report.read) {
    await deps.tasks.update(taskId, { report: { ...task.report, read: true } })
  }
  return text
}

export function createOfficeWiring(deps: OfficeWiringDeps, overrides: Partial<OfficeWiringIo> = {}): OfficeWiring {
  const io: OfficeWiringIo = { ...createDefaultIo(deps.appVersion), ...overrides }
  const officeDir = io.join(deps.userDataDir, 'office')
  const tasksPath = io.join(officeDir, 'tasks.json')
  const questionsPath = io.join(officeDir, 'questions.json')
  const developersPath = io.join(officeDir, 'developers.json')
  const knowledgePath = io.join(officeDir, 'knowledge.json')
  const reportsDir = io.join(officeDir, 'reports')
  const defaultHubRoot = io.join(officeDir, 'hubs')
  const workspaceDir = io.join(officeDir, 'workspace')
  /** D104: the phone page's token, kept so a bookmarked link stays valid across restarts. */
  const remotePath = io.join(officeDir, 'remote.json')

  const settingsStore = createOfficeSettingsStore({
    officeDir,
    configPath: io.join(officeDir, 'config.json'),
    readFileSync: io.readFileSync,
    writeFile: io.writeFile,
    mkdir: io.mkdir,
    onError: (error) => deps.onError('office settings', error)
  })
  const readSettings = (): OfficeSettingsFile => settingsStore.read()

  const template = (role: OfficeRole): ReturnType<typeof resolveTemplate> => {
    const settings = readSettings()
    return resolveTemplate(role, {
      hubRoot: settings.hubRoot,
      questionHubPath: settings.questionHubPath,
      templates: settings.templates,
      customRoles: settings.customRoles
    })
  }

  /** D102: the workflow decides which advisers exist; every Office surface lists exactly these, in this order. */
  const advisorRoles = (): readonly OfficeAdvisorRole[] => activeAdvisorRoles(readSettings())

  // ---- repos ------------------------------------------------------------------------------------------------------
  /** Every repo SessionDeck knows (Code mode's list), as the person sees it in the repo pickers. */
  const availableRepos = (): readonly OfficeRepoView[] =>
    (deps.store.get().repos ?? []).map((repo) => ({ id: repo.id, name: repo.name, path: repo.path }))

  /** The office repos: settings.repoIds that still exist, in the settings order (a repo removed from Code drops out). */
  const officeRepos = (): readonly OfficeRepoView[] => {
    const repos = availableRepos()
    return readSettings().repoIds.flatMap((id) => {
      const repo = repos.find((candidate) => candidate.id === id)
      return repo === undefined ? [] : [repo]
    })
  }

  // ---- D102: per-developer settings (<userData>/office/developers.json) --------------------------------------------
  /** Parsed on every use: a Developer settings save applies to the next launch, not to the next app start. */
  const readDeveloperConfigs = (): ReadonlyMap<string, OfficeDeveloperConfig> => {
    try {
      const text = io.readFileSync(developersPath)
      return text === null ? new Map() : parseDevelopersFile(JSON.parse(text))
    } catch (error) {
      deps.onError('office developers', error)
      return new Map()
    }
  }

  /** Writes are chained, so two quick saves cannot interleave their file writes. */
  let developerWrites: Promise<void> = Promise.resolve()
  const writeDeveloperConfigs = (developers: ReadonlyMap<string, OfficeDeveloperConfig>): Promise<void> => {
    const text = serializeDevelopersFile(developers)
    const run = developerWrites.then(async () => {
      await io.mkdir(officeDir)
      await io.writeFile(developersPath, text)
    })
    developerWrites = run.catch(() => undefined)
    return run
  }

  /**
   * D102: how one session starts. A developer gets its own model and extra instructions (its own override, then the
   * Developer settings, then the Office model); an adviser gets the Office model and may read the office repos.
   */
  const launchOptionsFor = (session: { readonly id: string; readonly role: OfficeRole }): OfficeLaunchOptions => {
    const settings = readSettings()
    if (session.role === 'developer') {
      const own = readDeveloperConfigs().get(session.id)
      return {
        model: own?.model || settings.developer.model || settings.model,
        extraInstructions: own?.extraInstructions || settings.developer.extraInstructions,
        addDirs: []
      }
    }
    // Advisers answer from the real code but never edit it, so their repos are readable folders only.
    return { model: settings.model, extraInstructions: '', addDirs: officeRepos().map((repo) => repo.path) }
  }

  /** The template fields the host's tool guide needs; the role's title and summary are the user's own words. */
  const templateFor = (role: OfficeRole): OfficeRoleBrief => {
    const roleTemplate = template(role)
    return { title: roleTemplate.title, summary: roleTemplate.summary }
  }

  const knowledgeHub = createKnowledgeHub({
    defaultRoot: defaultHubRoot,
    getConfig: () => ({ hubRoot: readSettings().hubRoot }),
    fs: {
      mkdir: (path) => io.mkdir(path),
      readFile: (path) => io.readFile(path),
      writeFile: (path, data) => io.writeFile(path, data),
      readdir: (path) => io.readdir(path)
    },
    join: io.join,
    resolve: io.resolve,
    sep: io.sep,
    onError: (message) => deps.onError('office knowledge hub', message)
  })

  const mkdirFor = (filePath: string): Promise<void> => io.mkdir(dirname(filePath))

  // ---- snapshots and change pushes -------------------------------------------------------------------------------
  let asked = false
  let unsubscribe: (() => void) | null = null
  let pushTimer: ReturnType<typeof setTimeout> | null = null
  /** D104: the Office failures the banner shows, newest first, until the person dismisses them. */
  let errors: readonly OfficeErrorEntry[] = []

  /** One failure reaches the log (onError) and the person's banner, and the screen updates at once. */
  function reportError(where: string, error: unknown): void {
    deps.onError(where, error)
    errors = [{ id: io.newId(), at: io.now(), where, message: errorMessage(error) }, ...errors].slice(0, ERRORS_MAX)
    pushNow()
  }

  async function buildSnapshot(): Promise<OfficeSnapshot> {
    const settings = readSettings()
    const tasks = await officeTasks.list()
    const questions = await questionHub.list()
    const knowledge = await knowledgeStore.list()
    knownTasks = tasks
    return buildOfficeSnapshot({
      sessions: deps.store.get().sessions,
      runtimeOf: deps.getRuntime,
      tasks,
      questions,
      knowledge,
      settings,
      resolvedHubRoot: resolvedHubRoot(settings, defaultHubRoot),
      resolvedQuestionHubPath: resolvedQuestionPath(settings, questionsPath),
      templateTitle: (role) => template(role).title,
      advisorRoles: advisorRoles(),
      developerConfigs: readDeveloperConfigs(),
      repos: officeRepos(),
      availableRepos: availableRepos(),
      errors,
      remote: remoteView(),
      lessonsCount: readLessons().length,
      turnsOf: deps.turnsOf,
      now: io.now()
    })
  }

  function pushNow(): void {
    // Before the window has asked for the first snapshot nobody is listening; a push would only build JSON for nobody.
    if (!asked) return
    void buildSnapshot()
      .then((snapshot) => deps.broadcast(IPC.evOfficeChanged, snapshot))
      .catch((error: unknown) => deps.onError('office snapshot push', error))
  }

  function schedulePush(): void {
    if (!asked || pushTimer !== null) return
    pushTimer = io.setTimeout(() => {
      pushTimer = null
      pushNow()
    }, SNAPSHOT_THROTTLE_MS)
  }

  // ---- tasks, questions, sessions --------------------------------------------------------------------------------
  let knownTasks: readonly OfficeTask[] = []
  let knownOpenQuestionIds = new Set<string>()

  const officeTasks = createOfficeTasks({
    getPath: () => tasksPath,
    readFile: (path) => io.readFile(path),
    writeFile: (path, data) => io.writeFile(path, data),
    mkdirFor,
    now: io.now,
    newId: io.newId,
    onError: (message) => deps.onError('office tasks', message),
    onChange: (tasks) => {
      knownTasks = tasks
      pushNow()
    }
  })

  /** D103: the record of the knowledge builds, one file; every change is pushed to the window like a task change. */
  const knowledgeStore = createKnowledgeStore({
    getPath: () => knowledgePath,
    readFile: (path) => io.readFile(path),
    writeFile: (path, data) => io.writeFile(path, data),
    mkdirFor,
    now: io.now,
    onError: (message) => deps.onError('office knowledge', message),
    onChange: () => pushNow()
  })

  const questionHub = createQuestionHub({
    getPath: () => resolvedQuestionPath(readSettings(), questionsPath),
    readFile: (path) => io.readFile(path),
    writeFile: (path, data) => io.writeFile(path, data),
    mkdirFor,
    now: io.now,
    newId: io.newId,
    onError: (message) => deps.onError('office question hub', message),
    onChange: (questions) => {
      // D102: a raise cannot be wrapped (the tools own that call), so a question id we did not see open is the new one.
      // ONE notice and one sound per change, even when the Tech Lead raised a whole batch: a card is one event.
      const open = questions.filter((question) => question.status === 'open')
      const fresh = open.filter((question) => !knownOpenQuestionIds.has(question.id))
      if (fresh.length > 0) {
        const notice = questionsNotice(fresh)
        deps.notify(notice.title, notice.body)
        deps.playSound('office-question')
      }
      knownOpenQuestionIds = new Set(open.map((question) => question.id))
      pushNow()
    }
  })

  const sessionsApi: OfficeSessionsApi = {
    findAdvisor(role: OfficeAdvisorRole) {
      const matches = deps.store.get().sessions.filter((session) => session.officeRole === role)
      const found = matches.find((session) => session.closedAt === undefined) ?? matches[0]
      return found === undefined
        ? undefined
        : { id: found.id, name: found.name, state: officeStateText(found, deps.getRuntime(found.id)) }
    },
    createSession(input) {
      const created = deps.controller.createSession({
        cwd: input.cwd,
        name: input.name,
        agent: 'claude',
        officeRole: input.role,
        ...(input.worktreeId !== undefined ? { worktreeId: input.worktreeId } : {})
      })
      return { id: created.id, name: created.name, state: officeStateText(created, deps.getRuntime(created.id)) }
    },
    revive(id) {
      const session = deps.store.get().sessions.find((candidate) => candidate.id === id)
      if (session === undefined) return
      const runtime = deps.getRuntime(id)
      if (session.closedAt !== undefined) deps.controller.reopenSession(id)
      else if (runtime?.sleeping === true) deps.controller.wakeSession(id)
      else if (runtime === undefined || runtime.run !== 'running') deps.controller.resumeInBackground(id)
    },
    developers() {
      return deps.store
        .get()
        .sessions.filter((session) => session.officeRole === 'developer' && session.closedAt === undefined)
        .map((session) => {
          const taskId = activeTaskIdFor(knownTasks, session.id)
          return {
            sessionId: session.id,
            name: session.name,
            state: officeStateText(session, deps.getRuntime(session.id)),
            ...(taskId !== undefined ? { taskId } : {})
          }
        })
    }
  }

  /** send_prompt's refusal names the session itself; an id the store no longer knows must still read sensibly. */
  const sessionNameOf = (sessionId: string): string =>
    deps.store.get().sessions.find((session) => session.id === sessionId)?.name ?? sessionId

  /** D102: the one path for "send a prompt for a task"; what it typed becomes the task's last step (Retry). */
  const sendStep = async (taskId: string, sessionId: string, label: string, text: string): Promise<void> => {
    const result = await deps.runJarvisTool('send_prompt', { session: sessionId, text, when: 'auto' })
    assertPromptTyped(sessionNameOf(sessionId), result)
    await officeTasks.update(taskId, { lastStep: { sessionId, label, prompt: text, at: io.now() } })
  }

  const service = createOfficeService({
    getConfig: () => {
      const settings = readSettings()
      return {
        hubRoot: settings.hubRoot,
        questionHubPath: settings.questionHubPath,
        templates: settings.templates,
        customRoles: settings.customRoles
      }
    },
    template,
    ensureHub: (role) => knowledgeHub.ensure(template(role).hubFolder),
    sessions: sessionsApi,
    advisorCwd: () => workspaceDir,
    advisorRoles,
    createWorktree: deps.createWorktree,
    // D102: the folder of the worktree a developer was started in (Code mode's own record).
    worktreePath: (worktreeId) => deps.store.get().worktrees?.find((worktree) => worktree.id === worktreeId)?.path,
    onError: (message) => reportError('Start team', message)
  })

  // ---- D102: completion reports -----------------------------------------------------------------------------------
  const reportDeps: OfficeReportDeps = {
    reportsDir,
    join: io.join,
    readFile: io.readFile,
    writeFile: io.writeFile,
    mkdir: io.mkdir,
    tasks: officeTasks,
    now: io.now,
    notify: deps.notify,
    reportSound: () => readSettings().reportSound,
    playSound: deps.playSound
  }

  const saveReport = (taskId: string, markdown: string): Promise<void> => saveTaskReport(reportDeps, taskId, markdown)

  const readReport = (taskId: string): Promise<string> => readTaskReport(reportDeps, taskId)

  // ---- D104: the project memory (lessons of finished tasks) --------------------------------------------------------
  /** The memory file sits in the Tech Lead's hub; the hub folder is created when the first lesson is written. */
  const lessonsPath = async (): Promise<string> =>
    io.join(await knowledgeHub.ensure(template('techlead').hubFolder), LESSONS_FILE)

  /** A sync read: the brief and the snapshot both need it whole, and the file stays small (newest 200 lines). */
  const readLessons = (): readonly string[] => {
    try {
      return parseLessons(
        io.readFileSync(io.join(knowledgeHub.hubPath(template('techlead').hubFolder), LESSONS_FILE))
      )
    } catch (error) {
      deps.onError('office project memory', error)
      return []
    }
  }

  /** Writes are chained, so two tasks closed at once cannot lose each other's lessons. */
  let lessonWrites: Promise<void> = Promise.resolve()

  const saveLessons = (taskId: string, lessons: readonly string[]): Promise<void> => {
    const run = lessonWrites.then(async () => {
      const task = await officeTasks.get(taskId)
      // The tag names the repo the task worked on, so a lesson reads as "about this project" or "general".
      const repoName =
        task?.repoId === undefined ? undefined : availableRepos().find((repo) => repo.id === task.repoId)?.name
      const date = new Date(io.now()).toISOString().slice(0, 10)
      const lines = lessons.map((lesson) => `${date} [${repoName ?? 'general'}] ${lesson}`)
      const path = await lessonsPath()
      const text = appendLessons(await io.readFile(path), lines, LESSONS_MAX)
      await io.mkdir(dirname(path))
      await io.writeFile(path, text)
    })
    lessonWrites = run.then(() => undefined, () => undefined)
    return run
  }

  // ---- D104: the phone answers page --------------------------------------------------------------------------------
  let remote: OfficeRemote | null = null
  /** The port the page listens on; 0 = not running (view().enabled stays the truth after a failed start). */
  let remotePort = 0

  /** The link's token: read from office/remote.json, made and kept there when it is missing or broken. */
  const readRemoteToken = (): string => {
    let text: string | null = null
    try {
      text = io.readFileSync(remotePath)
    } catch (error) {
      deps.onError('office phone token', error)
    }
    if (text !== null) {
      try {
        const parsed: unknown = JSON.parse(text)
        if (isRecord(parsed) && typeof parsed.token === 'string' && parsed.token.trim().length >= REMOTE_TOKEN_MIN) {
          return parsed.token.trim()
        }
      } catch {
        // Broken JSON is treated like a missing token: the new one below keeps the page working.
      }
    }
    const token = newRemoteToken(io.randomBytes)
    try {
      io.mkdirSync(officeDir)
      io.writeFileSync(remotePath, `${JSON.stringify({ token }, null, 2)}\n`)
    } catch (error) {
      // The page still works for this run; the next start makes a token again.
      deps.onError('office phone token', error)
    }
    return token
  }

  const officeRemote = (): OfficeRemote => {
    if (remote === null) {
      remote = createOfficeRemote({
        listOpen: async () => (await questionHub.list()).filter((question) => question.status === 'open'),
        answer: applyAnswers,
        taskTitle: (taskId) => knownTasks.find((task) => task.id === taskId)?.title,
        token: readRemoteToken(),
        addresses: io.lanAddresses,
        createServer: io.createRemoteServer,
        onError: (message) => reportError('Phone answers', message)
      })
    }
    return remote
  }

  const remoteView = (): OfficeRemoteView => (remote === null ? { enabled: false, urls: [] } : remote.view())

  /** The page follows the settings: start on its port, restart for a new port, stop when it is switched off. */
  const reconcileRemote = async (): Promise<void> => {
    const wanted = readSettings().remoteAnswers
    if (!wanted.enabled) {
      remotePort = 0
      if (remote !== null) await remote.stop()
      return
    }
    const current = officeRemote()
    if (remotePort === wanted.port && current.view().enabled) return
    await current.stop()
    try {
      await current.start(wanted.port)
      remotePort = wanted.port
    } catch {
      // officeRemote already reported it through its onError (one banner line, not two).
      remotePort = 0
    }
  }

  /**
   * D103: "Tech Lead decides". Every active adviser (except the Tech Lead itself) is a possible consult, with the
   * keywords that point at it; the workflow's intake list is only the "always consult" set, which is empty by default.
   */
  const promptContextFor = (task: OfficeTask): OfficeTaskPromptContext => {
    const settings = readSettings()
    const active = activeAdvisorRoles(settings)
    const named = (role: OfficeAdvisorRole): OfficeTaskAdviser => ({ role, title: template(role).title })
    const adviser = (role: OfficeAdvisorRole): OfficeTaskAdviserHint => {
      const roleTemplate = template(role)
      const keywords = settings.workflow.routing.filter((rule) => rule.role === role).flatMap((rule) => rule.keywords)
      return { role, title: roleTemplate.title, summary: roleTemplate.summary, keywords }
    }
    const advisers = active.filter((role) => role !== 'techlead').map(adviser)
    const alwaysConsult = settings.workflow.intake.filter((role) => active.includes(role)).map(named)
    const testerActive = active.includes('tester')
    const reviewerRole = settings.workflow.reviewer
    const reviewer = reviewerRole !== '' && active.includes(reviewerRole) ? named(reviewerRole) : undefined
    const repo = task.repoId === undefined ? undefined : officeRepos().find((candidate) => candidate.id === task.repoId)
    return {
      advisers,
      alwaysConsult,
      // A switched-off Tester cannot pass anything, so its gate is off with it (same rule as the Office tools).
      testBeforeDone: settings.workflow.testBeforeDone && testerActive,
      testerActive,
      ...(reviewer !== undefined ? { reviewer } : {}),
      ...(repo !== undefined ? { repo } : {}),
      // D104: the newest lessons only, so the brief stays a message and not a history.
      lessons: readLessons().slice(-LESSONS_IN_BRIEF),
      approvePlan: settings.workflow.approvePlan
    }
  }

  /** The one path for "send a task to the team": the IPC handler and OfficeWiring.submitTask both use it. */
  const submitTask = (input: OfficeSubmitTaskInput): Promise<OfficeSnapshot> => {
    const repoId = input.repoId?.trim()
    const wanted = repoId !== undefined && repoId.length > 0 ? repoId : undefined
    // Checked before the task exists: a task pointing at a repo the office does not have would mislead the Tech Lead.
    if (wanted !== undefined && !officeRepos().some((repo) => repo.id === wanted)) {
      return Promise.reject(new Error('That repository is not one of the office repos.'))
    }
    return submitTaskToTechLead(
      {
        ensureAdvisors: () => service.ensureAllAdvisors(),
        tasks: officeTasks,
        findTechLead: () => sessionsApi.findAdvisor('techlead')?.id,
        brief: (task) => buildTechLeadTaskPrompt(task, promptContextFor(task)),
        sendStep,
        snapshot: () => buildSnapshot()
      },
      { title: input.title, description: input.description, ...(wanted !== undefined ? { repoId: wanted } : {}) }
    )
  }

  // ---- the tools the Office sessions call ------------------------------------------------------------------------
  /**
   * D104: asks to one adviser run one at a time (a second question would land in the same turn), so two askers can
   * never read each other's answer. The in-flight pairs also stop a deadlock: a role that is itself waiting on the
   * caller is asked back only to be refused.
   */
  const askChains = new Map<OfficeAdvisorRole, Promise<unknown>>()
  const asksInFlight: { readonly from: OfficeRole; readonly to: OfficeAdvisorRole }[] = []

  const askRole = (role: OfficeAdvisorRole, from: OfficeRole, question: string): Promise<string> => {
    if (asksInFlight.some((ask) => ask.from === role && ask.to === from)) {
      return Promise.reject(new Error(`${role} is waiting for your answer; answer it without asking it back.`))
    }
    const inFlight = { from, to: role }
    asksInFlight.push(inFlight)
    const run = (askChains.get(role) ?? Promise.resolve()).then(async (): Promise<string> => {
      try {
        const session = await service.ensureAdvisor(role)
        const typed = await deps.runJarvisTool('send_prompt', {
          session: session.id,
          text: `[Office] ${template(from).title} asks: ${question}\n\nAnswer concisely.`,
          when: 'auto'
        })
        // A refused prompt (e.g. the folder-trust question) must fail now, not after waiting minutes for no answer.
        assertPromptTyped(session.name, typed)
        const waited = await deps.runJarvisTool('wait_for_session', {
          session: session.id,
          timeout_seconds: ASK_TIMEOUT_SECONDS
        })
        // D104: the waiter says "still working" when it gave up; the adviser's PREVIOUS answer must never pass for one.
        if (/still working/i.test(waited)) {
          throw new Error(`the adviser did not finish within ${ASK_TIMEOUT_SECONDS} s`)
        }
        const answer = await deps.runJarvisTool('get_last_answer', { session: session.id })
        if (answer.trim() === '') throw new Error('the adviser gave no answer')
        return answer
      } catch (error) {
        throw new Error(`Office could not get an answer from ${role}: ${errorMessage(error)}`)
      }
    })
    askChains.set(role, run.then(() => undefined, () => undefined))
    return run.finally(() => {
      const index = asksInFlight.indexOf(inFlight)
      if (index >= 0) asksInFlight.splice(index, 1)
    })
  }

  const toolDeps: OfficeToolDeps = {
    tasks: officeTasks,
    questions: questionHub,
    template,
    advisorRoles,
    askRole,
    approvePlan: () => readSettings().workflow.approvePlan,
    notifyPlan: (taskId) => {
      const task = knownTasks.find((candidate) => candidate.id === taskId)
      deps.notify('Office: plan to approve', task?.title ?? taskId)
      deps.playSound('office-question')
    },
    saveLessons,
    createDeveloper: async (input) => {
      const created = await service.createDeveloper(input)
      return { sessionId: created.id, name: created.name }
    },
    listDevelopers: () => sessionsApi.developers(),
    sendPrompt: async (sessionId, text) => {
      const result = await deps.runJarvisTool('send_prompt', { session: sessionId, text, when: 'auto' })
      assertPromptTyped(sessionNameOf(sessionId), result)
    },
    findDeveloper: (nameOrId) => findDeveloper(sessionsApi.developers(), nameOrId),
    techLeadSession: () => sessionsApi.findAdvisor('techlead')?.id,
    // The Office tools are called from inside a model's turn; a log line has nowhere useful to go yet.
    log: () => {},
    sendStep,
    saveReport,
    repos: officeRepos,
    // A reviewer the workflow switched off cannot review: treat it as none, like a role that no longer exists.
    reviewer: () => {
      const role = readSettings().workflow.reviewer
      return role !== '' && advisorRoles().includes(role) ? role : ''
    },
    // D103: a switched-off Tester cannot pass anything, so its gate is off with it.
    testBeforeDone: () => readSettings().workflow.testBeforeDone && advisorRoles().includes('tester'),
    developerFolder: (sessionId) => deps.store.get().sessions.find((session) => session.id === sessionId)?.cwd,
    ensureTester: async () => {
      const tester = await service.ensureAdvisor('tester')
      return { sessionId: tester.id, name: tester.name }
    }
  }

  const host = createOfficeMcpHost({
    userDataDir: deps.userDataDir,
    join: io.join,
    newToken: io.newToken,
    writeFileSync: io.writeFileSync,
    mkdirSync: io.mkdirSync,
    startServer: io.startServer,
    toolsFor: (caller) => createOfficeTools(caller, toolDeps),
    renderTemplatePrompt: (role) => {
      const roleTemplate = template(role)
      return renderPrompt(roleTemplate, knowledgeHub.hubPath(roleTemplate.hubFolder))
    },
    templateFor,
    launchOptionsFor,
    onError: (message) => reportError('Office MCP server', message)
  })

  // ---- D102: answers, task actions, developers, repos -------------------------------------------------------------
  /**
   * Puts a held task back where it was before the questions, and its parent too once nothing else waits on the parent.
   * A task that is not on hold is left alone (its state was changed by someone else in the meantime).
   */
  const releaseTask = async (
    task: OfficeTask,
    questions: readonly OfficeQuestion[],
    note = 'All questions answered'
  ): Promise<OfficeTask> => {
    if (task.status !== 'pending-question') return task
    const released = await officeTasks.update(task.id, {
      status: task.heldFrom ?? 'in-progress',
      heldFrom: null,
      note
    })
    if (task.parentId === undefined) return released

    const parent = await officeTasks.get(task.parentId)
    if (parent === undefined || parent.status !== 'pending-question') return released
    if (openQuestionsForTask(questions, parent).length > 0) return released
    // A sibling still waiting for the person keeps the parent on hold: the person's task is not done being blocked.
    const tasks = await officeTasks.list()
    const siblingOpen = tasks.some(
      (candidate) => candidate.parentId === parent.id && openQuestionsForTask(questions, candidate).length > 0
    )
    if (siblingOpen) return released
    await officeTasks.update(parent.id, {
      status: parent.heldFrom ?? 'in-progress',
      heldFrom: null,
      note
    })
    return released
  }

  /** One message, every answer of the task, so the Tech Lead can continue without reading the hub itself. */
  const tellTechLeadAnswers = async (task: OfficeTask, questions: readonly OfficeQuestion[]): Promise<void> => {
    const techLead = sessionsApi.findAdvisor('techlead')?.id
    if (techLead === undefined) return
    const text = buildAnswersMessage(task, answeredQuestionsForTask(questions, task))
    try {
      await sendStep(task.id, techLead, 'Answers to the Tech Lead', text)
    } catch (error) {
      // The answers are saved: a Tech Lead that cannot be reached is reported and noted, never thrown at the person.
      reportError('office answers notification', error)
      try {
        await officeTasks.update(task.id, { note: `Could not tell the Tech Lead the answers: ${errorMessage(error)}` })
      } catch (noteError) {
        deps.onError('office answers note', noteError)
      }
    }
  }

  /**
   * D102: saves the answers, then releases each task that has no open question left and tells the Tech Lead once per
   * task. A task with even one open question stays on hold and nothing is sent for it.
   */
  const applyAnswers = async (answers: readonly OfficeAnswerInput[]): Promise<void> => {
    const answered = await questionHub.answerMany(answers)
    const questions = await questionHub.list()
    for (const taskId of [...new Set(answered.map((question) => question.task))]) {
      const task = await officeTasks.get(taskId)
      if (task === undefined) continue
      if (openQuestionsForTask(questions, task).length > 0) continue
      const released = await releaseTask(task, questions)
      await tellTechLeadAnswers(released, questions)
    }
  }

  /** Retry re-sends the task's last step to the same session, after waking it if the app restarted since. */
  const retryTask = async (task: OfficeTask): Promise<void> => {
    const step = task.lastStep
    if (step === undefined) throw new Error('Nothing to retry yet for this task.')
    if (task.status === 'pending-question') {
      throw new Error(`Task ${task.id} is waiting for the real person's answers; retry it once they have answered.`)
    }
    if (task.status === 'done' || task.status === 'cancelled') {
      throw new Error(`Task ${task.id} is ${task.status}; there is nothing to retry.`)
    }
    sessionsApi.revive(step.sessionId)
    await sendStep(task.id, step.sessionId, step.label, `[Office] Retry of the last step: ${step.prompt}`)
    // sendStep records what it typed; keep the original step so a second Retry resends the step, not its retry.
    await officeTasks.update(task.id, { lastStep: step })
  }

  /** A nudge asks the developer who owns the work how far it is; otherwise the Tech Lead, who can unblock anything. */
  const nudgeTask = async (task: OfficeTask): Promise<void> => {
    const developer =
      task.developerSession !== undefined && DEVELOPER_OWNED_STATUSES.includes(task.status)
        ? task.developerSession
        : undefined
    if (developer !== undefined) {
      await sendStep(
        task.id,
        developer,
        'Nudge',
        `[Office] Status check on task ${task.id}: report where you are with office_report and continue.`
      )
      return
    }
    const techLead = sessionsApi.findAdvisor('techlead')?.id
    if (techLead === undefined) throw new Error('There is no one to nudge for this task yet.')
    await sendStep(
      task.id,
      techLead,
      'Nudge',
      `[Office] Status check on task ${task.id} (${task.status}): continue it or tell me what blocks it.`
    )
  }

  /** Cancel ends the task in the store first; telling the people working on it is best effort. */
  const cancelTask = async (task: OfficeTask): Promise<void> => {
    const cancelled = await officeTasks.update(task.id, { status: 'cancelled', note: 'Cancelled by the user' })

    // D104: the questions of the task and of its sub-tasks asked about work nobody will do now; leaving them open
    // would keep the person answering questions for a cancelled task.
    const tasks = await officeTasks.list()
    const questionTasks = [cancelled, ...tasks.filter((candidate) => candidate.parentId === cancelled.id)]
    for (const questionTask of questionTasks) {
      try {
        await questionHub.withdrawForTask(questionTask.id, 'Withdrawn: the task was cancelled')
      } catch (error) {
        deps.onError('office cancel questions', error)
      }
    }

    const notices: { readonly sessionId: string; readonly text: string }[] = []
    if (cancelled.developerSession !== undefined) {
      // D104: Esc interrupts the developer's running turn, so it stops working before it reads the notice.
      try {
        await deps.runJarvisTool('press_keys', { session: cancelled.developerSession, keys: ['esc'] })
      } catch (error) {
        deps.onError('office cancel stop', error)
      }
      notices.push({
        sessionId: cancelled.developerSession,
        text: `[Office] Task ${cancelled.id} was cancelled by the user. Stop working on it.`
      })
    }
    const techLead = sessionsApi.findAdvisor('techlead')?.id
    if (techLead !== undefined) {
      notices.push({ sessionId: techLead, text: `[Office] Task ${cancelled.id} was cancelled by the user.` })
    }
    for (const notice of notices) {
      try {
        const result = await deps.runJarvisTool('send_prompt', { session: notice.sessionId, text: notice.text, when: 'auto' })
        assertPromptTyped(sessionNameOf(notice.sessionId), result)
      } catch (error) {
        reportError('office cancel notice', error)
      }
    }
  }

  /** D104: a cancelled task goes back to planning and the Tech Lead gets the brief (or the sub-task) again. */
  const reopenTask = async (task: OfficeTask): Promise<void> => {
    if (task.status !== 'cancelled') {
      throw new Error(`Task ${task.id} is ${task.status}; only a cancelled task can be reopened.`)
    }
    const techLead = sessionsApi.findAdvisor('techlead')?.id
    if (techLead === undefined) throw new Error('The Tech Lead session could not be started.')
    const reopened = await officeTasks.update(task.id, {
      reopen: true,
      status: 'planning',
      note: 'Reopened by the user'
    })
    if (reopened.origin === 'user') {
      await sendStep(
        reopened.id,
        techLead,
        'Brief to the Tech Lead (reopened)',
        `[Office] The user reopened task ${reopened.id}.\n\n${buildTechLeadTaskPrompt(reopened, promptContextFor(reopened))}`
      )
      return
    }
    await sendStep(
      reopened.id,
      techLead,
      'Brief to the Tech Lead (reopened)',
      `[Office] The user reopened task ${reopened.id} (${reopened.title}); plan it again.`
    )
  }

  /** D104: ends a hold without answers: the open questions are withdrawn and the Tech Lead decides by itself. */
  const releaseHold = async (task: OfficeTask): Promise<void> => {
    if (task.status !== 'pending-question') {
      throw new Error(`Task ${task.id} is ${task.status}; only a task on hold can be released.`)
    }
    const tasks = await officeTasks.list()
    const children = tasks.filter((candidate) => candidate.parentId === task.id)
    const withdrawn: OfficeQuestion[] = []
    for (const questionTask of [task, ...children]) {
      withdrawn.push(
        ...(await questionHub.withdrawForTask(
          questionTask.id,
          'Withdrawn: the person released the hold without answering'
        ))
      )
    }

    // The hub was just written: re-read it, so the parent's release sees the withdrawals of its siblings.
    const questions = await questionHub.list()
    const released = await releaseTask(task, questions, 'Hold released by the user')

    const techLead = sessionsApi.findAdvisor('techlead')?.id
    if (techLead === undefined) return
    const questionLines = withdrawn.map((question) => `- ${question.text}`).join('\n')
    await sendStep(
      released.id,
      techLead,
      'Hold released',
      [
        `[Office] The person released the hold on task ${released.id} without answering:`,
        ...(questionLines.length > 0 ? [questionLines] : []),
        '',
        'Decide with your best assumption, say which assumption in the task notes and the report, and continue.'
      ].join('\n')
    )
  }

  /** D104: the person approves a waiting plan; the Tech Lead may now create and assign the developers. */
  const approvePlanTask = async (task: OfficeTask): Promise<void> => {
    const plan = task.plan
    if (plan === undefined || plan.status !== 'waiting') {
      throw new Error(`Task ${task.id} has no plan waiting for approval.`)
    }
    const techLead = sessionsApi.findAdvisor('techlead')?.id
    if (techLead === undefined) throw new Error('The Tech Lead session could not be started.')
    await officeTasks.update(task.id, { plan: { ...plan, status: 'approved' }, note: 'Plan approved by the user' })
    await sendStep(
      task.id,
      techLead,
      'Plan approved',
      `[Office] The person approved your plan for task ${task.id}. Continue: create and assign the developers.`
    )
  }

  /** D104: the person asks for changes; the Tech Lead revises the plan and submits it again. */
  const requestPlanChanges = async (taskId: string, text: string): Promise<void> => {
    const task = await officeTasks.get(taskId)
    if (task === undefined) throw new Error(`No task with id ${taskId}.`)
    const plan = task.plan
    if (plan === undefined || plan.status !== 'waiting') {
      throw new Error(`Task ${task.id} has no plan waiting for approval.`)
    }
    const techLead = sessionsApi.findAdvisor('techlead')?.id
    if (techLead === undefined) throw new Error('The Tech Lead session could not be started.')
    await officeTasks.update(task.id, {
      plan: { ...plan, status: 'changes-requested', feedback: text },
      note: 'Plan changes requested'
    })
    await sendStep(
      task.id,
      techLead,
      'Plan changes',
      `[Office] The person asks for changes to your plan for task ${task.id}:\n${text}\n\nRevise the plan and send it again with office_submit_plan.`
    )
  }

  /** D104: merges the developer's branch into its base from the task card and records what happened. */
  const landTask = async (task: OfficeTask): Promise<void> => {
    const session =
      task.developerSession === undefined
        ? undefined
        : deps.store.get().sessions.find((candidate) => candidate.id === task.developerSession)
    const worktreeId = session?.worktreeId
    if (worktreeId === undefined) throw new Error('This task has no developer worktree to merge.')
    if (task.status !== 'review' && task.status !== 'done') {
      throw new Error(`Task ${task.id} is ${task.status}; only work in review or done can be landed.`)
    }
    if (task.landed !== undefined) throw new Error(`Task ${task.id} was already landed: ${task.landed.message}`)

    let result: MergeResult
    try {
      result = await deps.mergeWorktree(worktreeId)
    } catch (error) {
      // The merge itself failed (a dirty worktree, a git refusal): keep the reason on the task for the next reader.
      await officeTasks.update(task.id, { note: `Land failed: ${errorMessage(error)}` })
      throw error
    }
    if (result.merged) {
      await officeTasks.update(task.id, {
        landed: { at: io.now(), message: result.message },
        note: `Landed: ${result.message}`
      })
      return
    }
    const conflicts = result.conflicts ?? []
    const failure = conflicts.length > 0 ? `${result.message} Conflicts: ${conflicts.join(', ')}` : result.message
    await officeTasks.update(task.id, { note: `Land failed: ${failure}` })
    throw new Error(failure)
  }

  const taskAction = async (taskId: string, action: OfficeTaskAction): Promise<void> => {
    const task = await officeTasks.get(taskId)
    if (task === undefined) throw new Error(`No task with id ${taskId}.`)
    if (action === 'retry') return retryTask(task)
    if (action === 'nudge') {
      await nudgeTask(task)
      // A nudge is not a step of the work: Retry must still resend the real last step (brief, assignment, answers).
      if (task.lastStep !== undefined) await officeTasks.update(task.id, { lastStep: task.lastStep })
      return
    }
    if (action === 'reopen') return reopenTask(task)
    if (action === 'release') return releaseHold(task)
    if (action === 'approve-plan') return approvePlanTask(task)
    if (action === 'land') return landTask(task)
    return cancelTask(task)
  }

  /** D102: one developer's model and instructions; null (or an empty config) removes the override. */
  const setDeveloperConfig = async (sessionId: string, config: OfficeDeveloperConfig | null): Promise<void> => {
    const session = deps.store.get().sessions.find((candidate) => candidate.id === sessionId)
    if (session === undefined || session.officeRole !== 'developer') {
      throw new Error('Only an Office developer has settings of its own.')
    }
    const developers = new Map(readDeveloperConfigs())
    if (config === null || (config.model.trim() === '' && config.extraInstructions.trim() === '')) {
      developers.delete(sessionId)
    } else {
      developers.set(sessionId, {
        model: config.model.trim(),
        extraInstructions: config.extraInstructions.trim()
      })
    }
    await writeDeveloperConfigs(developers)
    // A running session was launched with the old prompt and model: restart it so the change applies now. The config
    // stays saved when the restart fails; the next start uses it.
    if (deps.getRuntime(sessionId)?.run === 'running') {
      try {
        await deps.controller.restartSession(sessionId)
      } catch (error) {
        deps.onError('office developer restart', error)
      }
    }
  }

  /** D102: adds the repo to SessionDeck's list (Code mode sees it too) and then to the office repos. */
  const addRepo = async (folder: string): Promise<void> => {
    const repo = await deps.addRepo(folder)
    const settings = readSettings()
    if (settings.repoIds.includes(repo.id)) return
    const repoIds = [...settings.repoIds, repo.id].slice(-OFFICE_REPOS_MAX)
    await settingsStore.write({ ...settings, repoIds })
  }

  /** D102: removes it from the office list only; its worktrees, sessions and files stay in Code mode. */
  const removeRepo = async (repoId: string): Promise<void> => {
    const settings = readSettings()
    if (!settings.repoIds.includes(repoId)) return
    await settingsStore.write({ ...settings, repoIds: settings.repoIds.filter((id) => id !== repoId) })
  }

  // ---- D103: knowledge builds (Jarvis scans one folder into every adviser's hub) -----------------------------------
  /** A build scans a real folder, named by a full path; anything else would send Jarvis to a folder we cannot vouch for. */
  const checkedBuildFolder = async (raw: string): Promise<string> => {
    const folder = raw.trim()
    if (!isAbsolute(folder) || !(await io.exists(folder))) throw new Error(`The folder ${folder} does not exist.`)
    return folder
  }

  /** One role's knowledge destination: every active adviser, and the Developer (its hub holds the coding conventions). */
  const knowledgeTargetFor = async (role: OfficeRole): Promise<KnowledgeTarget> => {
    const roleTemplate = template(role)
    return {
      role,
      title: roleTemplate.title,
      summary: roleTemplate.summary,
      hubPath: await knowledgeHub.ensure(roleTemplate.hubFolder)
    }
  }

  /**
   * D103: what Jarvis's office_build_knowledge calls. Every active adviser plus the Developer gets a hub: the notes are
   * written for each role's own questions, so each role starts from what it needs.
   */
  const startKnowledgeBuild = async (rawFolder: string): Promise<string> => {
    const folder = await checkedBuildFolder(rawFolder)
    const targets: KnowledgeTarget[] = []
    for (const role of advisorRoles()) targets.push(await knowledgeTargetFor(role))
    targets.push(await knowledgeTargetFor('developer'))
    // Marked building only once every hub exists: a failed hub must not leave a build on the screen that never ran.
    await knowledgeStore.start(folder)
    return buildKnowledgeInstruction({ folder, targets })
  }

  /** D103: what Jarvis's office_knowledge_done calls; the notice names the folder so the person knows what is ready. */
  const finishKnowledgeBuild = async (rawFolder: string, summary: string): Promise<string> => {
    const recorded = await knowledgeStore.finish(rawFolder, summary)
    deps.notify('Office: knowledge ready', basename(recorded.folder))
    return 'Recorded. The advisers will read the new notes from their INDEX.md.'
  }

  /**
   * D103: the Build knowledge button and IPC. It only asks Jarvis to run the build: office_build_knowledge marks the
   * folder building when Jarvis starts, so a request that never reaches Jarvis leaves no false "building" on screen.
   */
  const askJarvisToBuildKnowledge = async (folder: string): Promise<void> => {
    const entries = await knowledgeStore.list()
    if (entries.some((entry) => entry.status === 'building' && sameFolder(entry.folder, folder))) {
      throw new Error('Jarvis is already building the knowledge for this folder.')
    }
    const checked = await checkedBuildFolder(folder)
    try {
      await deps.askJarvis(
        `Build the Office knowledge from ${checked}: call office_build_knowledge with that folder and follow its instructions, then call office_knowledge_done.`
      )
    } catch (error) {
      throw new Error(`Could not reach Jarvis: ${errorMessage(error)}`)
    }
  }

  const knowledgeApi: OfficeKnowledgeApi = {
    startBuild: (folder) => startKnowledgeBuild(folder),
    finishBuild: (folder, summary) => finishKnowledgeBuild(folder, summary)
  }

  // ---- lifecycle -------------------------------------------------------------------------------------------------
  return {
    async start(): Promise<void> {
      try {
        await io.mkdir(officeDir)
        await io.mkdir(workspaceDir)
        await io.mkdir(defaultHubRoot)
        await host.start()
        // Seed the caches so a change can be told apart from what was already there when the app opened.
        try {
          knownTasks = await officeTasks.list()
        } catch (error) {
          deps.onError('office tasks', error)
        }
        try {
          const questions = await questionHub.list()
          knownOpenQuestionIds = new Set(questions.filter((question) => question.status === 'open').map((question) => question.id))
        } catch (error) {
          deps.onError('office question hub', error)
        }
        // D104: a person who left the phone page on expects it back after a restart.
        await reconcileRemote()
        if (unsubscribe === null) unsubscribe = deps.store.subscribe(() => schedulePush())
      } catch (error) {
        // Office is an extra mode: a folder that cannot be made must never stop the app from opening.
        deps.onError('office start', error)
      }
    },

    launchExtrasFor(session: Session): LaunchExtras {
      // Only Claude sessions can take the Office MCP config; an OpenCode session with a role (a leftover) starts plain.
      if (session.officeRole === undefined) return {}
      if ((session.agent ?? 'claude') !== 'claude') return {}
      const claudeArgs = host.launchArgsFor({ id: session.id, role: session.officeRole })
      // D104: an empty list means the host never started, so the session would run with none of the Office tools:
      // it would look like an office session and silently not be one.
      if (claudeArgs.length === 0) {
        reportError(
          'Office MCP server',
          `${session.name} started without the Office tools: the Office MCP server is not running.`
        )
      }
      return { claudeArgs }
    },

    registerIpc(): void {
      // Loaded lazily so importing this module (tests, tooling) needs no Electron.
      void import('electron')
        .then(({ ipcMain }) => {
          const fail = (error: unknown): never => {
            throw plainError(error)
          }
          ipcMain.handle(IPC.officeState, async (): Promise<OfficeSnapshot> => {
            asked = true
            try {
              return await buildSnapshot()
            } catch (error) {
              return fail(error)
            }
          })
          ipcMain.handle(IPC.officeStartAdvisors, async (): Promise<OfficeSnapshot> => {
            asked = true
            try {
              await service.ensureAllAdvisors()
              return await buildSnapshot()
            } catch (error) {
              return fail(error)
            }
          })
          ipcMain.handle(
            IPC.officeCreateDeveloper,
            async (_event, rawName: unknown, rawWorktreeId: unknown, rawRepoId: unknown): Promise<OfficeSnapshot> => {
              asked = true
              try {
                const name = assertNonEmptyString(rawName, 'developer name', 60)
                const worktreeId =
                  rawWorktreeId === null || rawWorktreeId === undefined
                    ? undefined
                    : assertNonEmptyString(rawWorktreeId, 'worktree id')
                const repoId =
                  rawRepoId === null || rawRepoId === undefined ? undefined : assertNonEmptyString(rawRepoId, 'repo id')
                if (repoId !== undefined && !officeRepos().some((repo) => repo.id === repoId)) {
                  throw new Error('That repository is not one of the office repos.')
                }
                await service.createDeveloper({
                  name,
                  ...(worktreeId !== undefined ? { worktreeId } : {}),
                  ...(repoId !== undefined ? { repoId } : {})
                })
                return await buildSnapshot()
              } catch (error) {
                return fail(error)
              }
            }
          )
          ipcMain.handle(
            IPC.officeAnswerQuestion,
            async (_event, rawId: unknown, rawAnswer: unknown): Promise<OfficeSnapshot> => {
              asked = true
              try {
                const questionId = assertNonEmptyString(rawId, 'question id')
                const text = assertNonEmptyString(rawAnswer, 'answer', 4000)
                // The old one-answer channel is the same path as one structured answer: it releases a hold the same way.
                await applyAnswers([{ questionId, selected: [], text }])
                return await buildSnapshot()
              } catch (error) {
                return fail(error)
              }
            }
          )
          ipcMain.handle(IPC.officeAnswerQuestions, async (_event, raw: unknown): Promise<OfficeSnapshot> => {
            asked = true
            try {
              await applyAnswers(asAnswerInputs(raw))
              return await buildSnapshot()
            } catch (error) {
              return fail(error)
            }
          })
          ipcMain.handle(
            IPC.officeSubmitTask,
            async (_event, rawTitle: unknown, rawDescription: unknown, rawRepoId: unknown): Promise<OfficeSnapshot> => {
              asked = true
              try {
                const title = assertNonEmptyString(rawTitle, 'task title', 120)
                const description = assertNonEmptyString(rawDescription, 'task description', 8000)
                const repoId =
                  rawRepoId === null || rawRepoId === undefined ? undefined : assertNonEmptyString(rawRepoId, 'repo id')
                return await submitTask({ title, description, ...(repoId !== undefined ? { repoId } : {}) })
              } catch (error) {
                return fail(error)
              }
            }
          )
          ipcMain.handle(IPC.officeSetSettings, async (_event, raw: unknown): Promise<OfficeSnapshot> => {
            asked = true
            try {
              await settingsStore.write(validateOfficeSettings(raw))
              // D104: the phone page follows its own switch, so a save applies without an app restart.
              await reconcileRemote()
              return await buildSnapshot()
            } catch (error) {
              return fail(error)
            }
          })
          ipcMain.handle(
            IPC.officeTaskAction,
            async (_event, rawTaskId: unknown, rawAction: unknown): Promise<OfficeSnapshot> => {
              asked = true
              try {
                const taskId = assertNonEmptyString(rawTaskId, 'task id')
                await taskAction(taskId, asTaskAction(rawAction))
                return await buildSnapshot()
              } catch (error) {
                return fail(error)
              }
            }
          )
          ipcMain.handle(
            IPC.officePlanFeedback,
            async (_event, rawTaskId: unknown, rawText: unknown): Promise<OfficeSnapshot> => {
              asked = true
              try {
                const taskId = assertNonEmptyString(rawTaskId, 'task id')
                // Trimmed before the rule, so a field of spaces is refused as empty instead of sent as a feedback.
                const text = assertNonEmptyString(
                  typeof rawText === 'string' ? rawText.trim() : rawText,
                  'plan feedback',
                  4000
                )
                await requestPlanChanges(taskId, text)
                return await buildSnapshot()
              } catch (error) {
                return fail(error)
              }
            }
          )
          ipcMain.handle(IPC.officeDismissErrors, async (): Promise<OfficeSnapshot> => {
            asked = true
            try {
              errors = []
              return await buildSnapshot()
            } catch (error) {
              return fail(error)
            }
          })
          ipcMain.handle(IPC.officeReadReport, async (_event, rawTaskId: unknown): Promise<string> => {
            asked = true
            try {
              return await readReport(assertNonEmptyString(rawTaskId, 'task id'))
            } catch (error) {
              return fail(error)
            }
          })
          ipcMain.handle(
            IPC.officeSetDeveloperConfig,
            async (_event, rawSessionId: unknown, rawConfig: unknown): Promise<OfficeSnapshot> => {
              asked = true
              try {
                const sessionId = assertNonEmptyString(rawSessionId, 'session id')
                const config = rawConfig === null ? null : validateDeveloperConfig(rawConfig)
                await setDeveloperConfig(sessionId, config)
                return await buildSnapshot()
              } catch (error) {
                return fail(error)
              }
            }
          )
          ipcMain.handle(IPC.officeAddRepo, async (_event, rawFolder: unknown): Promise<OfficeSnapshot> => {
            asked = true
            try {
              await addRepo(assertNonEmptyString(rawFolder, 'folder', MAX_PATH_LENGTH))
              return await buildSnapshot()
            } catch (error) {
              return fail(error)
            }
          })
          ipcMain.handle(IPC.officeRemoveRepo, async (_event, rawRepoId: unknown): Promise<OfficeSnapshot> => {
            asked = true
            try {
              await removeRepo(assertNonEmptyString(rawRepoId, 'repo id'))
              return await buildSnapshot()
            } catch (error) {
              return fail(error)
            }
          })
          ipcMain.handle(IPC.officeBuildKnowledge, async (_event, rawFolder: unknown): Promise<OfficeSnapshot> => {
            asked = true
            try {
              // Trim before the rule so a field of spaces is refused as empty rather than sent as a folder name.
              const folder = assertNonEmptyString(
                typeof rawFolder === 'string' ? rawFolder.trim() : rawFolder,
                'folder',
                KNOWLEDGE_FOLDER_MAX
              )
              await askJarvisToBuildKnowledge(folder)
              return await buildSnapshot()
            } catch (error) {
              return fail(error)
            }
          })
        })
        .catch((error: unknown) => deps.onError('office IPC', error))
    },

    snapshot(): Promise<OfficeSnapshot> {
      asked = true
      return buildSnapshot()
    },

    submitTask(input: OfficeSubmitTaskInput): Promise<OfficeSnapshot> {
      // A submit is a change the person caused; mark asked so the task store's change push reaches the window.
      asked = true
      return submitTask(input)
    },

    // D103: Jarvis builds every adviser's knowledge hub from a folder (office_knowledge.ts holds the rules).
    knowledge: knowledgeApi,

    async stop(): Promise<void> {
      if (unsubscribe !== null) {
        unsubscribe()
        unsubscribe = null
      }
      if (pushTimer !== null) {
        io.clearTimeout(pushTimer)
        pushTimer = null
      }
      if (remote !== null) {
        await remote.stop()
        remotePort = 0
      }
      await host.stop()
    }
  }
}
