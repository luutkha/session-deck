import { describe, expect, it, vi } from 'vitest'
import { basename, join, resolve, sep } from 'node:path'
import type { OfficeSettingsFile, OfficeSnapshot } from '../../shared/officeTypes'
import { defaultOfficeSettingsFile } from '../../shared/officeWorkflow'
import type { Repo, RuntimeState, Session, Worktree } from '../../shared/types'
import { IPC } from '../../shared/ipc'
import type { SessionStore } from '../store/SessionStore'
import type { SessionController } from '../app/sessionController'
import type { OfficeReportDeps, OfficeWiring, OfficeWiringDeps, OfficeWiringIo } from './officeWiring'
import { createOfficeWiring, findDeveloper, readTaskReport, saveTaskReport } from './officeWiring'
import { createOfficeTasks } from './officeTasks'

/**
 * The IPC handlers register through a mocked ipcMain, so the tests drive the same channel → handler path the window
 * uses (validation included) without starting Electron.
 */
const { ipcHandlers } = vi.hoisted(() => ({
  ipcHandlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown): void => {
      ipcHandlers.set(channel, handler)
    }
  }
}))

const USER_DATA = 'C:\\data'
const CONFIG_PATH = join(USER_DATA, 'office', 'config.json')
const TASKS_PATH = join(USER_DATA, 'office', 'tasks.json')
const QUESTIONS_PATH = join(USER_DATA, 'office', 'questions.json')
const DEVELOPERS_PATH = join(USER_DATA, 'office', 'developers.json')
const REPORTS_DIR = join(USER_DATA, 'office', 'reports')
const KNOWLEDGE_PATH = join(USER_DATA, 'office', 'knowledge.json')
const HUB_ROOT = join(USER_DATA, 'office', 'hubs')

function session(partial: Partial<Session> & Pick<Session, 'id' | 'name'>): Session {
  return {
    cwd: 'C:\\work',
    groupId: null,
    statusId: null,
    order: 0,
    createdAt: 1,
    claudeArgs: [],
    ...partial
  }
}

function repo(id: string, name: string, path: string): Repo {
  return { id, name, path, createdAt: 1, collapsed: false }
}

function worktree(id: string, repoId: string, path: string): Worktree {
  return { id, repoId, name: id, branch: id, path, baseBranch: 'main', baseCommit: 'abc', createdAt: 1, collapsed: false }
}

function runtime(sessionId: string): RuntimeState {
  return { sessionId, run: 'running', exitCode: null, attention: null }
}

interface StoredTask {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly status: string
  readonly notes: readonly string[]
  readonly origin?: string
  readonly developerSession?: string
  readonly parentId?: string
  readonly repoId?: string
  readonly heldFrom?: string
  readonly lastStep?: { readonly sessionId: string; readonly label: string; readonly prompt: string; readonly at: number }
  readonly report?: { readonly summary: string; readonly at: number; readonly read: boolean }
}

function readTasks(files: ReadonlyMap<string, string>): StoredTask[] {
  const text = files.get(TASKS_PATH)
  return text === undefined ? [] : (JSON.parse(text) as { tasks: StoredTask[] }).tasks
}

function writeTasks(files: Map<string, string>, tasks: readonly Record<string, unknown>[]): void {
  files.set(TASKS_PATH, JSON.stringify({ version: 1, tasks }))
}

function storedTask(partial: Partial<StoredTask> & Pick<StoredTask, 'id' | 'title'>): Record<string, unknown> {
  return {
    description: 'Do it.',
    status: 'planning',
    notes: [],
    createdAt: 1,
    updatedAt: 1,
    origin: 'user',
    ...partial
  }
}

function writeQuestions(
  files: Map<string, string>,
  questions: readonly { readonly id: string; readonly task: string; readonly text: string }[]
): void {
  files.set(
    QUESTIONS_PATH,
    JSON.stringify({
      version: 1,
      questions: questions.map((question) => ({
        id: question.id,
        task: question.task,
        askedBy: 'techlead',
        text: question.text,
        context: '',
        status: 'open',
        createdAt: 1,
        kind: 'text'
      }))
    })
  )
}

function settingsText(overrides: Partial<OfficeSettingsFile> = {}): string {
  return JSON.stringify({ version: 3, ...defaultOfficeSettingsFile(), ...overrides })
}

interface SetupOptions {
  readonly sessions?: readonly Session[]
  readonly repos?: readonly Repo[]
  readonly worktrees?: readonly Worktree[]
  readonly runtimes?: Readonly<Record<string, RuntimeState>>
  /** When set, every send_prompt rejects with this message: the Office could not reach the session. */
  readonly failSendPrompt?: string
  /** When set, send_prompt "succeeds" with this result text (Jarvis reports a trust question as text, not an error). */
  readonly sendPromptResult?: string
  /** When set, restartSession rejects: the config must stay saved and the failure only reach onError. */
  readonly failRestart?: string
  /** The id the fake addRepo gives a repo it has not seen before. */
  readonly newRepoId?: string
  /** Folders the fake fs says exist (a knowledge build must scan a real one). */
  readonly folders?: readonly string[]
  /** When set, askJarvis rejects: the build request must say Jarvis could not be reached. */
  readonly failAskJarvis?: string
}

