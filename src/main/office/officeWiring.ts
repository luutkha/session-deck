// Office mode (D101): the one place where the Office pieces meet the real app. It owns the Office files under
// <userData>/office (settings, tasks, questions, hubs, the advisers' workspace), builds the knowledge/question hubs,
// the task store, the service, the shared MCP host and the Office tools, and pushes a snapshot to the window on every
// change. All IO/timers/ids come in through deps + OfficeWiringIo, so tests run on fakes and never touch Electron.
import { dirname } from 'node:path'
import type { OfficeAdvisorRole, OfficeRole, OfficeSettingsFile, OfficeSnapshot } from '../../shared/officeTypes'
import type { RuntimeState, Session } from '../../shared/types'
import { IPC } from '../../shared/ipc'
import { errorMessage } from '../../shared/guards'
import { renderPrompt, resolveTemplate } from '../../shared/officeTemplates'
import { assertNonEmptyString } from '../app/ipcValidation'
import type { LaunchExtras } from '../app/startOptions'
import type { SessionController } from '../app/sessionController'
import type { SessionStore } from '../store/SessionStore'
import { clip } from '../jarvis/toolArgs'
import { validateOfficeSettings } from './officeConfigFile'
import type { OfficeTask, OfficeTaskStore, OfficeToolDeps, OfficeSessionsApi } from './officeContract'
import { createKnowledgeHub } from './knowledgeHub'
import { createOfficeMcpHost } from './officeMcpHost'
import { createOfficeService } from './officeService'
import { activeTaskIdFor, buildOfficeSnapshot, officeStateText } from './officeSnapshot'
import { buildTechLeadTaskPrompt } from './officeTaskPrompt'
import { createOfficeTasks } from './officeTasks'
import { createOfficeTools } from './officeTools'
import { createQuestionHub } from './questionHub'
import { assertPromptTyped, createDefaultIo, createOfficeSettingsStore, findDeveloper, plainError, resolvedHubRoot, resolvedQuestionPath, type OfficeWiringIo } from './officeWiringLogic'

export { findDeveloper } from './officeWiringLogic'
export type { OfficeWiringIo } from './officeWiringLogic'

/** A session change pushes its snapshot at most this often; a busy launch storm must not flood the renderer. */
const SNAPSHOT_THROTTLE_MS = 300
/** Screenshot of the question text in the desktop notice. */
const NOTICE_TEXT_MAX = 120
/** One model answer must arrive well before this; the Jarvis wait tool then gives up with its own message. */
const ASK_TIMEOUT_SECONDS = 300

export interface OfficeWiringDeps {
  readonly userDataDir: string
  readonly store: SessionStore
  readonly controller: Pick<SessionController, 'createSession' | 'reopenSession' | 'wakeSession' | 'resumeInBackground'>
  readonly getRuntime: (id: string) => RuntimeState | undefined
  readonly runJarvisTool: (name: string, args: Readonly<Record<string, unknown>>) => Promise<string>
  readonly broadcast: (channel: string, ...args: unknown[]) => void
  readonly notify: (title: string, body: string) => void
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
  stop(): Promise<void>
}

export interface OfficeSubmitTaskInput {
  readonly title: string
  readonly description: string
}

/** What handing a task to the Tech Lead needs; injected so the body is testable without Electron or a real store. */
export interface OfficeSubmitTaskDeps {
  /** Starts (or revives) every adviser; the service reports its own failures, so this only has to resolve. */
  readonly ensureAdvisors: () => Promise<unknown>
  readonly tasks: Pick<OfficeTaskStore, 'create' | 'update'>
  /** The Tech Lead's main session id, if one exists after the advisers were ensured. */
  readonly findTechLead: () => string | undefined
  readonly sendPrompt: (sessionId: string, text: string) => Promise<void>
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
  const task = await deps.tasks.create({ title: input.title, description: input.description })
  const techLead = deps.findTechLead()
  if (techLead === undefined) throw new Error('The Tech Lead session could not be started.')
  await deps.tasks.update(task.id, { note: 'Sent to the Tech Lead' })
  try {
    await deps.sendPrompt(techLead, buildTechLeadTaskPrompt(task))
  } catch (error) {
    await deps.tasks.update(task.id, { note: `Could not reach the Tech Lead: ${errorMessage(error)}` })
    throw new Error(`Could not send the task to the Tech Lead: ${errorMessage(error)}`)
  }
  return deps.snapshot()
}