function setup(options: SetupOptions = {}) {
  const files = new Map<string, string>()
  const dirs: string[] = []
  const folders = new Set<string>(options.folders ?? [])
  const errors: string[] = []
  const notices: { readonly title: string; readonly body: string }[] = []
  const sounds: string[] = []
  const revived: string[] = []
  const restarted: string[] = []
  const addedRepoFolders: string[] = []
  const askedJarvis: string[] = []
  const worktreesCreated: { readonly repoId: string; readonly name: string }[] = []
  const created: { readonly cwd: string; readonly name: string; readonly agent?: string; readonly officeRole?: string; readonly worktreeId?: string }[] = []
  const toolCalls: { readonly name: string; readonly args: Readonly<Record<string, unknown>> }[] = []
  const listeners: (() => void)[] = []
  let sessions: readonly Session[] = options.sessions ?? []
  let repos: readonly Repo[] = options.repos ?? []
  let worktrees: readonly Worktree[] = options.worktrees ?? []
  let stopped = 0

  const io: Partial<OfficeWiringIo> = {
    readFile: async (path) => files.get(path) ?? null,
    readFileSync: (path) => files.get(path) ?? null,
    writeFile: async (path, text) => {
      files.set(path, text)
    },
    readdir: async () => [],
    exists: async (path) => folders.has(path),
    mkdir: async (path) => {
      dirs.push(path)
      folders.add(path)
    },
    writeFileSync: (path, data) => {
      files.set(path, data)
    },
    mkdirSync: (path) => {
      dirs.push(path)
      folders.add(path)
    },
    join,
    resolve,
    sep,
    newToken: () => 'token-1',
    newId: () => 'generated-id',
    now: () => 1_000,
    // No timer ever fires: the snapshot throttle is not what these tests exercise.
    setTimeout: () => 0 as unknown as ReturnType<typeof setTimeout>,
    clearTimeout: () => {},
    startServer: async () => ({
      port: 4321,
      stop: async () => {
        stopped += 1
      }
    })
  }

  const store = {
    get: () => ({ sessions, repos, worktrees }),
    subscribe: (listener: () => void) => {
      listeners.push(listener)
      return () => {
        listeners.splice(listeners.indexOf(listener), 1)
      }
    }
  } as unknown as SessionStore

  const controller = {
    createSession: (input: {
      readonly cwd: string
      readonly name: string
      readonly agent?: string
      readonly officeRole?: string
      readonly worktreeId?: string
    }) => {
      created.push(input)
      const made = session({
        id: 'created-1',
        name: input.name,
        cwd: input.cwd,
        ...(input.officeRole !== undefined ? { officeRole: input.officeRole as Session['officeRole'] } : {}),
        ...(input.worktreeId !== undefined ? { worktreeId: input.worktreeId } : {})
      })
      sessions = [...sessions, made]
      return made
    },
    reopenSession: (id: string) => {
      revived.push(id)
    },
    wakeSession: (id: string) => {
      revived.push(id)
      return true
    },
    resumeInBackground: (id: string) => {
      revived.push(id)
      return true
    },
    restartSession: async (id: string) => {
      restarted.push(id)
      if (options.failRestart !== undefined) throw new Error(options.failRestart)
    }
  } as unknown as Pick<
    SessionController,
    'createSession' | 'reopenSession' | 'wakeSession' | 'resumeInBackground' | 'restartSession'
  >

  const deps: OfficeWiringDeps = {
    userDataDir: USER_DATA,
    store,
    controller,
    getRuntime: (id: string): RuntimeState | undefined => options.runtimes?.[id],
    runJarvisTool: async (name, args) => {
      toolCalls.push({ name, args })
      if (name === 'send_prompt' && options.failSendPrompt !== undefined) throw new Error(options.failSendPrompt)
      if (name === 'send_prompt' && options.sendPromptResult !== undefined) return options.sendPromptResult
      return 'the answer'
    },
    broadcast: () => {},
    notify: (title, body) => {
      notices.push({ title, body })
    },
    playSound: (event) => {
      sounds.push(event)
    },
    addRepo: async (folder) => {
      addedRepoFolders.push(folder)
      const existing = repos.find((candidate) => candidate.path === folder)
      if (existing !== undefined) return { id: existing.id, name: existing.name, path: existing.path }
      const added = repo(options.newRepoId ?? 'repo-new', basename(folder), folder)
      repos = [...repos, added]
      return { id: added.id, name: added.name, path: added.path }
    },
    createWorktree: async (repoId, name) => {
      worktreesCreated.push({ repoId, name })
      const added = worktree('wt-new', repoId, join('C:\\wt', name))
      worktrees = [...worktrees, added]
      return { worktreeId: added.id, path: added.path }
    },
    askJarvis: async (message) => {
      askedJarvis.push(message)
      if (options.failAskJarvis !== undefined) throw new Error(options.failAskJarvis)
    },
    onError: (where, error) => {
      errors.push(`${where}: ${String(error)}`)
    },
    appVersion: '1.0.0'
  }

  const wiring = createOfficeWiring(deps, io)
  activeWiring = wiring
  ipcHandlers.clear()
  wiring.registerIpc()

  return {
    wiring,
    files,
    dirs,
    errors,
    notices,
    sounds,
    revived,
    restarted,
    addedRepoFolders,
    askedJarvis,
    worktreesCreated,
    created,
    toolCalls,
    stopped: () => stopped,
    setSessions: (next: readonly Session[]) => {
      sessions = next
    }
  }
}

/** The wiring whose handlers an invoke must reach; registerIpc imports Electron lazily, so the last one wins. */
let activeWiring: OfficeWiring | null = null

/** The window's side of an IPC call: the handler registered by registerIpc (which imports Electron lazily). */
async function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
  // A previous test's wiring may have registered its handlers on a later tick; re-register this test's, then let
  // every pending lazy Electron import land so this one (registered last) is the handler that stays.
  ipcHandlers.clear()
  activeWiring?.registerIpc()
  for (let tick = 0; tick < 3; tick += 1) {
    await new Promise((done) => setTimeout(done, 0))
  }
  const handler = ipcHandlers.get(channel)
  if (handler === undefined) throw new Error(`IPC ${channel} was not registered`)
  return handler(undefined, ...args)
}

describe('findDeveloper', () => {
  const developers = [
    { sessionId: 's1', name: 'Ada Lovelace', state: 'idle' },
    { sessionId: 's2', name: 'Grace Hopper', state: 'idle' },
    { sessionId: 's3', name: 'Ada Byron', state: 'idle' }
  ]

  it('finds by exact id first', () => {
    expect(findDeveloper(developers, 's2')?.name).toBe('Grace Hopper')
    // An id wins even when it also looks like part of a name.
    expect(findDeveloper([{ sessionId: 'Ada', name: 'Someone', state: 'idle' }], 'Ada')?.sessionId).toBe('Ada')
  })

  it('finds by case-insensitive exact name', () => {
    expect(findDeveloper(developers, '  grace hopper ')?.sessionId).toBe('s2')
  })

  it('finds by a unique case-insensitive substring', () => {
    expect(findDeveloper(developers, 'grace')?.sessionId).toBe('s2')
    expect(findDeveloper(developers, 'LOVELACE')?.sessionId).toBe('s1')
  })

  it('returns undefined for no match, an empty name or an ambiguous substring', () => {
    expect(findDeveloper(developers, 'nobody')).toBeUndefined()
    expect(findDeveloper(developers, '   ')).toBeUndefined()
    // "Ada" matches both Ada Lovelace and Ada Byron.
    expect(findDeveloper(developers, 'ada')).toBeUndefined()
  })
})

describe('createOfficeWiring launchExtrasFor', () => {
  it('adds nothing for a normal session', async () => {
    const { wiring } = setup()
    await wiring.start()
    expect(wiring.launchExtrasFor(session({ id: 'plain', name: 'Plain' }))).toEqual({})
  })

  it('adds the Office Claude arguments to a Claude Office session after start', async () => {
    const { wiring, files, dirs } = setup()
    await wiring.start()
    const extras = wiring.launchExtrasFor(session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' }))
    expect(extras.claudeArgs).toBeDefined()
    expect(extras.claudeArgs?.[0]).toBe('--mcp-config')
    expect(extras.claudeArgs).toContain('--append-system-prompt-file')
    // The host wrote this session's two launch files (with an explicit 'claude' agent it takes the Claude branch).
    expect([...files.keys()].some((path) => path.endsWith('tl-1.json'))).toBe(true)
    expect([...files.keys()].some((path) => path.endsWith('tl-1.md'))).toBe(true)
    expect(dirs).toContain(join(USER_DATA, 'office', 'workspace'))
  })

  it('adds nothing for an OpenCode session that carries an Office role', async () => {
    const { wiring } = setup()
    await wiring.start()
    expect(wiring.launchExtrasFor(session({ id: 'dev-1', name: 'Dev', officeRole: 'developer', agent: 'opencode' }))).toEqual({})
  })

  it('adds nothing before start (the host has no port yet)', async () => {
    const { wiring } = setup()
    expect(wiring.launchExtrasFor(session({ id: 'tl-2', name: 'Tech Lead', officeRole: 'techlead' }))).toEqual({
      claudeArgs: []
    })
  })

  it('starts an adviser with the Office model and the office repos as extra readable folders', async () => {
    const { wiring, files } = setup({ repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    files.set(CONFIG_PATH, settingsText({ model: 'sonnet', repoIds: ['r1'] }))
    await wiring.start()

    const extras = wiring.launchExtrasFor(session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' }))
    expect(extras.claudeArgs).toContain('--model')
    expect(extras.claudeArgs?.[extras.claudeArgs.indexOf('--model') + 1]).toBe('sonnet')
    expect(extras.claudeArgs).toContain('--add-dir')
    expect(extras.claudeArgs).toContain('C:\\src\\shop')
  })

  it('starts a developer with its own model and instructions, falling back to the Developer settings', async () => {
    const { wiring, files } = setup()
    files.set(
      CONFIG_PATH,
      settingsText({ model: 'sonnet', developer: { model: 'haiku', extraInstructions: 'Use the repo style.' } })
    )
    files.set(
      DEVELOPERS_PATH,
      JSON.stringify({
        version: 1,
        developers: { 'dev-1': { model: 'opus', extraInstructions: 'Write tests first.' } }
      })
    )
    await wiring.start()

    const own = wiring.launchExtrasFor(session({ id: 'dev-1', name: 'Ada', officeRole: 'developer' }))
    expect(own.claudeArgs?.[own.claudeArgs.indexOf('--model') + 1]).toBe('opus')
    const prompt = [...files.entries()].find(([path]) => path.endsWith('dev-1.md'))?.[1]
    expect(prompt).toContain('Write tests first.')
    expect(prompt).not.toContain('Use the repo style.')

    const shared = wiring.launchExtrasFor(session({ id: 'dev-2', name: 'Grace', officeRole: 'developer' }))
    expect(shared.claudeArgs?.[shared.claudeArgs.indexOf('--model') + 1]).toBe('haiku')
    const sharedPrompt = [...files.entries()].find(([path]) => path.endsWith('dev-2.md'))?.[1]
    expect(sharedPrompt).toContain('Use the repo style.')
    expect(shared.claudeArgs).not.toContain('--add-dir')
  })
})

describe('createOfficeWiring', () => {
  it('reports start failures through onError instead of throwing', async () => {
    const { errors } = setup()
    // A folder that cannot be created must not stop the app from opening.
    const failing = createOfficeWiring(
      {
        userDataDir: USER_DATA,
        store: { get: () => ({ sessions: [] }), subscribe: () => () => {} } as unknown as SessionStore,
        controller: { restartSession: async () => {} } as unknown as Pick<
          SessionController,
          'createSession' | 'reopenSession' | 'wakeSession' | 'resumeInBackground' | 'restartSession'
        >,
        getRuntime: () => undefined,
        runJarvisTool: async () => '',
        broadcast: () => {},
        notify: () => {},
        playSound: () => {},
        addRepo: async (folder) => ({ id: 'r', name: 'r', path: folder }),
        createWorktree: async () => ({ worktreeId: 'w', path: 'C:\\w' }),
        askJarvis: async () => {},
        onError: (where, error) => errors.push(`${where}: ${String(error)}`),
        appVersion: '1.0.0'
      },
      {
        ...({} as Partial<OfficeWiringIo>),
        mkdir: async () => {
          throw new Error('disk is read-only')
        }
      }
    )
    await expect(failing.start()).resolves.toBeUndefined()
    expect(errors.join('\n')).toMatch(/read-only/)
  })

  it('reads config.json on every snapshot so a Settings change applies at once', async () => {
    const { wiring, files } = setup()
    await wiring.start()
    files.set(CONFIG_PATH, JSON.stringify({ version: 1, hubRoot: 'D:\\hubs', questionHubPath: '', model: '' }))

    const first = await wiring.snapshot()
    expect(first.resolvedHubRoot).toBe('D:\\hubs')
    expect(first.resolvedQuestionHubPath).toBe(join(USER_DATA, 'office', 'questions.json'))

    files.set(
      CONFIG_PATH,
      JSON.stringify({ version: 1, hubRoot: '', questionHubPath: 'D:\\questions.json', model: 'sonnet' })
    )
    const second = await wiring.snapshot()
    expect(second.resolvedHubRoot).toBe(join(USER_DATA, 'office', 'hubs'))
    expect(second.resolvedQuestionHubPath).toBe('D:\\questions.json')
    expect(second.settings.model).toBe('sonnet')
  })

  it('snapshot lists every built-in adviser role even when none exist yet', async () => {
    const { wiring } = setup()
    await wiring.start()
    const snapshot = await wiring.snapshot()
    expect(snapshot.advisors.map((advisor) => advisor.role)).toEqual(['techlead', 'ba', 'sa', 'dba', 'tester'])
    expect(snapshot.advisors.every((advisor) => advisor.session === undefined)).toBe(true)
  })

  it('snapshot lists only the advisers the workflow keeps, with the custom role at the end', async () => {
    const { wiring, files } = setup()
    files.set(
      CONFIG_PATH,
      settingsText({
        customRoles: [
          { id: 'custom-qa', title: 'QA', summary: '', systemPrompt: '', hubFolder: 'qa', mayAsk: ['techlead'] }
        ],
        workflow: { intake: ['ba', 'sa', 'dba'], testBeforeDone: false, disabledRoles: ['sa'], routing: [], reviewer: '' }
      })
    )
    await wiring.start()
    const snapshot = await wiring.snapshot()
    expect(snapshot.advisors.map((advisor) => advisor.role)).toEqual(['techlead', 'ba', 'dba', 'tester', 'custom-qa'])
    expect(snapshot.advisors.at(-1)?.title).toBe('QA')
  })

  it('snapshot names the office repos and every available repo', async () => {
    const { wiring, files } = setup({ repos: [repo('r1', 'shop', 'C:\\src\\shop'), repo('r2', 'blog', 'C:\\src\\blog')] })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r2', 'gone'] }))
    await wiring.start()
    const snapshot = await wiring.snapshot()
    expect(snapshot.repos).toEqual([{ id: 'r2', name: 'blog', path: 'C:\\src\\blog' }])
    expect(snapshot.availableRepos.map((candidate) => candidate.id)).toEqual(['r1', 'r2'])
  })

  it('stops the MCP host', async () => {
    const { wiring, stopped } = setup()
    await wiring.start()
    await wiring.stop()
    expect(stopped()).toBe(1)
  })
})

describe('createOfficeWiring submitTask', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })

  it('stores the task in planning and sends the prompt to the Tech Lead', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [techLead] })
    await wiring.start()

    const snapshot = await wiring.submitTask({ title: 'Add dark mode', description: 'Follow the operating system theme.' })

    const [task] = readTasks(files)
    expect(task?.title).toBe('Add dark mode')
    expect(task?.status).toBe('planning')
    expect(task?.origin).toBe('user')
    expect(task?.notes).toContain('Sent to the Tech Lead')
    expect(snapshot.tasks.map((view) => view.id)).toContain(task?.id)

    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sent).toHaveLength(1)
    expect(sent[0]?.args.session).toBe('tl-1')
    expect(sent[0]?.args.when).toBe('auto')
    expect(String(sent[0]?.args.text)).toContain('Add dark mode')
    // The send is recorded as the task's last step, so Retry can send the brief again.
    expect(task?.lastStep).toMatchObject({ sessionId: 'tl-1', label: 'Brief to the Tech Lead' })
  })

  it('follows the workflow in the brief: every adviser with its hints, the always-consult list and the reviewer', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [techLead] })
    files.set(
      CONFIG_PATH,
      settingsText({
        workflow: {
          intake: ['ba', 'dba'],
          testBeforeDone: false,
          disabledRoles: [],
          routing: [{ role: 'dba', keywords: ['sql'] }],
          reviewer: 'sa'
        },
        templates: { ba: { title: 'Product Owner' } }
      })
    )
    await wiring.start()

    await wiring.submitTask({ title: 'Add dark mode', description: 'Follow the system theme.' })

    const prompt = String(toolCalls.find((call) => call.name === 'send_prompt')?.args.text)
    // Every active adviser is a possible consult, with its own title and the keywords that point at it.
    expect(prompt).toContain('Product Owner (ba): Turns the task into clear requirements')
    expect(prompt).toContain('Solution Architect (sa): Owns architecture')
    expect(prompt).toContain('Database Administrator (dba): Owns the schema, migrations, queries and data safety. [hints: sql]')
    expect(prompt).toContain('Tester (tester): Owns quality')
    // The Tech Lead decides; only the workflow's intake is always consulted, in its order.
    expect(prompt).toContain('Always consult first, in this order, with office_ask and task_id')
    expect(prompt).toContain('Product Owner (ba), Database Administrator (dba)')
    expect(prompt).toContain('office_request_test')
    expect(prompt).toContain('ask the Solution Architect with office_ask to review')
    expect(readTasks(files)[0]?.lastStep).toBeDefined()
  })

  it('consults nobody automatically by default and still lists every adviser with its hints', async () => {
    const { wiring, toolCalls } = setup({ sessions: [techLead] })
    await wiring.start()

    await wiring.submitTask({ title: 'Add dark mode', description: 'Follow the system theme.' })

    const prompt = String(toolCalls.find((call) => call.name === 'send_prompt')?.args.text)
    expect(prompt).toContain('[hints: database, db, sql')
    expect(prompt).toContain('Tester (tester)')
    // D103: the old fixed intake is gone; an empty always-consult list adds no step at all.
    expect(prompt).not.toContain('Always consult first')
  })

  it('drops the test gate while the Tester is switched off', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [techLead] })
    files.set(
      CONFIG_PATH,
      settingsText({
        workflow: {
          intake: [],
          testBeforeDone: true,
          disabledRoles: ['tester'],
          routing: [],
          reviewer: ''
        }
      })
    )
    await wiring.start()

    await wiring.submitTask({ title: 'Add dark mode', description: 'Follow the system theme.' })

    const prompt = String(toolCalls.find((call) => call.name === 'send_prompt')?.args.text)
    expect(prompt).not.toContain('Tester (tester)')
    expect(prompt).not.toContain('office_request_test')
    expect(prompt).not.toContain('A passing verdict is required')
  })

  it('stores the repo on the task and names it in the brief', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [techLead], repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    await wiring.start()

    await invoke(IPC.officeSubmitTask, 'Add dark mode', 'Follow the system theme.', 'r1')

    const [task] = readTasks(files)
    expect(task?.repoId).toBe('r1')
    expect(String(toolCalls.find((call) => call.name === 'send_prompt')?.args.text)).toContain(
      'Repository: shop at C:\\src\\shop (id r1)'
    )
  })

  it('refuses a repo that is not one of the office repos, before storing anything', async () => {
    const { wiring, files, toolCalls } = setup({
      sessions: [techLead],
      repos: [repo('r1', 'shop', 'C:\\src\\shop'), repo('r2', 'blog', 'C:\\src\\blog')]
    })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    await wiring.start()

    await expect(invoke(IPC.officeSubmitTask, 'Add dark mode', 'Follow the system theme.', 'r2')).rejects.toThrow(
      'That repository is not one of the office repos.'
    )
    expect(readTasks(files)).toEqual([])
    expect(toolCalls.filter((call) => call.name === 'send_prompt')).toHaveLength(0)
  })

  it('treats a null repo as no repo', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [techLead] })
    await wiring.start()

    await invoke(IPC.officeSubmitTask, 'Add dark mode', 'Follow the system theme.', null)

    expect(readTasks(files)[0]?.repoId).toBeUndefined()
    expect(String(toolCalls.find((call) => call.name === 'send_prompt')?.args.text)).toContain('No repository is set')
  })

  it('notes the failure and throws when the Tech Lead cannot be reached', async () => {
    const { wiring, files } = setup({ sessions: [techLead], failSendPrompt: 'session is closed' })
    await wiring.start()

    await expect(wiring.submitTask({ title: 'Add dark mode', description: 'Follow the system theme.' })).rejects.toThrow(
      /Could not send the task/
    )

    const [task] = readTasks(files)
    // The task stays planning: the Tech Lead never saw it, so it must not look delivered.
    expect(task?.status).toBe('planning')
    expect(task?.notes.some((note) => note === 'Could not reach the Tech Lead: session is closed')).toBe(true)
  })

  it('treats a folder-trust refusal returned as text as a failed send', async () => {
    const refusal =
      '"Tech Lead" is asking whether to trust its folder. Nothing was typed. Ask the user, then answer with press_keys (Enter = the highlighted option), and send the prompt again.'
    const { wiring, files } = setup({ sessions: [techLead], sendPromptResult: refusal })
    await wiring.start()

    await expect(wiring.submitTask({ title: 'Add dark mode', description: 'Follow the system theme.' })).rejects.toThrow(
      /Could not send the task/
    )

    const [task] = readTasks(files)
    expect(task?.status).toBe('planning')
    expect(
      task?.notes.some(
        (note) => note.startsWith('Could not reach the Tech Lead: ') && note.includes('asking whether to trust its folder')
      )
    ).toBe(true)
  })
})