export function createOfficeWiring(deps: OfficeWiringDeps, overrides: Partial<OfficeWiringIo> = {}): OfficeWiring {
  const io: OfficeWiringIo = { ...createDefaultIo(deps.appVersion), ...overrides }
  const officeDir = io.join(deps.userDataDir, 'office')
  const tasksPath = io.join(officeDir, 'tasks.json')
  const questionsPath = io.join(officeDir, 'questions.json')
  const defaultHubRoot = io.join(officeDir, 'hubs')
  const workspaceDir = io.join(officeDir, 'workspace')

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
    return resolveTemplate(role, { hubRoot: settings.hubRoot, questionHubPath: settings.questionHubPath, templates: {} })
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

  async function buildSnapshot(): Promise<OfficeSnapshot> {
    const settings = readSettings()
    const tasks = await officeTasks.list()
    const questions = await questionHub.list()
    knownTasks = tasks
    return buildOfficeSnapshot({
      sessions: deps.store.get().sessions,
      runtimeOf: deps.getRuntime,
      tasks,
      questions,
      settings,
      resolvedHubRoot: resolvedHubRoot(settings, defaultHubRoot),
      resolvedQuestionHubPath: resolvedQuestionPath(settings, questionsPath),
      templateTitle: (role) => template(role).title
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

  const questionHub = createQuestionHub({
    getPath: () => resolvedQuestionPath(readSettings(), questionsPath),
    readFile: (path) => io.readFile(path),
    writeFile: (path, data) => io.writeFile(path, data),
    mkdirFor,
    now: io.now,
    newId: io.newId,
    onError: (message) => deps.onError('office question hub', message),
    onChange: (questions) => {
      // A raise cannot be wrapped (the tools own that call): a question id we did not see open is the new one.
      const open = questions.filter((question) => question.status === 'open')
      for (const question of open) {
        if (!knownOpenQuestionIds.has(question.id)) deps.notify('Office: question for you', clip(question.text, NOTICE_TEXT_MAX))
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

  const service = createOfficeService({
    getConfig: () => {
      const settings = readSettings()
      return { hubRoot: settings.hubRoot, questionHubPath: settings.questionHubPath, templates: {} }
    },
    template,
    ensureHub: (role) => knowledgeHub.ensure(template(role).hubFolder),
    sessions: sessionsApi,
    advisorCwd: () => workspaceDir,
    onError: (message) => deps.onError('office service', message)
  })

  /** send_prompt's refusal names the session itself; an id the store no longer knows must still read sensibly. */
  const sessionNameOf = (sessionId: string): string =>
    deps.store.get().sessions.find((session) => session.id === sessionId)?.name ?? sessionId

  /** The one path for "send a task to the team": the IPC handler and OfficeWiring.submitTask both use it. */
  const submitTask = (input: OfficeSubmitTaskInput): Promise<OfficeSnapshot> =>
    submitTaskToTechLead(
      {
        ensureAdvisors: () => service.ensureAllAdvisors(),
        tasks: officeTasks,
        findTechLead: () => sessionsApi.findAdvisor('techlead')?.id,
        sendPrompt: async (sessionId, text) => {
          const result = await deps.runJarvisTool('send_prompt', { session: sessionId, text, when: 'auto' })
          assertPromptTyped(sessionNameOf(sessionId), result)
        },
        snapshot: () => buildSnapshot()
      },
      input
    )

  // ---- the tools the Office sessions call ------------------------------------------------------------------------
  const toolDeps: OfficeToolDeps = {
    tasks: officeTasks,
    questions: questionHub,
    template,
    askRole: async (role, from, question) => {
      try {
        const session = await service.ensureAdvisor(role)
        await deps.runJarvisTool('send_prompt', {
          session: session.id,
          text: `[Office] ${template(from).title} asks: ${question}\n\nAnswer concisely.`,
          when: 'auto'
        })
        await deps.runJarvisTool('wait_for_session', { session: session.id, timeout_seconds: ASK_TIMEOUT_SECONDS })
        const answer = await deps.runJarvisTool('get_last_answer', { session: session.id })
        if (answer.trim() === '') throw new Error('the adviser gave no answer')
        return answer
      } catch (error) {
        throw new Error(`Office could not get an answer from ${role}: ${errorMessage(error)}`)
      }
    },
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
    log: () => {}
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
    model: () => readSettings().model,
    onError: (message) => deps.onError('office MCP host', message)
  })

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
      return { claudeArgs: host.launchArgsFor({ id: session.id, role: session.officeRole }) }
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
            async (_event, rawName: unknown, rawWorktreeId: unknown): Promise<OfficeSnapshot> => {
              asked = true
              try {
                const name = assertNonEmptyString(rawName, 'developer name', 60)
                const worktreeId =
                  rawWorktreeId === null || rawWorktreeId === undefined
                    ? undefined
                    : assertNonEmptyString(rawWorktreeId, 'worktree id')
                await service.createDeveloper({ name, ...(worktreeId !== undefined ? { worktreeId } : {}) })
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
                const id = assertNonEmptyString(rawId, 'question id')
                const answer = assertNonEmptyString(rawAnswer, 'answer', 4000)
                const answered = await questionHub.answer(id, answer)
                const techLead = sessionsApi.findAdvisor('techlead')
                if (techLead !== undefined) {
                  try {
                    await deps.runJarvisTool('send_prompt', {
                      session: techLead.id,
                      text: `[Office] The real person answered question ${answered.id} for task ${answered.task}: ${answer}. Continue with office_resume_task.`,
                      when: 'auto'
                    })
                  } catch (error) {
                    // The answer is saved; telling the Tech Lead is best effort and must not fail the person's click.
                    deps.onError('office answer notification', error)
                  }
                }
                return await buildSnapshot()
              } catch (error) {
                return fail(error)
              }
            }
          )
          ipcMain.handle(
            IPC.officeSubmitTask,
            async (_event, rawTitle: unknown, rawDescription: unknown): Promise<OfficeSnapshot> => {
              asked = true
              try {
                const title = assertNonEmptyString(rawTitle, 'task title', 120)
                const description = assertNonEmptyString(rawDescription, 'task description', 8000)
                return await submitTask({ title, description })
              } catch (error) {
                return fail(error)
              }
            }
          )
          ipcMain.handle(IPC.officeSetSettings, async (_event, raw: unknown): Promise<OfficeSnapshot> => {
            asked = true
            try {
              await settingsStore.write(validateOfficeSettings(raw))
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

    async stop(): Promise<void> {
      if (unsubscribe !== null) {
        unsubscribe()
        unsubscribe = null
      }
      if (pushTimer !== null) {
        io.clearTimeout(pushTimer)
        pushTimer = null
      }
      await host.stop()
    }
  }
}