describe('createOfficeWiring answers', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })

  function heldOffice() {
    const harness = setup({ sessions: [techLead] })
    writeTasks(harness.files, [
      storedTask({ id: 'p-1', title: 'Dark mode', status: 'pending-question', heldFrom: 'in-progress' }),
      storedTask({
        id: 'c-1',
        title: 'Theme preference',
        status: 'pending-question',
        heldFrom: 'assigned',
        parentId: 'p-1',
        developerSession: 'dev-1'
      })
    ])
    writeQuestions(harness.files, [
      { id: 'q1', task: 'c-1', text: 'Which theme wins on startup?' },
      { id: 'q2', task: 'c-1', text: 'Should the old setting migrate?' }
    ])
    return harness
  }

  it('keeps the task and its parent on hold while any question is open, and sends nothing', async () => {
    const { wiring, files, toolCalls } = heldOffice()
    await wiring.start()

    await invoke(IPC.officeAnswerQuestions, [{ questionId: 'q1', selected: [], text: 'Follow the OS theme.' }])

    const tasks = readTasks(files)
    expect(tasks.find((task) => task.id === 'c-1')?.status).toBe('pending-question')
    expect(tasks.find((task) => task.id === 'p-1')?.status).toBe('pending-question')
    expect(toolCalls.filter((call) => call.name === 'send_prompt')).toHaveLength(0)
  })

  it('releases the task and its parent and sends ONE message with every answer when the last one arrives', async () => {
    const { wiring, files, toolCalls } = heldOffice()
    await wiring.start()

    await invoke(IPC.officeAnswerQuestions, [{ questionId: 'q1', selected: [], text: 'Follow the OS theme.' }])
    await invoke(IPC.officeAnswerQuestions, [{ questionId: 'q2', selected: [], text: 'Yes, migrate it.' }])

    const tasks = readTasks(files)
    const child = tasks.find((task) => task.id === 'c-1')
    expect(child?.status).toBe('assigned')
    expect(child?.heldFrom).toBeUndefined()
    expect(child?.notes).toContain('All questions answered')
    const parent = tasks.find((task) => task.id === 'p-1')
    expect(parent?.status).toBe('in-progress')
    expect(parent?.notes).toContain('All questions answered')

    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sent).toHaveLength(1)
    expect(sent[0]?.args.session).toBe('tl-1')
    const text = String(sent[0]?.args.text)
    // Both the answer given earlier (while on hold) and the last one are in the message.
    expect(text).toContain('Q: Which theme wins on startup?')
    expect(text).toContain('A: Follow the OS theme.')
    expect(text).toContain('Q: Should the old setting migrate?')
    expect(text).toContain('A: Yes, migrate it.')
    expect(text.endsWith('All questions for task c-1 are answered; continue the task now.')).toBe(true)
    expect(child?.lastStep).toMatchObject({ sessionId: 'tl-1', label: 'Answers to the Tech Lead' })
  })

  it('keeps the parent on hold while a sibling task still waits for the person', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [techLead] })
    writeTasks(files, [
      storedTask({ id: 'p-1', title: 'Dark mode', status: 'pending-question', heldFrom: 'in-progress' }),
      storedTask({ id: 'c-1', title: 'Theme', status: 'pending-question', heldFrom: 'assigned', parentId: 'p-1' }),
      storedTask({ id: 'c-2', title: 'Toolbar', status: 'pending-question', heldFrom: 'assigned', parentId: 'p-1' })
    ])
    writeQuestions(files, [
      { id: 'q1', task: 'c-1', text: 'Which theme?' },
      { id: 'q2', task: 'c-2', text: 'Which toolbar?' }
    ])
    await wiring.start()

    await invoke(IPC.officeAnswerQuestions, [{ questionId: 'q1', selected: [], text: 'Dark.' }])

    const tasks = readTasks(files)
    expect(tasks.find((task) => task.id === 'c-1')?.status).toBe('assigned')
    expect(tasks.find((task) => task.id === 'p-1')?.status).toBe('pending-question')
    expect(toolCalls.filter((call) => call.name === 'send_prompt')).toHaveLength(1)
  })

  it('the old one-answer channel takes the same path and releases the hold', async () => {
    const { wiring, files } = heldOffice()
    await wiring.start()

    await invoke(IPC.officeAnswerQuestion, 'q1', 'Follow the OS theme.')
    // q2 is still open: nothing released yet.
    expect(readTasks(files).find((task) => task.id === 'c-1')?.status).toBe('pending-question')

    await invoke(IPC.officeAnswerQuestion, 'q2', 'Yes, migrate it.')
    expect(readTasks(files).find((task) => task.id === 'c-1')?.status).toBe('assigned')
  })

  it('notes a failed Tech Lead send on the task instead of throwing (the answers are saved)', async () => {
    const { wiring, files } = setup({ sessions: [techLead], failSendPrompt: 'session is closed' })
    writeTasks(files, [
      storedTask({ id: 'c-1', title: 'Theme', status: 'pending-question', heldFrom: 'assigned', developerSession: 'dev-1' })
    ])
    writeQuestions(files, [{ id: 'q1', task: 'c-1', text: 'Which theme?' }])
    await wiring.start()

    await expect(invoke(IPC.officeAnswerQuestions, [{ questionId: 'q1', selected: [], text: 'Dark.' }])).resolves.toBeDefined()

    const task = readTasks(files).find((candidate) => candidate.id === 'c-1')
    expect(task?.status).toBe('assigned')
    expect(task?.notes.some((note) => note.startsWith('Could not tell the Tech Lead the answers:'))).toBe(true)
  })

  it('refuses an answer list that does not match the contract', async () => {
    const { wiring } = setup()
    await wiring.start()
    await expect(invoke(IPC.officeAnswerQuestions, [])).rejects.toThrow(/between 1 and 50/)
    await expect(invoke(IPC.officeAnswerQuestions, 'nope')).rejects.toThrow(/must be a list/)
  })
})

describe('createOfficeWiring task actions', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const developer = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer' })

  const STEP = { sessionId: 'dev-1', label: 'Assignment to Ada', prompt: 'Build the theme switch.', at: 5 }

  it('retries the last step in its own session, waking it first, and keeps that step for the next retry', async () => {
    const { wiring, files, toolCalls, revived } = setup({ sessions: [techLead, developer] })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'assigned', lastStep: STEP })])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'retry')

    expect(revived).toContain('dev-1')
    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sent).toHaveLength(1)
    expect(sent[0]?.args.session).toBe('dev-1')
    expect(String(sent[0]?.args.text)).toBe('[Office] Retry of the last step: Build the theme switch.')
    expect(readTasks(files)[0]?.lastStep).toEqual(STEP)
  })

  it('refuses a retry with no step yet, and one while the task waits for the person', async () => {
    const { wiring, files } = setup({ sessions: [techLead] })
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'No step', status: 'assigned' }),
      storedTask({
        id: 't-2',
        title: 'On hold',
        status: 'pending-question',
        heldFrom: 'assigned',
        lastStep: STEP
      })
    ])
    await wiring.start()

    await expect(invoke(IPC.officeTaskAction, 't-1', 'retry')).rejects.toThrow('Nothing to retry yet for this task.')
    await expect(invoke(IPC.officeTaskAction, 't-2', 'retry')).rejects.toThrow(/waiting for the real person/)
  })

  it('nudges the developer of assigned, in-progress and review work', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [techLead, developer] })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1' })])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'nudge')

    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sent).toHaveLength(1)
    expect(sent[0]?.args.session).toBe('dev-1')
    expect(String(sent[0]?.args.text)).toBe(
      '[Office] Status check on task t-1: report where you are with office_report and continue.'
    )
    expect(readTasks(files)[0]?.lastStep).toMatchObject({ label: 'Nudge', sessionId: 'dev-1' })
  })

  it('keeps the real last step after a nudge, so Retry still resends the work', async () => {
    const { wiring, files } = setup({ sessions: [techLead, developer] })
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1', lastStep: STEP })
    ])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'nudge')

    expect(readTasks(files)[0]?.lastStep).toEqual(STEP)
  })

  it('nudges the Tech Lead when no developer owns the next step', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [techLead, developer] })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'planning' })])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'nudge')

    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sent).toHaveLength(1)
    expect(sent[0]?.args.session).toBe('tl-1')
    expect(String(sent[0]?.args.text)).toBe(
      '[Office] Status check on task t-1 (planning): continue it or tell me what blocks it.'
    )
  })

  it('cancels the task, notes who did it and tells the developer and the Tech Lead (best effort)', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [techLead, developer] })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1' })])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'cancel')

    const task = readTasks(files)[0]
    expect(task?.status).toBe('cancelled')
    expect(task?.notes).toContain('Cancelled by the user')
    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sent.map((call) => call.args.session)).toEqual(['dev-1', 'tl-1'])
    expect(String(sent[0]?.args.text)).toContain('cancelled by the user')
  })

  it('keeps the cancel when a notice cannot be sent', async () => {
    const { wiring, files, errors } = setup({ sessions: [techLead], failSendPrompt: 'session is gone' })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'planning' })])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'cancel')

    expect(readTasks(files)[0]?.status).toBe('cancelled')
    expect(errors.join('\n')).toMatch(/cancel notice/)
  })

  it('refuses an unknown action and an unknown task', async () => {
    const { wiring, files } = setup()
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode' })])
    await wiring.start()

    await expect(invoke(IPC.officeTaskAction, 't-1', 'delete')).rejects.toThrow(/retry/)
    await expect(invoke(IPC.officeTaskAction, 'nope', 'nudge')).rejects.toThrow('No task with id nope.')
  })
})

describe('createOfficeWiring reports', () => {
  function reportHarness() {
    const harness = setup()
    writeTasks(harness.files, [storedTask({ id: 't-1', title: 'Add dark mode', status: 'done' })])
    const tasks = createOfficeTasks({
      getPath: () => TASKS_PATH,
      readFile: async (path) => harness.files.get(path) ?? null,
      writeFile: async (path, text) => {
        harness.files.set(path, text)
      },
      mkdirFor: async () => {},
      now: () => 2_000,
      newId: () => 'id',
      onError: () => {},
      onChange: () => {}
    })
    const deps: OfficeReportDeps = {
      reportsDir: REPORTS_DIR,
      join,
      readFile: async (path) => harness.files.get(path) ?? null,
      writeFile: async (path, text) => {
        harness.files.set(path, text)
      },
      mkdir: async () => {},
      tasks,
      now: () => 2_000,
      notify: (title, body) => {
        harness.notices.push({ title, body })
      },
      reportSound: () => true,
      playSound: (event) => {
        harness.sounds.push(event)
      }
    }
    return { ...harness, deps, tasks }
  }

  const MARKDOWN = '# Report\n\n## Summary\nImplemented the dark theme.\n\n## Tests\n48 unit tests pass.'

  it('writes reports/<id>.md, marks the report unread, notes it and announces it with the sound', async () => {
    const { deps, files, notices, sounds, tasks } = reportHarness()

    await saveTaskReport(deps, 't-1', MARKDOWN)

    const reportPath = join(REPORTS_DIR, 't-1.md')
    expect(files.get(reportPath)).toBe(`${MARKDOWN}\n`)
    const task = await tasks.get('t-1')
    expect(task?.report).toEqual({ summary: 'Implemented the dark theme. 48 unit tests pass.', at: 2_000, read: false })
    expect(task?.notes).toContain('Report ready')
    expect(notices).toEqual([{ title: 'Office: task done', body: 'Add dark mode' }])
    expect(sounds).toEqual(['office-report'])
  })

  it('does not play the report sound when the setting is off', async () => {
    const { deps, sounds } = reportHarness()
    await saveTaskReport({ ...deps, reportSound: () => false }, 't-1', MARKDOWN)
    expect(sounds).toEqual([])
  })

  it('reads the report and marks it read; a missing one says so', async () => {
    const { deps, tasks } = reportHarness()
    await saveTaskReport(deps, 't-1', MARKDOWN)

    await expect(readTaskReport(deps, 't-1')).resolves.toBe(`${MARKDOWN}\n`)
    expect((await tasks.get('t-1'))?.report?.read).toBe(true)

    await expect(readTaskReport(deps, 'nope')).resolves.toBe('No report for this task.')
  })

  it('serves the report through the readReport IPC call and marks it read there too', async () => {
    const { wiring, deps, files } = reportHarness()
    await saveTaskReport(deps, 't-1', MARKDOWN)
    // Put the inbox dot back: main marks it read when the person opens the report, not when it arrives.
    writeTasks(files, [{ ...storedTask({ id: 't-1', title: 'Add dark mode', status: 'done' }), report: { summary: 'Done', at: 1, read: false } }])
    await wiring.start()

    await expect(invoke(IPC.officeReadReport, 't-1')).resolves.toBe(`${MARKDOWN}\n`)
    const task = readTasks(files)[0]
    expect(task?.report?.read).toBe(true)
  })

  it('refuses an empty report and an unknown task', async () => {
    const { deps } = reportHarness()
    await expect(saveTaskReport(deps, 't-1', '   ')).rejects.toThrow('A report needs its text.')
    await expect(saveTaskReport(deps, 'nope', MARKDOWN)).rejects.toThrow('No task with id nope.')
  })
})

describe('createOfficeWiring developers', () => {
  const developer = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer' })
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })

  it('saves a developer override, restarts its running session and shows it in the snapshot', async () => {
    const { wiring, files, restarted } = setup({
      sessions: [developer, techLead],
      runtimes: { 'dev-1': runtime('dev-1') }
    })
    await wiring.start()

    const snapshot = (await invoke(IPC.officeSetDeveloperConfig, 'dev-1', {
      model: 'opus',
      extraInstructions: ' Write tests first. '
    })) as { developers: { sessionId: string; config?: unknown }[] }

    expect(JSON.parse(files.get(DEVELOPERS_PATH) ?? '{}')).toEqual({
      version: 1,
      developers: { 'dev-1': { model: 'opus', extraInstructions: 'Write tests first.' } }
    })
    expect(restarted).toEqual(['dev-1'])
    expect(snapshot.developers.find((view) => view.sessionId === 'dev-1')?.config).toEqual({
      model: 'opus',
      extraInstructions: 'Write tests first.'
    })
  })

  it('does not restart a developer that is not running', async () => {
    const { wiring, restarted } = setup({ sessions: [developer] })
    await wiring.start()

    await invoke(IPC.officeSetDeveloperConfig, 'dev-1', { model: 'opus', extraInstructions: '' })

    expect(restarted).toEqual([])
  })

  it('removes the override on null', async () => {
    const { wiring, files } = setup({ sessions: [developer] })
    files.set(DEVELOPERS_PATH, JSON.stringify({ version: 1, developers: { 'dev-1': { model: 'opus', extraInstructions: '' } } }))
    await wiring.start()

    const snapshot = (await invoke(IPC.officeSetDeveloperConfig, 'dev-1', null)) as { developers: { config?: unknown }[] }

    expect(JSON.parse(files.get(DEVELOPERS_PATH) ?? '{}')).toEqual({ version: 1, developers: {} })
    expect(snapshot.developers[0]?.config).toBeUndefined()
  })

  it('refuses a bad config, a non-developer session and leaves the saved file alone', async () => {
    const { wiring, files, errors } = setup({ sessions: [developer, techLead], runtimes: { 'dev-1': runtime('dev-1') }, failRestart: 'restart failed' })
    await wiring.start()

    await expect(invoke(IPC.officeSetDeveloperConfig, 'dev-1', { model: 'opus!', extraInstructions: '' })).rejects.toThrow(
      /developer model/
    )
    await expect(invoke(IPC.officeSetDeveloperConfig, 'tl-1', { model: 'opus', extraInstructions: '' })).rejects.toThrow(
      /Only an Office developer/
    )
    expect(files.has(DEVELOPERS_PATH)).toBe(false)

    // A failed restart is reported, the config stays saved.
    await expect(invoke(IPC.officeSetDeveloperConfig, 'dev-1', { model: 'opus', extraInstructions: '' })).resolves.toBeDefined()
    expect(files.has(DEVELOPERS_PATH)).toBe(true)
    expect(errors.join('\n')).toMatch(/restart failed/)
  })

  it('creates a developer with its own new worktree when given a repo', async () => {
    const { wiring, files, created, worktreesCreated } = setup({ repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    await wiring.start()

    await invoke(IPC.officeCreateDeveloper, 'Ada', null, 'r1')

    expect(worktreesCreated).toEqual([{ repoId: 'r1', name: 'office-ada' }])
    expect(created[0]).toMatchObject({ name: 'Ada', cwd: join('C:\\wt', 'office-ada'), worktreeId: 'wt-new', officeRole: 'developer' })
  })

  it('uses an existing worktree when one is named, and refuses a repo that is not an office repo', async () => {
    const { wiring, files, created } = setup({
      repos: [repo('r1', 'shop', 'C:\\src\\shop')],
      worktrees: [worktree('wt-keep', 'r1', 'C:\\wt\\keep')]
    })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    await wiring.start()

    await invoke(IPC.officeCreateDeveloper, 'Ada', 'wt-keep', null)
    expect(created[0]).toMatchObject({ cwd: 'C:\\wt\\keep', worktreeId: 'wt-keep' })

    await expect(invoke(IPC.officeCreateDeveloper, 'Grace', null, 'r2')).rejects.toThrow(
      'That repository is not one of the office repos.'
    )
  })
})

describe('createOfficeWiring knowledge', () => {
  const FOLDER = 'C:\\src\\shop'

  /** The build records as the file holds them (an unknown file is no record, like a fresh office). */
  function knowledgeEntries(files: ReadonlyMap<string, string>): unknown {
    const text = files.get(KNOWLEDGE_PATH)
    return text === undefined ? [] : (JSON.parse(text) as { entries: unknown }).entries
  }

  it('startBuild marks the folder building and lists every active adviser and the developer', async () => {
    const { wiring, files } = setup({ folders: [FOLDER] })
    await wiring.start()

    const text = await wiring.knowledge.startBuild(FOLDER)

    expect(text).toContain(`Folder to scan: \`${FOLDER}\``)
    for (const role of ['techlead', 'ba', 'sa', 'dba', 'tester', 'developer']) {
      expect(text).toContain(`hub \`${join(HUB_ROOT, role)}\``)
    }
    expect(text).toContain('Business Analyst (ba)')
    expect(text).toContain('Developer (developer)')
    expect(knowledgeEntries(files)).toEqual([{ folder: FOLDER, status: 'building', startedAt: 1_000 }])
  })

  it('leaves out an adviser the workflow switched off', async () => {
    const { wiring, files } = setup({ folders: [FOLDER] })
    files.set(
      CONFIG_PATH,
      settingsText({
        workflow: { intake: [], testBeforeDone: false, disabledRoles: ['sa'], routing: [], reviewer: '' }
      })
    )
    await wiring.start()

    const text = await wiring.knowledge.startBuild(FOLDER)

    expect(text).toContain(`hub \`${join(HUB_ROOT, 'ba')}\``)
    expect(text).not.toContain('Solution Architect')
    expect(text).not.toContain(join(HUB_ROOT, 'sa'))
    expect(files.has(KNOWLEDGE_PATH)).toBe(true)
  })

  it('refuses a folder that does not exist or is not a full path', async () => {
    const { wiring, files } = setup()
    await wiring.start()

    await expect(wiring.knowledge.startBuild('C:\\missing')).rejects.toThrow('The folder C:\\missing does not exist.')
    await expect(wiring.knowledge.startBuild('shop')).rejects.toThrow('The folder shop does not exist.')
    expect(knowledgeEntries(files)).toEqual([])
  })

  it('finishBuild marks the folder ready with the summary and announces it', async () => {
    const { wiring, files, notices } = setup({ folders: [FOLDER] })
    await wiring.start()
    await wiring.knowledge.startBuild(FOLDER)

    const message = await wiring.knowledge.finishBuild(FOLDER, ' Wrote the overview for every role. ')

    expect(message).toBe('Recorded. The advisers will read the new notes from their INDEX.md.')
    expect(knowledgeEntries(files)).toEqual([
      { folder: FOLDER, status: 'ready', startedAt: 1_000, finishedAt: 1_000, summary: 'Wrote the overview for every role.' }
    ])
    expect(notices).toEqual([{ title: 'Office: knowledge ready', body: 'shop' }])
  })

  it('lists the build in the snapshot', async () => {
    const { wiring } = setup({ folders: [FOLDER] })
    await wiring.start()
    await wiring.knowledge.startBuild(FOLDER)

    const snapshot = await wiring.snapshot()

    expect(snapshot.knowledge).toEqual([{ folder: FOLDER, status: 'building', startedAt: 1_000 }])
  })

  it('the Build knowledge IPC asks Jarvis and does not mark the folder building itself', async () => {
    const { wiring, files, askedJarvis } = setup({ folders: [FOLDER] })
    await wiring.start()

    const snapshot = (await invoke(IPC.officeBuildKnowledge, FOLDER)) as OfficeSnapshot

    expect(askedJarvis).toEqual([
      `Build the Office knowledge from ${FOLDER}: call office_build_knowledge with that folder and follow its instructions, then call office_knowledge_done.`
    ])
    expect(snapshot.knowledge).toEqual([])
    expect(files.has(KNOWLEDGE_PATH)).toBe(false)
  })

  it('refuses a missing folder, a blank or oversized folder, and one already building', async () => {
    const { wiring, files, askedJarvis } = setup({ folders: [FOLDER] })
    await wiring.start()

    await expect(invoke(IPC.officeBuildKnowledge, 'C:\\missing')).rejects.toThrow('The folder C:\\missing does not exist.')
    await expect(invoke(IPC.officeBuildKnowledge, '   ')).rejects.toThrow(/folder/)
    await expect(invoke(IPC.officeBuildKnowledge, `C:\\${'x'.repeat(500)}`)).rejects.toThrow(/folder/)
    expect(askedJarvis).toEqual([])

    // Case and a trailing separator name the same folder, so it counts as already building.
    files.set(
      KNOWLEDGE_PATH,
      JSON.stringify({ version: 1, entries: [{ folder: 'c:\\SRC\\shop\\', status: 'building', startedAt: 1 }] })
    )
    await expect(invoke(IPC.officeBuildKnowledge, FOLDER)).rejects.toThrow(
      'Jarvis is already building the knowledge for this folder.'
    )
    expect(askedJarvis).toEqual([])
  })

  it('says Jarvis could not be reached when the ask fails', async () => {
    const { wiring } = setup({ folders: [FOLDER], failAskJarvis: 'Jarvis is asleep' })
    await wiring.start()

    await expect(invoke(IPC.officeBuildKnowledge, FOLDER)).rejects.toThrow('Could not reach Jarvis: Jarvis is asleep')
  })
})

describe('createOfficeWiring repos', () => {
  it('adds a repo through deps.addRepo and saves its id in the office settings, without duplicates', async () => {
    const { wiring, files, addedRepoFolders } = setup({ newRepoId: 'repo-new' })
    await wiring.start()

    const snapshot = (await invoke(IPC.officeAddRepo, 'C:\\src\\shop')) as { repos: { id: string }[] }
    expect(addedRepoFolders).toEqual(['C:\\src\\shop'])
    expect(JSON.parse(files.get(CONFIG_PATH) ?? '{}').repoIds).toEqual(['repo-new'])
    expect(snapshot.repos.map((entry) => entry.id)).toEqual(['repo-new'])

    await invoke(IPC.officeAddRepo, 'C:\\src\\shop')
    expect(JSON.parse(files.get(CONFIG_PATH) ?? '{}').repoIds).toEqual(['repo-new'])
    expect(addedRepoFolders).toHaveLength(2)
  })

  it('removes a repo from the office list only, leaving it available in Code mode', async () => {
    const { wiring, files } = setup({ repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    await wiring.start()

    const snapshot = (await invoke(IPC.officeRemoveRepo, 'r1')) as {
      repos: { id: string }[]
      availableRepos: { id: string }[]
    }
    expect(JSON.parse(files.get(CONFIG_PATH) ?? '{}').repoIds).toEqual([])
    expect(snapshot.repos).toEqual([])
    expect(snapshot.availableRepos.map((entry) => entry.id)).toEqual(['r1'])
  })

  it('refuses an empty folder and ignores removing a repo that is not in the office list', async () => {
    const { wiring, files } = setup()
    await wiring.start()
    await expect(invoke(IPC.officeAddRepo, '')).rejects.toThrow(/folder/)
    await expect(invoke(IPC.officeRemoveRepo, 'nope')).resolves.toBeDefined()
    expect(files.get(CONFIG_PATH)).toBeUndefined()
  })
})
