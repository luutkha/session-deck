import { describe, expect, it, vi } from 'vitest'
import { basename, join, resolve, sep } from 'node:path'
import type { IncomingHttpHeaders } from 'node:http'
import type {
  OfficeConfigImportPreview,
  OfficeFlowPlan,
  OfficeFlowRoute,
  OfficeSettingsFile,
  OfficeSnapshot
} from '../../shared/officeTypes'
import { defaultOfficeSettingsFile } from '../../shared/officeWorkflow'
import type { MergeResult, Repo, RuntimeState, Session, TimelineTurn, Worktree } from '../../shared/types'
import { IPC } from '../../shared/ipc'
import type { SessionStore } from '../store/SessionStore'
import type { SessionController } from '../app/sessionController'
import type { OfficeReportDeps, OfficeWiring, OfficeWiringDeps, OfficeWiringIo } from './officeWiring'
import {
  createOfficeWiring,
  findDeveloper,
  readTaskReport,
  saveTaskReport,
  scopeBlockersFor,
  sessionOverrideFor
} from './officeWiring'
import type { OfficeTask } from './officeContract'
import { PM_ROUND_MS } from './officeWiringLogic'
import { createOfficeTasks } from './officeTasks'
import { buildConfigExport } from './officeConfigTransfer'
import { OFFICE_ROLE_HEADER, OFFICE_SESSION_HEADER } from './officeContract'
import type { McpTool } from '../jarvis/mcpProtocol'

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
const TEMPLATES_PATH = join(USER_DATA, 'office', 'templates.json')
const REPORTS_DIR = join(USER_DATA, 'office', 'reports')
const KNOWLEDGE_PATH = join(USER_DATA, 'office', 'knowledge.json')
const BUDGET_STATE_PATH = join(USER_DATA, 'office', 'budget-state.json')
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
  readonly createdAt?: number
  readonly updatedAt?: number
  readonly origin?: string
  readonly developerSession?: string
  readonly testerSession?: string
  readonly ticketId?: string
  readonly intent?: string
  readonly ownerRole?: string
  readonly stuck?: { readonly role: string; readonly message: string; readonly at: number; readonly count: number }
  readonly parentId?: string
  readonly repoId?: string
  readonly repoIds?: readonly string[]
  readonly heldFrom?: string
  readonly lastStep?: { readonly sessionId: string; readonly label: string; readonly prompt: string; readonly at: number }
  readonly report?: { readonly summary: string; readonly at: number; readonly read: boolean }
  readonly plan?: { readonly text: string; readonly at: number; readonly status: string; readonly feedback?: string }
  readonly landed?: { readonly at: number; readonly message: string }
  readonly events?: readonly { readonly at: number; readonly text: string }[]
  readonly dependsOn?: readonly string[]
  readonly paused?: { readonly reason: string; readonly at: number; readonly scope?: string }
  readonly priority?: number
  readonly test?: { readonly verdict: string; readonly summary: string; readonly at: number }
  readonly reviewed?: { readonly at: number }
  readonly budgetUsd?: number
  readonly testStale?: boolean
  readonly issue?: { readonly number: number; readonly url: string }
  readonly attempt?: number
  readonly queuedDeveloper?: { readonly name: string; readonly repoId?: string; readonly agent?: string; readonly at: number }
  readonly acceptance?: readonly string[]
  readonly review?: { readonly verdict: string; readonly summary: string; readonly at: number; readonly by: string }
  readonly pr?: {
    readonly url: string
    readonly number: number
    readonly state: string
    readonly checks: string
    readonly failing?: readonly string[]
    readonly checkedAt?: number
  }
  readonly budgetWarned?: boolean
  readonly briefPath?: string
  readonly flowRouteId?: string
  readonly flowStep?: number
  readonly flowRoute?: OfficeFlowRoute
  readonly flowVersion?: number
  readonly scope?: readonly string[]
  readonly scopeWait?: readonly string[]
  readonly syncBase?: { readonly at: number; readonly base: string }
  readonly size?: string
  readonly adviserCostUsd?: number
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
  /** When set, wait_for_session returns this text (the adviser did not finish => "still working"). */
  readonly waitResult?: string
  /** When set, get_last_answer returns this text (e.g. its "no reply yet" screen dump). */
  readonly lastAnswer?: string
  /** D122: get_last_answer returns these in order (the last one repeats), e.g. "no conversation" then the reply. */
  readonly lastAnswers?: readonly string[]
  /** When set, the first wait_for_session blocks until the test calls releaseWait(). */
  readonly holdFirstWait?: boolean
  /** The merge Code mode would report; a plain success when absent. */
  readonly mergeResult?: MergeResult
  /** When set, mergeWorktree throws: the failure must be noted and rethrown. */
  readonly failMerge?: string
  /** How long the fake merge takes: parallel lands must still run one at a time. */
  readonly mergeDelayMs?: number
  /** When set, runGh rejects (gh is not installed or not signed in). */
  readonly failGh?: string
  /** What the fake gh prints (the issues JSON). */
  readonly ghStdout?: string
  /** D120: a per-call gh fake, for a test that must answer `pr create` and `pr view` differently. */
  readonly gh?: (cwd: string, args: readonly string[]) => string | Promise<string>
  /** When set, the phone page's listen throws (the port is taken). */
  readonly failRemote?: boolean
  /** When set, createSession throws (an adviser cannot start: the failure must reach the banner). */
  readonly failCreateSession?: string
  /** The timeline turns per session, for a task's cost. */
  readonly turns?: Readonly<Record<string, readonly TimelineTurn[]>>
  /** D106: the path the fake Save dialog returns (undefined = the person cancelled). */
  readonly saveFile?: string
  /** D106: the path the fake Open dialog returns (undefined = the person cancelled). */
  readonly openFile?: string
  /** D107: what the fake git answers (undefined/null = no git or no repo). */
  readonly git?: (cwd: string, args: readonly string[]) => string | null
  /** Files already on disk before the wiring is built (budget-state.json is read at creation, not at start). */
  readonly initialFiles?: readonly (readonly [string, string])[]
  /** D120: extra io fakes (worktree setup, brief cleanup) layered over the in-memory defaults. */
  readonly io?: Partial<OfficeWiringIo>
  /** D143: when each session last printed (the hang check); absent = unknown. */
  readonly lastOutputAt?: Readonly<Record<string, number>>
  /** D143: Claude's 5-hour window reset (epoch ms), or null. */
  readonly claudeResetAt?: number | null
  /** D144: the settings a brand-new office starts with (index.ts passes Economy). */
  readonly newOfficeSettings?: () => OfficeSettingsFile
}

function turn(sessionId: string, startedAt: number, costUsd: number | null): TimelineTurn {
  return {
    id: `${sessionId}-${startedAt}`,
    sessionId,
    prompt: '',
    startedAt,
    endedAt: startedAt + 1,
    end: 'finished',
    costUsd,
    neededYou: false
  }
}

function setup(options: SetupOptions = {}) {
  const files = new Map<string, string>(options.initialFiles ?? [])
  const dirs: string[] = []
  const folders = new Set<string>(options.folders ?? [])
  const errors: string[] = []
  const notices: { readonly title: string; readonly body: string }[] = []
  const sounds: string[] = []
  const broadcasts: { readonly channel: string; readonly args: readonly unknown[] }[] = []
  const revived: string[] = []
  const restarted: string[] = []
  const sleeping = new Set<string>()
  const addedRepoFolders: string[] = []
  const askedJarvis: string[] = []
  const worktreesCreated: { readonly repoId: string; readonly name: string }[] = []
  const mergedWorktrees: string[] = []
  const removedWorktrees: string[] = []
  const closedSessions: string[] = []
  const removedSessions: string[] = []
  const ghCalls: { readonly cwd: string; readonly args: readonly string[] }[] = []
  const gitCalls: { readonly cwd: string; readonly args: readonly string[] }[] = []
  const openedExternal: string[] = []
  const openedPaths: string[] = []
  const timers: { readonly callback: () => void; readonly ms: number }[] = []
  const firedTimers = new Set<number>()
  let activeMerges = 0
  let peakMerges = 0
  const remoteListens: { readonly port: number; readonly host: string }[] = []
  const created: { readonly cwd: string; readonly name: string; readonly agent?: string; readonly officeRole?: string; readonly worktreeId?: string }[] = []
  const toolCalls: { readonly name: string; readonly args: Readonly<Record<string, unknown>> }[] = []
  const saveDefaults: string[] = []
  const listeners: (() => void)[] = []
  let sessions: readonly Session[] = options.sessions ?? []
  let repos: readonly Repo[] = options.repos ?? []
  let worktrees: readonly Worktree[] = options.worktrees ?? []
  let runtimes: Readonly<Record<string, RuntimeState>> = options.runtimes ?? {}
  let stopped = 0
  let remoteStops = 0
  let hostTools: ((headers?: IncomingHttpHeaders) => readonly McpTool[]) | null = null
  let held = false
  let lastAnswerReads = 0
  let releaseWait: (() => void) | null = null

  const io: Partial<OfficeWiringIo> = {
    readFile: async (path) => files.get(path) ?? null,
    readFileSync: (path) => files.get(path) ?? null,
    writeFile: async (path, text) => {
      files.set(path, text)
    },
    readdir: async () => [],
    exists: async (path) => folders.has(path),
    fileExists: async (path) => files.has(path),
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
    // Timers are only recorded: a test fires the one it means to exercise (the snapshot throttle never fires here).
    setTimeout: (callback, ms) => {
      timers.push({ callback, ms })
      return timers.length as unknown as ReturnType<typeof setTimeout>
    },
    clearTimeout: () => {},
    // D122: the ask re-reads at once in tests (no real pause).
    sleep: async () => {},
    startServer: async (serverOptions) => {
      hostTools = serverOptions.tools
      return {
        port: 4321,
        stop: async () => {
          stopped += 1
        }
      }
    },
    randomBytes: (count) => Buffer.alloc(count, 7),
    lanAddresses: () => ['192.168.1.5'],
    createRemoteServer: () => ({
      listen: async (port, host) => {
        if (options.failRemote === true) throw new Error('listen EADDRINUSE')
        remoteListens.push({ port, host })
      },
      close: async () => {
        remoteStops += 1
      }
    }),
    ...options.io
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
      if (options.failCreateSession !== undefined) throw new Error(options.failCreateSession)
      created.push(input)
      const made = session({
        id: 'created-1',
        name: input.name,
        cwd: input.cwd,
        ...(input.agent !== undefined ? { agent: input.agent as Session['agent'] } : {}),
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
    },
    sleepSession: (id: string) => {
      sleeping.add(id)
    }
  } as unknown as Pick<
    SessionController,
    'createSession' | 'reopenSession' | 'wakeSession' | 'resumeInBackground' | 'restartSession' | 'sleepSession'
  >

  const deps: OfficeWiringDeps = {
    userDataDir: USER_DATA,
    store,
    controller,
    getRuntime: (id: string): RuntimeState | undefined => runtimes[id],
    runJarvisTool: async (name, args) => {
      toolCalls.push({ name, args })
      if (name === 'send_prompt' && options.failSendPrompt !== undefined) throw new Error(options.failSendPrompt)
      if (name === 'send_prompt' && options.sendPromptResult !== undefined) return options.sendPromptResult
      if (name === 'wait_for_session') {
        if (options.holdFirstWait === true && !held) {
          held = true
          await new Promise<void>((done) => {
            releaseWait = done
          })
        }
        if (options.waitResult !== undefined) return options.waitResult
      }
      if (name === 'get_last_answer' && options.lastAnswers !== undefined && options.lastAnswers.length > 0) {
        const index = Math.min(lastAnswerReads, options.lastAnswers.length - 1)
        lastAnswerReads += 1
        return options.lastAnswers[index] ?? ''
      }
      if (name === 'get_last_answer' && options.lastAnswer !== undefined) return options.lastAnswer
      return 'the answer'
    },
    broadcast: (channel, ...args) => {
      broadcasts.push({ channel, args })
    },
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
    mergeWorktree: async (worktreeId) => {
      mergedWorktrees.push(worktreeId)
      activeMerges += 1
      peakMerges = Math.max(peakMerges, activeMerges)
      try {
        if (options.mergeDelayMs !== undefined) {
          await new Promise<void>((done) => setTimeout(done, options.mergeDelayMs))
        }
        if (options.failMerge !== undefined) throw new Error(options.failMerge)
        return options.mergeResult ?? { merged: true, message: `Merged ${worktreeId} into main.` }
      } finally {
        activeMerges -= 1
      }
    },
    removeWorktree: (id) => {
      removedWorktrees.push(id)
      // Code mode forgets the worktree and stops its sessions.
      worktrees = worktrees.filter((candidate) => candidate.id !== id)
      sessions = sessions.filter((candidate) => candidate.worktreeId !== id)
    },
    closeSession: (id) => {
      closedSessions.push(id)
      sessions = sessions.map((candidate) => (candidate.id === id ? { ...candidate, closedAt: 1_000 } : candidate))
    },
    removeSession: (id) => {
      removedSessions.push(id)
      sessions = sessions.filter((candidate) => candidate.id !== id)
    },
    runGh: async (cwd, args) => {
      ghCalls.push({ cwd, args })
      if (options.failGh !== undefined) throw new Error(options.failGh)
      if (options.gh !== undefined) return options.gh(cwd, args)
      return options.ghStdout ?? '[]'
    },
    turnsOf: (id) => options.turns?.[id] ?? [],
    // D107: a Cursor launch asks git for the repo's exclude file; null = no repo, so no child process ever starts.
    runGit: (cwd, args) => {
      gitCalls.push({ cwd, args })
      return options.git?.(cwd, args) ?? null
    },
    askJarvis: async (message) => {
      askedJarvis.push(message)
      if (options.failAskJarvis !== undefined) throw new Error(options.failAskJarvis)
    },
    // D106: the real Save/Open dialogs are Electron's; the tests answer them with the paths they name.
    dialogs: {
      chooseSaveFile: async (defaultName) => {
        saveDefaults.push(defaultName)
        return options.saveFile ?? null
      },
      chooseOpenFile: async () => options.openFile ?? null
    },
    // D120: the task link opens in the OS from main; the tests record what would have opened.
    shell: {
      openExternal: async (url) => {
        openedExternal.push(url)
      },
      openPath: async (path) => {
        openedPaths.push(path)
        return ''
      }
    },
    onError: (where, error) => {
      errors.push(`${where}: ${String(error)}`)
    },
    appVersion: '1.0.0',
    lastOutputAt: (id) => options.lastOutputAt?.[id],
    claudeResetAt: () => options.claudeResetAt ?? null,
    ...(options.newOfficeSettings !== undefined ? { newOfficeSettings: options.newOfficeSettings } : {})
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
    broadcasts,
    revived,
    restarted,
    /** D110: the controller's sleepSession calls (task-bound sessions are parked, never removed). */
    sleeping: () => [...sleeping],
    addedRepoFolders,
    askedJarvis,
    worktreesCreated,
    mergedWorktrees,
    removedWorktrees,
    closedSessions,
    removedSessions,
    ghCalls,
    gitCalls,
    openedExternal,
    openedPaths,
    remoteListens,
    created,
    toolCalls,
    saveDefaults,
    stopped: () => stopped,
    remoteStops: () => remoteStops,
    releaseWait: () => releaseWait?.(),
    peakMerges: () => peakMerges,
    /** Fires the recorded timers of one length (the 30 s budget check) once each and lets their async work finish. */
    async fireTimers(ms: number): Promise<void> {
      for (const [index, timer] of timers.entries()) {
        if (timer.ms !== ms || firedTimers.has(index)) continue
        firedTimers.add(index)
        timer.callback()
      }
      await tick(10)
    },
    /** D123: how many timers of one length were scheduled (a stopped timer reschedules none). */
    timerCount: (ms: number): number => timers.filter((timer) => timer.ms === ms).length,
    /** One Office tool as the session that owns `role`/+`sessionId` would call it (through the host's own headers). */
    async callTool(
      role: string,
      sessionId: string,
      name: string,
      args: Readonly<Record<string, unknown>> = {}
    ): Promise<string> {
      if (hostTools === null) throw new Error('the Office MCP host is not started')
      const headers: IncomingHttpHeaders = { [OFFICE_ROLE_HEADER]: role, [OFFICE_SESSION_HEADER]: sessionId }
      const tool = hostTools(headers).find((candidate) => candidate.name === name)
      if (tool === undefined) throw new Error(`the Office tool ${name} is not there`)
      return tool.run(args)
    },
    setSessions: (next: readonly Session[]) => {
      sessions = next
    },
    /** A test can put a session to work (start recovery leaves it alone) and then let it go idle for the watchdog. */
    setRuntime: (id: string, state: RuntimeState | undefined) => {
      const next: Record<string, RuntimeState> = { ...runtimes }
      if (state === undefined) delete next[id]
      else next[id] = state
      runtimes = next
    }
  }
}

/** The wiring whose handlers an invoke must reach; registerIpc imports Electron lazily, so the last one wins. */
let activeWiring: OfficeWiring | null = null

/** Lets the pending promises of a started ask run until it reaches its wait (no timers are involved). */
async function tick(times = 3): Promise<void> {
  for (let index = 0; index < times; index += 1) await new Promise((done) => setTimeout(done, 0))
}

/** The window's side of an IPC call: the handler registered by registerIpc (which imports Electron lazily). */
async function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
  // A previous test's wiring may have registered its handlers on a later tick; re-register this test's, then let
  // every pending lazy Electron import land so this one (registered last) is the handler that stays.
  // Twice: under load an older wiring's import can land during the first wait and overwrite this test's handlers;
  // the second round registers this wiring last again, after every older import has landed.
  for (let round = 0; round < 2; round += 1) {
    ipcHandlers.clear()
    activeWiring?.registerIpc()
    for (let tick = 0; tick < 10 || (ipcHandlers.get(channel) === undefined && tick < 200); tick += 1) {
      await new Promise((done) => setTimeout(done, 0))
    }
  }
  const handler = ipcHandlers.get(channel)
  if (handler === undefined) throw new Error(`IPC ${channel} was not registered`)
  return handler(undefined, ...args)
}

/**
 * D111: the Tech Lead only gets its brief when the PM transfers ownership with office_handoff (role techlead).
 * The test drives that tool as the PM session would, so the brief content stays covered.
 */
async function handOffToTechLead(
  harness: Pick<Awaited<ReturnType<typeof setup>>, 'callTool'>,
  taskId: string
): Promise<void> {
  await harness.callTool('pm', 'pm-1', 'office_handoff', {
    task_id: taskId,
    role: 'techlead',
    expected: 'Plan and split the task.',
    constraints: 'No adviser tour.'
  })
}

/** The last brief typed into the Tech Lead's session (the PM handoff). */
function techLeadPrompt(harness: Pick<Awaited<ReturnType<typeof setup>>, 'toolCalls'>): string {
  const sent = [...harness.toolCalls]
    .reverse()
    .find((call) => call.name === 'send_prompt' && call.args.session === 'tl-1')
  return String(sent?.args.text)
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

  it('gives an OpenCode developer the Office config (the shared server, its role and session in the headers)', async () => {
    const { wiring, files } = setup()
    await wiring.start()

    const extras = wiring.launchExtrasFor(session({ id: 'dev-1', name: 'Dev', officeRole: 'developer', agent: 'opencode' }))

    expect(extras.claudeArgs).toBeUndefined()
    const config = extras.opencodeConfig as {
      mcp: Record<string, { type: string; url: string; headers: Record<string, string> }>
      instructions: readonly string[]
    }
    expect(config.mcp.office?.type).toBe('remote')
    expect(config.mcp.office?.url).toContain('http://127.0.0.1:4321')
    expect(config.mcp.office?.headers['x-office-role']).toBe('developer')
    expect(config.mcp.office?.headers['x-office-session']).toBe('dev-1')
    // The session's prompt file is its instructions; the host wrote it.
    expect(config.instructions[0]).toContain('dev-1.md')
    expect([...files.keys()].some((path) => path.endsWith('dev-1.md'))).toBe(true)
  })

  it('gives an OpenCode adviser the Office config too (D108)', async () => {
    const { wiring, files } = setup()
    await wiring.start()

    const extras = wiring.launchExtrasFor(
      session({ id: 'ba-1', name: 'BA', officeRole: 'ba', agent: 'opencode', cwd: 'C:\\office\\workspace\\ba' })
    )

    expect(extras.claudeArgs).toBeUndefined()
    const config = extras.opencodeConfig as {
      mcp: Record<string, { type: string; headers: Record<string, string> }>
      instructions: readonly string[]
    }
    expect(config.mcp.office?.type).toBe('remote')
    expect(config.mcp.office?.headers['x-office-role']).toBe('ba')
    expect(config.mcp.office?.headers['x-office-session']).toBe('ba-1')
    expect([...files.keys()].some((path) => path.endsWith('ba-1.md'))).toBe(true)
  })

  it('gives an adviser --approve-mcps and its project files when it runs on Cursor (D108)', async () => {
    const { wiring } = setup()
    await wiring.start()

    const extras = wiring.launchExtrasFor(
      session({ id: 'a-2', name: 'SA', officeRole: 'sa', agent: 'cursor', cwd: 'C:\\office\\workspace\\sa' })
    )

    expect(extras.cursorArgs?.[0]).toBe('--approve-mcps')
    expect(extras.claudeArgs).toBeUndefined()
    expect(extras.opencodeConfig).toBeUndefined()
  })

  it('gives a Cursor developer --approve-mcps and writes its project files into its folder', async () => {
    const { wiring, files, dirs } = setup()
    await wiring.start()

    const extras = wiring.launchExtrasFor(
      session({ id: 'dev-1', name: 'Ada', officeRole: 'developer', agent: 'cursor', cwd: 'C:\\wt\\ada' })
    )

    expect(extras.cursorArgs?.[0]).toBe('--approve-mcps')
    expect(extras.claudeArgs).toBeUndefined()
    expect(extras.opencodeConfig).toBeUndefined()
    const mcp = files.get(join('C:\\wt\\ada', '.cursor', 'mcp.json')) ?? ''
    expect(mcp).toContain('"sessiondeck-office"')
    expect(mcp).toContain('"x-office-role": "developer"')
    expect(mcp).toContain('"x-office-session": "dev-1"')
    const rule = files.get(join('C:\\wt\\ada', '.cursor', 'rules', 'sessiondeck-office.mdc')) ?? ''
    expect(rule.startsWith('---\nalwaysApply: true\n---\n')).toBe(true)
    expect(dirs).toContain(join('C:\\wt\\ada', '.cursor', 'rules'))
    // A Cursor developer never gets Claude's per-session files.
    expect([...files.keys()].some((path) => path.endsWith('dev-1.json'))).toBe(false)
  })

  it('never gives a Cursor developer the Office (Claude) model or another agent model (D107)', async () => {
    const cursorDev = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer', agent: 'cursor', cwd: 'C:\\wt\\ada' })
    const { wiring, files } = setup({ sessions: [cursorDev] })
    files.set(CONFIG_PATH, settingsText({ model: 'opus', developer: { model: 'sonnet', extraInstructions: '', agent: 'claude' } }))
    await wiring.start()
    expect(wiring.launchExtrasFor(cursorDev).cursorArgs).toEqual(['--approve-mcps'])

    files.set(CONFIG_PATH, settingsText({ model: 'opus', developer: { model: 'gpt-5', extraInstructions: '', agent: 'cursor' } }))
    expect(wiring.launchExtrasFor(cursorDev).cursorArgs).toEqual(['--approve-mcps', '--model', 'gpt-5'])
  })

  it('keeps the Cursor files out of git through the repo exclude file', async () => {
    const { wiring, files } = setup({
      git: (_cwd, args) => (args.join(' ') === 'rev-parse --git-common-dir' ? '.git' : null)
    })
    await wiring.start()

    wiring.launchExtrasFor(session({ id: 'dev-1', name: 'Ada', officeRole: 'developer', agent: 'cursor', cwd: 'C:\\wt\\ada' }))

    expect(files.get(join('C:\\wt\\ada', '.git', 'info', 'exclude'))).toBe(
      '.cursor/mcp.json\n.cursor/rules/sessiondeck-office.mdc\n'
    )
  })

  it('reports a Cursor developer that starts without the Office tools', async () => {
    const { wiring, files, errors } = setup()
    files.set(join('C:\\wt\\ada', '.cursor', 'mcp.json'), '{ broken')
    await wiring.start()

    expect(
      wiring.launchExtrasFor(session({ id: 'dev-1', name: 'Ada', officeRole: 'developer', agent: 'cursor', cwd: 'C:\\wt\\ada' }))
    ).toEqual({})
    expect(errors.join('\n')).toMatch(/Ada started without the Office tools/)
    // The person's file is untouched.
    expect(files.get(join('C:\\wt\\ada', '.cursor', 'mcp.json'))).toBe('{ broken')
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
        controller: { restartSession: async () => {}, sleepSession: () => {} } as unknown as Pick<
          SessionController,
          'createSession' | 'reopenSession' | 'wakeSession' | 'resumeInBackground' | 'restartSession' | 'sleepSession'
        >,
        getRuntime: () => undefined,
        runJarvisTool: async () => '',
        broadcast: () => {},
        notify: () => {},
        playSound: () => {},
        addRepo: async (folder) => ({ id: 'r', name: 'r', path: folder }),
        createWorktree: async () => ({ worktreeId: 'w', path: 'C:\\w' }),
        mergeWorktree: async () => ({ merged: true, message: 'Merged.' }),
        removeWorktree: () => {},
        closeSession: () => {},
        removeSession: () => {},
        runGh: async () => '[]',
        turnsOf: () => [],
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
    // D110: the PM is the first adviser (it routes every new task).
    expect(snapshot.advisors.map((advisor) => advisor.role)).toEqual(['pm', 'techlead', 'ba', 'sa', 'dba', 'tester'])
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
        workflow: { intake: ['ba', 'sa', 'dba'], testBeforeDone: false, disabledRoles: ['sa'], routing: [], reviewer: '', approvePlan: false, reviewBeforeLand: false }
      })
    )
    await wiring.start()
    const snapshot = await wiring.snapshot()
    expect(snapshot.advisors.map((advisor) => advisor.role)).toEqual(['pm', 'techlead', 'ba', 'dba', 'tester', 'custom-qa'])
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

  it("shows what a task's developer spent, from the timeline turns inside its lifetime", async () => {
    const developer = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer' })
    const { wiring, files } = setup({
      sessions: [developer],
      turns: { 'dev-1': [turn('dev-1', 0, 9), turn('dev-1', 1_000, 0.5), turn('dev-1', 2_000, 0.25)] }
    })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1' })])
    await wiring.start()

    const snapshot = await wiring.snapshot()

    // The turn before the task existed and the one after "now" are not its work.
    expect(snapshot.tasks[0]?.costUsd).toBe(0.5)
  })
})

describe('createOfficeWiring submitTask', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  // D110: every new task goes to the PM first; the PM routes it on.
  const pm = session({ id: 'pm-1', name: 'Project Manager', officeRole: 'pm' })

  it('stores the task in planning and sends the prompt to the PM', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [pm, techLead] })
    await wiring.start()

    const snapshot = await wiring.submitTask({ title: 'Add dark mode', description: 'Follow the operating system theme.' })

    const [task] = readTasks(files)
    expect(task?.title).toBe('Add dark mode')
    expect(task?.status).toBe('planning')
    expect(task?.origin).toBe('user')
    expect(task?.notes).toContain('Sent to PM')
    expect(snapshot.tasks.map((view) => view.id)).toContain(task?.id)

    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sent).toHaveLength(1)
    expect(sent[0]?.args.session).toBe('pm-1')
    expect(sent[0]?.args.when).toBe('auto')
    expect(String(sent[0]?.args.text)).toContain('Add dark mode')
    // The send is recorded as the task's last step, so Retry can send the brief again.
    expect(task?.lastStep).toMatchObject({ sessionId: 'pm-1', label: 'Brief to PM' })
  })

  it('follows the workflow in the brief: every adviser with its hints, the always-consult list and the reviewer', async () => {
    const harness = setup({ sessions: [pm, techLead] })
    const { wiring, files } = harness
    files.set(
      CONFIG_PATH,
      settingsText({
        workflow: {
          intake: ['ba', 'dba'],
          testBeforeDone: false,
          disabledRoles: [],
          routing: [{ role: 'dba', keywords: ['sql'] }],
          reviewer: 'sa',
          approvePlan: false,
          reviewBeforeLand: false
        },
        templates: { ba: { title: 'Product Owner' } }
      })
    )
    await wiring.start()

    await wiring.submitTask({ title: 'Add dark mode', description: 'Follow the system theme.' })
    await handOffToTechLead(harness, readTasks(files)[0]?.id ?? '')

    const prompt = techLeadPrompt(harness)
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
    const harness = setup({ sessions: [pm, techLead] })
    const { wiring, files } = harness
    await wiring.start()

    await wiring.submitTask({ title: 'Add dark mode', description: 'Follow the system theme.' })
    await handOffToTechLead(harness, readTasks(files)[0]?.id ?? '')

    const prompt = techLeadPrompt(harness)
    expect(prompt).toContain('[hints: database, db, sql')
    expect(prompt).toContain('Tester (tester)')
    // D103: the old fixed intake is gone; an empty always-consult list adds no step at all.
    expect(prompt).not.toContain('Always consult first')
  })

  it('drops the test gate while the Tester is switched off', async () => {
    const harness = setup({ sessions: [pm, techLead] })
    const { wiring, files } = harness
    files.set(
      CONFIG_PATH,
      settingsText({
        workflow: {
          intake: [],
          testBeforeDone: true,
          disabledRoles: ['tester'],
          routing: [],
          reviewer: '',
          approvePlan: false,
          reviewBeforeLand: false
        }
      })
    )
    await wiring.start()

    await wiring.submitTask({ title: 'Add dark mode', description: 'Follow the system theme.' })
    await handOffToTechLead(harness, readTasks(files)[0]?.id ?? '')

    const prompt = techLeadPrompt(harness)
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

  it('uses the workflow prompt from the settings, with its placeholders filled', async () => {
    const harness = setup({ sessions: [pm, techLead], repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    const { wiring, files } = harness
    files.set(
      CONFIG_PATH,
      settingsText({
        repoIds: ['r1'],
        workflowPrompt: 'Custom flow for {{TASK_TITLE}} in {{REPOS}}\nTask {{TASK_ID}}.'
      })
    )
    await wiring.start()

    await wiring.submitTask({ title: 'Add dark mode', description: 'Follow the system theme.', repoId: 'r1' })
    await handOffToTechLead(harness, readTasks(files)[0]?.id ?? '')

    // D106: the person's own flow is the Tech Lead's whole message, not a wrapper around the built-in steps.
    const prompt = techLeadPrompt(harness)
    expect(prompt).toContain('Custom flow for Add dark mode in Repository: shop at C:\\src\\shop (id r1)')
    expect(prompt).toContain('Task generated-id.')
    expect(prompt).not.toContain('You own this task and the team.')
  })

  it('stores every repo of a task that spans several, the repoId argument first, and names them all in the brief', async () => {
    const { wiring, files, toolCalls } = setup({
      sessions: [techLead],
      repos: [repo('r1', 'shop', 'C:\\src\\shop'), repo('r2', 'blog', 'C:\\src\\blog'), repo('r3', 'api', 'C:\\src\\api')]
    })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1', 'r2', 'r3'] }))
    await wiring.start()

    await invoke(IPC.officeSubmitTask, 'Sync orders', 'Use the same order in both.', 'r3', {
      repoIds: ['r1', 'r2', 'r3']
    })

    const [task] = readTasks(files)
    expect(task?.repoId).toBe('r3')
    expect(task?.repoIds).toEqual(['r3', 'r1', 'r2'])
    const prompt = String(toolCalls.find((call) => call.name === 'send_prompt')?.args.text)
    expect(prompt).toContain(
      'Repositories (this task spans them): api at C:\\src\\api (id r3); shop at C:\\src\\shop (id r1); blog at C:\\src\\blog (id r2)'
    )
  })

  it('keeps every repo on a backlog task and sends nothing', async () => {
    const { wiring, files, toolCalls } = setup({
      sessions: [techLead],
      repos: [repo('r1', 'shop', 'C:\\src\\shop'), repo('r2', 'blog', 'C:\\src\\blog')]
    })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1', 'r2'] }))
    await wiring.start()

    await invoke(IPC.officeSubmitTask, 'Sync orders', 'Later.', null, { repoIds: ['r1', 'r2'], backlog: true })

    const [task] = readTasks(files)
    expect(task?.status).toBe('backlog')
    expect(task?.repoId).toBe('r1')
    expect(task?.repoIds).toEqual(['r1', 'r2'])
    expect(toolCalls.filter((call) => call.name === 'send_prompt')).toHaveLength(0)
  })

  it('refuses an unknown repo in the task repos, before storing anything', async () => {
    const { wiring, files, toolCalls } = setup({
      sessions: [techLead],
      repos: [repo('r1', 'shop', 'C:\\src\\shop'), repo('r2', 'blog', 'C:\\src\\blog')]
    })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    await wiring.start()

    await expect(
      invoke(IPC.officeSubmitTask, 'Sync orders', 'Both.', null, { repoIds: ['r1', 'r2'] })
    ).rejects.toThrow('That repository is not one of the office repos.')
    expect(readTasks(files)).toEqual([])
    expect(toolCalls.filter((call) => call.name === 'send_prompt')).toHaveLength(0)
  })

  it('notes the failure and throws when the PM cannot be reached', async () => {
    const { wiring, files } = setup({ sessions: [pm, techLead], failSendPrompt: 'session is closed' })
    await wiring.start()

    await expect(wiring.submitTask({ title: 'Add dark mode', description: 'Follow the system theme.' })).rejects.toThrow(
      /Could not send the task/
    )

    const [task] = readTasks(files)
    // The task stays planning: the PM never saw it, so it must not look delivered.
    expect(task?.status).toBe('planning')
    expect(task?.notes.some((note) => note === 'Could not reach PM: session is closed')).toBe(true)
  })

  it('treats a folder-trust refusal returned as text as a failed send', async () => {
    const refusal =
      '"Project Manager" is asking whether to trust its folder. Nothing was typed. Ask the user, then answer with press_keys (Enter = the highlighted option), and send the prompt again.'
    const { wiring, files } = setup({ sessions: [pm, techLead], sendPromptResult: refusal })
    await wiring.start()

    await expect(wiring.submitTask({ title: 'Add dark mode', description: 'Follow the system theme.' })).rejects.toThrow(
      /Could not send the task/
    )

    const [task] = readTasks(files)
    expect(task?.status).toBe('planning')
    expect(
      task?.notes.some(
        (note) => note.startsWith('Could not reach PM: ') && note.includes('asking whether to trust its folder')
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
  // D111: cancel and reopen notices go through the PM now, not the Tech Lead.
  const pm = session({ id: 'pm-1', name: 'Project Manager', officeRole: 'pm' })

  const STEP = { sessionId: 'dev-1', label: 'Assignment to Ada', prompt: 'Build the theme switch.', at: 5 }

  it('retries the last step in its own session, waking it first, and keeps that step for the next retry', async () => {
    const { wiring, files, toolCalls, revived } = setup({ sessions: [techLead, developer] })
    // D143: auto-continue after a restart is on by default; off here so only the Retry types.
    files.set(CONFIG_PATH, settingsText({ recovery: { autoContinueAfterRestart: false } }))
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

  it('cancels the task, notes who did it and tells the owner (PM), never the developer', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [pm, techLead, developer] })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1' })])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'cancel')

    const task = readTasks(files)[0]
    expect(task?.status).toBe('cancelled')
    expect(task?.notes).toContain('Cancelled by the user')
    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    // D119: the cancelled task's developer is only stopped (Esc), the owner hears about the cancel once.
    expect(sent.map((call) => call.args.session)).toEqual(['pm-1'])
    expect(String(sent[0]?.args.text)).toContain('cancelled by the user')
  })

  it('keeps the cancel when a notice cannot be sent', async () => {
    const { wiring, files, errors } = setup({ sessions: [pm, techLead], failSendPrompt: 'session is gone' })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'planning' })])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'cancel')

    expect(readTasks(files)[0]?.status).toBe('cancelled')
    expect(errors.join('\n')).toMatch(/cancel notice/)
  })

  it('cancels pressing Esc in the developer session before the one owner notice is sent', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [pm, techLead, developer] })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1' })])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'cancel')

    const calls = toolCalls.filter((call) => call.name === 'press_keys' || call.name === 'send_prompt')
    expect(calls[0]?.name).toBe('press_keys')
    expect(calls[0]?.args.session).toBe('dev-1')
    expect(calls[0]?.args.keys).toEqual(['esc'])
    expect(calls.filter((call) => call.name === 'send_prompt')).toHaveLength(1)
    expect(calls[1]?.args.session).toBe('pm-1')
  })

  it('withdraws the open questions of the cancelled task and of its sub-tasks', async () => {
    const { wiring, files } = setup({ sessions: [techLead] })
    writeTasks(files, [
      storedTask({ id: 'p-1', title: 'Dark mode', status: 'pending-question', heldFrom: 'in-progress' }),
      storedTask({ id: 'c-1', title: 'Theme', status: 'pending-question', heldFrom: 'assigned', parentId: 'p-1' }),
      storedTask({ id: 'other', title: 'Other', status: 'pending-question', heldFrom: 'assigned' })
    ])
    writeQuestions(files, [
      { id: 'q1', task: 'p-1', text: 'Which theme?' },
      { id: 'q2', task: 'c-1', text: 'Which default?' },
      { id: 'q3', task: 'other', text: 'A question for another task' }
    ])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 'p-1', 'cancel')

    const questions = (JSON.parse(files.get(QUESTIONS_PATH) ?? '{}') as {
      questions: { id: string; status: string; answer?: string }[]
    }).questions
    const byId = new Map(questions.map((question) => [question.id, question]))
    expect(byId.get('q1')?.status).toBe('withdrawn')
    expect(byId.get('q2')?.status).toBe('withdrawn')
    expect(byId.get('q1')?.answer).toBe('Withdrawn: the task was cancelled')
    // Another task's question is not the cancelled task's to close.
    expect(byId.get('q3')?.status).toBe('open')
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

  it('D145: writes reports/<id>.md, marks unread and notes it, without sound or desktop notice', async () => {
    const { deps, files, notices, sounds, tasks } = reportHarness()

    await saveTaskReport(deps, 't-1', MARKDOWN)

    const reportPath = join(REPORTS_DIR, 't-1.md')
    expect(files.get(reportPath)).toBe(`${MARKDOWN}\n`)
    const task = await tasks.get('t-1')
    expect(task?.report).toEqual({ summary: 'Implemented the dark theme. 48 unit tests pass.', at: 2_000, read: false })
    expect(task?.notes).toContain('Report ready')
    expect(notices).toEqual([])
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

  it('creates an OpenCode developer when that agent is asked for, and shows it in the snapshot', async () => {
    const { wiring, created } = setup()
    await wiring.start()

    const snapshot = (await invoke(IPC.officeCreateDeveloper, 'Ada', null, null, 'opencode')) as OfficeSnapshot

    expect(created[0]).toMatchObject({ name: 'Ada', agent: 'opencode', officeRole: 'developer' })
    expect(snapshot.developers[0]?.agent).toBe('opencode')
  })

  it('creates a Cursor developer when that agent is asked for, and shows it in the snapshot', async () => {
    const { wiring, created } = setup()
    await wiring.start()

    const snapshot = (await invoke(IPC.officeCreateDeveloper, 'Ada', null, null, 'cursor')) as OfficeSnapshot

    expect(created[0]).toMatchObject({ name: 'Ada', agent: 'cursor', officeRole: 'developer' })
    expect(snapshot.developers[0]?.agent).toBe('cursor')
    // Its launch extras ask Cursor to approve the Office server.
    const extras = wiring.launchExtrasFor(session({ id: 'created-1', name: 'Ada', officeRole: 'developer', agent: 'cursor' }))
    expect(extras.cursorArgs?.[0]).toBe('--approve-mcps')
  })

  it('refuses an agent the contract does not know', async () => {
    const { wiring, created } = setup()
    await wiring.start()

    await expect(invoke(IPC.officeCreateDeveloper, 'Ada', null, null, 'gemini')).rejects.toThrow(
      /Invalid developer agent/
    )
    expect(created).toEqual([])
  })

  it('starts a Tech Lead developer on the Developer settings agent', async () => {
    const { wiring, files, created, callTool } = setup({ sessions: [techLead] })
    files.set(CONFIG_PATH, settingsText({ developer: { model: '', extraInstructions: '', agent: 'opencode' } }))
    await wiring.start()

    await callTool('techlead', 'tl-1', 'office_create_developer', { name: 'Ada' })

    expect(created.find((entry) => entry.officeRole === 'developer')?.agent).toBe('opencode')
  })

  it('keeps advisers on Claude even when the Developer settings ask for OpenCode', async () => {
    const { wiring, files, created } = setup({ sessions: [techLead] })
    files.set(CONFIG_PATH, settingsText({ developer: { model: '', extraInstructions: '', agent: 'opencode' } }))
    await wiring.start()

    await invoke(IPC.officeStartAdvisors)

    expect(created.length).toBeGreaterThan(0)
    expect(created.every((entry) => entry.agent === 'claude')).toBe(true)
  })

  it('starts a BA on OpenCode when its template asks for it (D108)', async () => {
    const { wiring, files, created, dirs } = setup()
    files.set(
      CONFIG_PATH,
      settingsText({ templates: { ba: { agent: 'opencode', model: 'anthropic/claude-sonnet-4' } } })
    )
    await wiring.start()

    const snapshot = (await invoke(IPC.officeStartAdvisors)) as OfficeSnapshot

    const ba = created.find((entry) => entry.officeRole === 'ba')
    expect(ba).toMatchObject({ agent: 'opencode', cwd: join(USER_DATA, 'office', 'workspace', 'ba') })
    expect(dirs).toContain(join(USER_DATA, 'office', 'workspace', 'ba'))
    expect(snapshot.advisors.find((advisor) => advisor.role === 'ba')?.agent).toBe('opencode')
    // Its launch carries the shared Office server, and the template's model, in OpenCode's config.
    const extras = wiring.launchExtrasFor(
      session({
        id: 'created-1',
        name: 'Business Analyst',
        officeRole: 'ba',
        agent: 'opencode',
        cwd: join(USER_DATA, 'office', 'workspace', 'ba')
      })
    )
    const config = extras.opencodeConfig as { model?: string; mcp: Record<string, unknown> }
    expect(config.mcp.office).toBeDefined()
    expect(config.model).toBe('anthropic/claude-sonnet-4')
  })

  it('starts a Cursor Tech Lead in its own workspace folder and gives it the repos (D108)', async () => {
    const { wiring, files, created } = setup({ repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'], templates: { techlead: { agent: 'cursor' } } }))
    await wiring.start()

    await invoke(IPC.officeStartAdvisors)

    const techLeadSession = created.find((entry) => entry.officeRole === 'techlead')
    expect(techLeadSession).toMatchObject({
      agent: 'cursor',
      cwd: join(USER_DATA, 'office', 'workspace', 'techlead')
    })
    const extras = wiring.launchExtrasFor(
      session({
        id: 'created-1',
        name: 'Tech Lead',
        officeRole: 'techlead',
        agent: 'cursor',
        cwd: join(USER_DATA, 'office', 'workspace', 'techlead')
      })
    )
    expect(extras.cursorArgs).toEqual(['--approve-mcps', '--add-dir', 'C:\\src\\shop'])
  })

  it('replaces the BA session when its agent changes from Claude to OpenCode (D108)', async () => {
    const oldBa = session({ id: 'ba-old', name: 'Business Analyst', officeRole: 'ba' })
    const { wiring, files, created, removedSessions } = setup({ sessions: [oldBa] })
    files.set(CONFIG_PATH, settingsText({ templates: { ba: { agent: 'opencode' } } }))
    await wiring.start()

    await invoke(IPC.officeStartAdvisors)

    expect(removedSessions).toContain('ba-old')
    expect(created.find((entry) => entry.officeRole === 'ba')?.agent).toBe('opencode')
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
        workflow: { intake: [], testBeforeDone: false, disabledRoles: ['sa'], routing: [], reviewer: '', approvePlan: false, reviewBeforeLand: false }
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

describe('createOfficeWiring askRole', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const architect = session({ id: 'sa-1', name: 'Architect', officeRole: 'sa' })

  function asksTo(toolCalls: readonly { readonly name: string; readonly args: Readonly<Record<string, unknown>> }[]): number {
    return toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === 'sa-1').length
  }

  it('fails an ask that did not finish in time instead of reading the previous answer', async () => {
    const { wiring, callTool, toolCalls } = setup({
      sessions: [techLead, architect],
      waitResult: '"Architect" is still working after 300 s. Call wait_for_session again to keep waiting.'
    })
    await wiring.start()

    // D119: the asker hears "busy", never a previous turn's answer. The tool turns it into one line for the asker.
    const text = await callTool('techlead', 'tl-1', 'office_ask', { role: 'sa', question: 'Which stack?' })
    expect(text).toContain('Solution Architect is busy and did not answer within the wait')

    // The stale answer must never be read: that is how a previous question's answer leaked into a new one.
    expect(toolCalls.some((call) => call.name === 'get_last_answer')).toBe(false)
  })

  it('runs the asks to one adviser one at a time', async () => {
    const { wiring, files, callTool, toolCalls, releaseWait } = setup({
      sessions: [techLead, architect, session({ id: 'qa-1', name: 'QA', officeRole: 'custom-qa' })],
      holdFirstWait: true
    })
    files.set(
      CONFIG_PATH,
      settingsText({
        customRoles: [{ id: 'custom-qa', title: 'QA', summary: '', systemPrompt: '', hubFolder: 'qa', mayAsk: ['sa'] }]
      })
    )
    await wiring.start()

    const first = callTool('techlead', 'tl-1', 'office_ask', { role: 'sa', question: 'Which stack?' })
    await tick()
    const second = callTool('custom-qa', 'qa-1', 'office_ask', { role: 'sa', question: 'Which index?' })
    await tick()

    // The first ask still waits for its answer: the second must not be typed into the same turn.
    expect(asksTo(toolCalls)).toBe(1)

    releaseWait()
    await Promise.all([first, second])
    expect(asksTo(toolCalls)).toBe(2)
  })

  it('refuses an ask back to the role that is waiting for the caller', async () => {
    const { wiring, callTool, releaseWait } = setup({ sessions: [techLead, architect], holdFirstWait: true })
    await wiring.start()

    const first = callTool('techlead', 'tl-1', 'office_ask', { role: 'sa', question: 'Which stack?' })
    await tick()

    await expect(callTool('sa', 'sa-1', 'office_ask', { role: 'techlead', question: 'Which version?' })).rejects.toThrow(
      'techlead is waiting for your answer; answer it without asking it back.'
    )

    releaseWait()
    await expect(first).resolves.toContain('answers: the answer')
  })
})

describe('createOfficeWiring errors', () => {
  it('keeps the Office failures newest first and clears them on dismiss', async () => {
    const { wiring } = setup()
    // Not started: the host has no arguments, so the session would run without a single Office tool.
    for (let index = 1; index <= 21; index += 1) {
      wiring.launchExtrasFor(session({ id: `s-${index}`, name: `Session ${index}`, officeRole: 'techlead' }))
    }

    const snapshot = await wiring.snapshot()
    expect(snapshot.errors).toHaveLength(20)
    expect(snapshot.errors[0]).toMatchObject({ id: 'generated-id', at: 1_000, where: 'Office MCP server' })
    expect(snapshot.errors[0]?.message).toBe(
      'Session 21 started without the Office tools: the Office MCP server is not running.'
    )
    // Newest first: the first failure of the 21 is the one that fell off.
    expect(snapshot.errors.some((entry) => entry.message.startsWith('Session 1 '))).toBe(false)

    const dismissed = (await invoke(IPC.officeDismissErrors)) as OfficeSnapshot
    expect(dismissed.errors).toEqual([])
  })

  it('puts a team that could not start in the banner, not only in the log', async () => {
    const { wiring } = setup({ failCreateSession: 'claude is not installed' })
    await wiring.start()

    await expect(invoke(IPC.officeStartAdvisors)).resolves.toBeDefined()

    const snapshot = await wiring.snapshot()
    expect(snapshot.errors[0]).toMatchObject({ where: 'Start team' })
    expect(snapshot.errors[0]?.message).toContain('claude is not installed')
  })
})

describe('createOfficeWiring D104 task actions', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const developer = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer', worktreeId: 'wt-1' })
  // D111: a reopen goes back through the PM, which picks one owner again.
  const pm = session({ id: 'pm-1', name: 'Project Manager', officeRole: 'pm' })

  it('reopens a cancelled user task to planning and sends the brief to the PM again', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [pm, techLead] })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'cancelled' })])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'reopen')

    const task = readTasks(files)[0]
    expect(task?.status).toBe('planning')
    expect(task?.notes).toContain('Reopened by the user')
    expect(task?.notes).toContain('Sent to PM')
    expect(task?.events?.some((event) => event.text === 'Reopened: cancelled → planning')).toBe(true)
    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sent).toHaveLength(1)
    expect(sent[0]?.args.session).toBe('pm-1')
    const text = String(sent[0]?.args.text)
    expect(text).toContain('[Office] New task from the user (id t-1): Dark mode')
    expect(task?.lastStep).toMatchObject({ sessionId: 'pm-1', label: 'Brief to PM' })
  })

  it('asks the PM to route a reopened sub-task again', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [pm, techLead] })
    writeTasks(files, [
      storedTask({
        id: 'c-1',
        title: 'Theme switcher',
        status: 'cancelled',
        origin: 'techlead',
        parentId: 'p-1'
      })
    ])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 'c-1', 'reopen')

    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sent[0]?.args.session).toBe('pm-1')
    expect(String(sent[0]?.args.text)).toBe(
      '[Office] The user reopened task c-1 (Theme switcher); choose one owner again with office_handoff.'
    )
  })

  it('refuses to reopen a task that is not cancelled', async () => {
    const { wiring, files } = setup({ sessions: [techLead] })
    writeTasks(files, [
      storedTask({ id: 'done', title: 'Done', status: 'done', origin: 'techlead' }),
      storedTask({ id: 'live', title: 'Live', status: 'in-progress' })
    ])
    await wiring.start()

    await expect(invoke(IPC.officeTaskAction, 'done', 'reopen')).rejects.toThrow(/only a cancelled task/)
    await expect(invoke(IPC.officeTaskAction, 'live', 'reopen')).rejects.toThrow(/only a cancelled task/)
  })

  it('releases a hold without answers: the questions are withdrawn and the Tech Lead decides', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [techLead] })
    writeTasks(files, [
      storedTask({ id: 'p-1', title: 'Dark mode', status: 'pending-question', heldFrom: 'in-progress' }),
      storedTask({ id: 'c-1', title: 'Theme', status: 'pending-question', heldFrom: 'assigned', parentId: 'p-1' })
    ])
    writeQuestions(files, [
      { id: 'q1', task: 'p-1', text: 'Which theme wins?' },
      { id: 'q2', task: 'c-1', text: 'Should the old setting migrate?' }
    ])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 'p-1', 'release')

    const parent = readTasks(files).find((task) => task.id === 'p-1')
    expect(parent?.status).toBe('in-progress')
    expect(parent?.heldFrom).toBeUndefined()
    expect(parent?.notes).toContain('Hold released by the user')

    const questions = (JSON.parse(files.get(QUESTIONS_PATH) ?? '{}') as {
      questions: { id: string; status: string; answer?: string }[]
    }).questions
    for (const question of questions) {
      expect(question.status).toBe('withdrawn')
      expect(question.answer).toBe('Withdrawn: the person released the hold without answering')
    }

    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sent[0]?.args.session).toBe('tl-1')
    const text = String(sent[0]?.args.text)
    expect(text.startsWith('[Office] The person released the hold on task p-1 without answering:')).toBe(true)
    expect(text).toContain('- Which theme wins?')
    expect(text).toContain('- Should the old setting migrate?')
    expect(text).toContain('Decide with your best assumption, say which assumption in the task notes and the report, and continue.')
    expect(parent?.lastStep).toMatchObject({ label: 'Hold released' })
  })

  it('refuses to release a task that is not on hold', async () => {
    const { wiring, files } = setup({ sessions: [techLead] })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress' })])
    await wiring.start()

    await expect(invoke(IPC.officeTaskAction, 't-1', 'release')).rejects.toThrow(/only a task on hold/)
  })

  it('approves a waiting plan and tells the Tech Lead to start the developers', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [techLead] })
    writeTasks(files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'planning',
        plan: { text: '# Plan', at: 5, status: 'waiting' }
      })
    ])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'approve-plan')

    const task = readTasks(files)[0]
    expect(task?.plan).toEqual({ text: '# Plan', at: 5, status: 'approved' })
    expect(task?.notes).toContain('Plan approved by the user')
    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    expect(String(sent[0]?.args.text)).toBe(
      '[Office] The person approved your plan for task t-1. Continue: create and assign the developers.'
    )
    expect(task?.lastStep).toMatchObject({ label: 'Plan approved' })
  })

  it("sends the person's changes back to the Tech Lead", async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [techLead] })
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'planning', plan: { text: '# Plan', at: 5, status: 'waiting' } })
    ])
    await wiring.start()

    await invoke(IPC.officePlanFeedback, 't-1', '  Use Postgres, not SQLite.  ')

    const task = readTasks(files)[0]
    expect(task?.plan).toEqual({ text: '# Plan', at: 5, status: 'changes-requested', feedback: 'Use Postgres, not SQLite.' })
    expect(task?.notes).toContain('Plan changes requested')
    const text = String(toolCalls.find((call) => call.name === 'send_prompt')?.args.text)
    expect(text).toContain('[Office] The person asks for changes to your plan for task t-1:\nUse Postgres, not SQLite.')
    expect(text.endsWith('Revise the plan and send it again with office_submit_plan.')).toBe(true)
  })

  it('refuses plan feedback without a waiting plan, an empty text and an unknown task', async () => {
    const { wiring, files } = setup({ sessions: [techLead] })
    writeTasks(files, [
      storedTask({ id: 'no-plan', title: 'No plan', status: 'planning' }),
      storedTask({ id: 'approved', title: 'Approved', status: 'planning', plan: { text: '# P', at: 5, status: 'approved' } })
    ])
    await wiring.start()

    await expect(invoke(IPC.officePlanFeedback, 'no-plan', 'Change it.')).rejects.toThrow(/no plan waiting/)
    await expect(invoke(IPC.officePlanFeedback, 'approved', 'Change it.')).rejects.toThrow(/no plan waiting/)
    await expect(invoke(IPC.officePlanFeedback, 'nope', 'Change it.')).rejects.toThrow('No task with id nope.')
    await expect(invoke(IPC.officePlanFeedback, 'no-plan', '   ')).rejects.toThrow(/plan feedback/)
  })

  it('lands a review task through the developer worktree and records the merge', async () => {
    const { wiring, files, mergedWorktrees } = setup({
      sessions: [techLead, developer],
      mergeResult: { merged: true, message: 'Merged office-ada into main.' }
    })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'review', developerSession: 'dev-1' })])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'land')

    expect(mergedWorktrees).toEqual(['wt-1'])
    const task = readTasks(files)[0]
    expect(task?.landed).toEqual({ at: 1_000, message: 'Merged office-ada into main.' })
    expect(task?.notes).toContain('Landed: Merged office-ada into main.')
  })

  it('reports a conflict on the task and to the person', async () => {
    const { wiring, files } = setup({
      sessions: [techLead, developer],
      mergeResult: { merged: false, message: 'The merge was undone.', conflicts: ['src/a.ts', 'src/b.ts'] }
    })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'review', developerSession: 'dev-1' })])
    await wiring.start()

    await expect(invoke(IPC.officeTaskAction, 't-1', 'land')).rejects.toThrow(
      'The merge was undone. Conflicts: src/a.ts, src/b.ts'
    )
    const task = readTasks(files)[0]
    expect(task?.landed).toBeUndefined()
    expect(task?.notes).toContain('Land failed: The merge was undone. Conflicts: src/a.ts, src/b.ts')
  })

  it('refuses a task without a worktree, without the right status or already landed', async () => {
    const { wiring, files } = setup({
      sessions: [
        techLead,
        developer,
        session({ id: 'dev-plain', name: 'Grace', officeRole: 'developer' })
      ]
    })
    writeTasks(files, [
      storedTask({ id: 'no-dev', title: 'No developer', status: 'review' }),
      storedTask({ id: 'no-wt', title: 'No worktree', status: 'review', developerSession: 'dev-plain' }),
      storedTask({ id: 'early', title: 'Early', status: 'in-progress', developerSession: 'dev-1' }),
      storedTask({
        id: 'landed',
        title: 'Landed',
        status: 'done',
        developerSession: 'dev-1',
        landed: { at: 5, message: 'Merged before.' }
      })
    ])
    await wiring.start()

    await expect(invoke(IPC.officeTaskAction, 'no-dev', 'land')).rejects.toThrow(
      'This task has no developer worktree to merge.'
    )
    await expect(invoke(IPC.officeTaskAction, 'no-wt', 'land')).rejects.toThrow(
      'This task has no developer worktree to merge.'
    )
    await expect(invoke(IPC.officeTaskAction, 'early', 'land')).rejects.toThrow(/only work in review or done/)
    await expect(invoke(IPC.officeTaskAction, 'landed', 'land')).rejects.toThrow(/already landed/)
  })
})

describe('createOfficeWiring lessons', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const pm = session({ id: 'pm-1', name: 'Project Manager', officeRole: 'pm' })
  const MEMORY_PATH = join(HUB_ROOT, 'techlead', 'project-memory.md')

  it('saves the lessons of a closed task to the Tech Lead hub, dated and tagged with its repo', async () => {
    const { wiring, files, callTool } = setup({ sessions: [techLead], repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', origin: 'techlead', repoId: 'r1' })
    ])
    await wiring.start()

    await callTool('techlead', 'tl-1', 'office_set_task_status', {
      task_id: 't-1',
      status: 'done',
      lessons: ['Run the tests\nfirst.', 'Keep commits small.']
    })

    expect(files.get(MEMORY_PATH)).toBe(
      [
        '# Project memory (lessons from finished tasks)',
        '- 1970-01-01 [shop] Run the tests first.',
        '- 1970-01-01 [shop] Keep commits small.',
        ''
      ].join('\n')
    )
    const snapshot = await wiring.snapshot()
    expect(snapshot.lessonsCount).toBe(2)
  })

  it('counts a missing memory file as no lessons', async () => {
    const { wiring } = setup()
    await wiring.start()
    const snapshot = await wiring.snapshot()
    expect(snapshot.lessonsCount).toBe(0)
  })

  it('carries at most 8 lessons, only those sharing a word with the task (D144)', async () => {
    const harness = setup({ sessions: [pm, techLead] })
    const { wiring, files } = harness
    const lines = [
      ...Array.from({ length: 10 }, (_, index) => `- 2026-11-01 [general] theme lesson ${String(index + 1).padStart(2, '0')}`),
      '- 2026-11-02 [general] invoices need a totals row'
    ]
    files.set(MEMORY_PATH, ['# Project memory (lessons from finished tasks)', ...lines, ''].join('\n'))
    await wiring.start()

    await wiring.submitTask({ title: 'Add dark mode', description: 'Follow the system theme.' })
    // D104/D111: the lessons ride on the Tech Lead's brief, which the PM sends at the handoff.
    await handOffToTechLead(harness, readTasks(files)[0]?.id ?? '')

    const prompt = techLeadPrompt(harness)
    expect(prompt).toContain('Project memory (lessons from earlier tasks):')
    expect(prompt).toContain('theme lesson 10')
    expect(prompt).toContain('theme lesson 03')
    expect(prompt).not.toContain('theme lesson 02')
    expect(prompt).not.toContain('totals row')
  })
})

describe('createOfficeWiring phone answers', () => {
  const REMOTE_PATH = join(USER_DATA, 'office', 'remote.json')

  function remoteSettings(enabled: boolean, port = 47821): Record<string, unknown> {
    const parsed = JSON.parse(settingsText({ remoteAnswers: { enabled, port } })) as Record<string, unknown>
    // The file carries a version; the settings IPC payload is only the settings themselves.
    delete parsed.version
    return parsed
  }

  function savedToken(files: ReadonlyMap<string, string>): string {
    return (JSON.parse(files.get(REMOTE_PATH) ?? '{}') as { token?: string }).token ?? ''
  }

  it('starts the page on its port when enabled and shows one link per LAN address', async () => {
    const { wiring, files, remoteListens, remoteStops } = setup()
    files.set(CONFIG_PATH, settingsText({ remoteAnswers: { enabled: true, port: 47821 } }))
    await wiring.start()

    expect(remoteListens).toEqual([{ port: 47821, host: '0.0.0.0' }])
    const token = savedToken(files)
    expect(token.length).toBeGreaterThanOrEqual(32)
    const snapshot = await wiring.snapshot()
    expect(snapshot.remote).toEqual({ enabled: true, urls: [`http://192.168.1.5:47821/?t=${token}`] })

    await wiring.stop()
    expect(remoteStops()).toBe(1)
  })

  it('keeps the page off and writes no token while the setting is off', async () => {
    const { wiring, files, remoteListens } = setup()
    await wiring.start()

    const snapshot = await wiring.snapshot()
    expect(snapshot.remote).toEqual({ enabled: false, urls: [] })
    expect(remoteListens).toEqual([])
    expect(files.has(REMOTE_PATH)).toBe(false)
  })

  it('keeps a valid token from remote.json and replaces a broken one', async () => {
    const { wiring, files } = setup()
    files.set(CONFIG_PATH, settingsText({ remoteAnswers: { enabled: true, port: 47821 } }))
    files.set(REMOTE_PATH, JSON.stringify({ token: 'a'.repeat(40) }))
    await wiring.start()
    expect(savedToken(files)).toBe('a'.repeat(40))

    const second = setup()
    second.files.set(CONFIG_PATH, settingsText({ remoteAnswers: { enabled: true, port: 47821 } }))
    second.files.set(REMOTE_PATH, '{ not json')
    await second.wiring.start()
    expect(savedToken(second.files)).not.toBe('{ not json')
    expect(savedToken(second.files).length).toBeGreaterThanOrEqual(32)
  })

  it('restarts the page on a new port and stops it when switched off', async () => {
    const { wiring, files, remoteListens, remoteStops } = setup()
    files.set(CONFIG_PATH, settingsText({ remoteAnswers: { enabled: true, port: 47821 } }))
    await wiring.start()
    expect(remoteListens.map((listen) => listen.port)).toEqual([47821])

    await invoke(IPC.officeSetSettings, remoteSettings(true, 47822))
    expect(remoteListens.map((listen) => listen.port)).toEqual([47821, 47822])
    expect(remoteStops()).toBe(1)

    const snapshot = (await invoke(IPC.officeSetSettings, remoteSettings(false))) as OfficeSnapshot
    expect(snapshot.remote).toEqual({ enabled: false, urls: [] })
    expect(remoteStops()).toBe(2)
  })

  it('puts a page that cannot start in the error banner', async () => {
    const { wiring, files } = setup({ failRemote: true })
    files.set(CONFIG_PATH, settingsText({ remoteAnswers: { enabled: true, port: 47821 } }))
    await wiring.start()

    const snapshot = await wiring.snapshot()
    expect(snapshot.remote.enabled).toBe(false)
    expect(snapshot.remote.urls).toEqual([])
    expect(snapshot.remote.error).toContain('47821')
    expect(snapshot.errors[0]).toMatchObject({ where: 'Phone answers' })
    expect(snapshot.errors[0]?.message).toContain('EADDRINUSE')
  })
})

describe('createOfficeWiring D105 restart recovery', () => {
  const idle = session({ id: 'dev-idle', name: 'Idle', officeRole: 'developer' })
  const working = session({ id: 'dev-working', name: 'Working', officeRole: 'developer' })
  const STEP = (sessionId: string) => ({
    sessionId,
    label: 'Assignment',
    prompt: 'Build it.',
    at: 5
  })

  it('pauses the work nobody is doing, leaves a running turn alone and skips a task with no step', async () => {
    const { wiring, files } = setup({
      sessions: [idle, working],
      runtimes: { 'dev-working': { ...runtime('dev-working'), activity: 'working' } }
    })
    writeTasks(files, [
      storedTask({ id: 'idle', title: 'Idle task', status: 'in-progress', developerSession: 'dev-idle', lastStep: STEP('dev-idle') }),
      storedTask({ id: 'running', title: 'Running task', status: 'assigned', developerSession: 'dev-working', lastStep: STEP('dev-working') }),
      storedTask({ id: 'gone', title: 'Gone', status: 'review', developerSession: 'dev-left', lastStep: STEP('dev-left') }),
      storedTask({ id: 'no-step', title: 'No step', status: 'planning' }),
      storedTask({ id: 'done', title: 'Done', status: 'done', developerSession: 'dev-idle', lastStep: STEP('dev-idle') })
    ])
    await wiring.start()

    const byId = new Map(readTasks(files).map((task) => [task.id, task]))
    // Its session is idle: the turn is not running any more.
    expect(byId.get('idle')?.paused).toEqual({ reason: 'restart', at: 1_000 })
    expect(byId.get('idle')?.notes).toContain('Paused: the app restarted')
    // Still working, so nothing was lost.
    expect(byId.get('running')?.paused).toBeUndefined()
    // A session the store no longer knows is gone, not working.
    expect(byId.get('gone')?.paused).toEqual({ reason: 'restart', at: 1_000 })
    expect(byId.get('no-step')?.paused).toBeUndefined()
    expect(byId.get('done')?.paused).toBeUndefined()
  })

  it('pauses once per app run, not on a second start', async () => {
    const { wiring, files } = setup({ sessions: [idle] })
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'Idle task', status: 'in-progress', developerSession: 'dev-idle', lastStep: STEP('dev-idle') })
    ])
    await wiring.start()
    await wiring.start()
    const task = readTasks(files)[0]
    expect(task?.notes.filter((note) => note === 'Paused: the app restarted')).toHaveLength(1)
  })
})

describe('createOfficeWiring D105 continue and budget', () => {
  const developer = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer' })
  const STEP = { sessionId: 'dev-1', label: 'Assignment to Ada', prompt: 'Build the theme switch.', at: 5 }

  it('continues a paused task: the pause is cleared and the last step resent', async () => {
    const { wiring, files, toolCalls, revived } = setup({ sessions: [developer] })
    files.set(CONFIG_PATH, settingsText({ recovery: { autoContinueAfterRestart: false } }))
    writeTasks(files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        developerSession: 'dev-1',
        lastStep: STEP,
        paused: { reason: 'restart', at: 3 }
      })
    ])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'continue')

    const task = readTasks(files)[0]
    expect(task?.paused).toBeUndefined()
    expect(task?.notes).toContain('Continued by the user')
    expect(revived).toContain('dev-1')
    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sent).toHaveLength(1)
    expect(String(sent[0]?.args.text)).toBe('[Office] Retry of the last step: Build the theme switch.')
    expect(task?.lastStep).toEqual(STEP)
  })

  it('raises a budget-paused task cap to its spend plus one more per-task budget', async () => {
    const { wiring, files } = setup({
      sessions: [developer],
      turns: { 'dev-1': [turn('dev-1', 5, 0.15)] }
    })
    files.set(CONFIG_PATH, settingsText({ budget: { perTaskUsd: 0.1, perDayUsd: 0 } }))
    writeTasks(files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        developerSession: 'dev-1',
        lastStep: STEP,
        paused: { reason: 'budget', at: 3 }
      })
    ])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'continue')

    const task = readTasks(files)[0]
    expect(task?.paused).toBeUndefined()
    // 0.15 spent + 0.10 of new room.
    expect(task?.budgetUsd).toBeCloseTo(0.25)
  })

  it('refuses to continue a task that is not paused', async () => {
    const { wiring, files } = setup({ sessions: [developer] })
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'Live', status: 'in-progress' }),
      storedTask({ id: 't-2', title: 'Paused, no step', status: 'in-progress', paused: { reason: 'restart', at: 2 } })
    ])
    await wiring.start()

    await expect(invoke(IPC.officeTaskAction, 't-1', 'continue')).rejects.toThrow('Task t-1 is not paused.')
    // A pause with nothing to resend is not cleared: the task must not look active again.
    await expect(invoke(IPC.officeTaskAction, 't-2', 'continue')).rejects.toThrow('Nothing to resume yet for this task.')
    expect(readTasks(files).find((task) => task.id === 't-2')?.paused).toEqual({ reason: 'restart', at: 2 })
  })

  it('pauses the task and its active sub-tasks at the task cap, stops the developers and announces it', async () => {
    const second = session({ id: 'dev-2', name: 'Grace', officeRole: 'developer' })
    const { wiring, files, notices, sounds, toolCalls, fireTimers } = setup({
      sessions: [developer, second],
      turns: { 'dev-1': [turn('dev-1', 5, 0.15)] }
    })
    files.set(CONFIG_PATH, settingsText({ budget: { perTaskUsd: 0.1, perDayUsd: 0 } }))
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1' }),
      storedTask({ id: 'c-1', title: 'Theme switch', status: 'assigned', parentId: 't-1', developerSession: 'dev-2' }),
      storedTask({ id: 'c-done', title: 'Finished part', status: 'done', parentId: 't-1' })
    ])
    await wiring.start()

    await fireTimers(30_000)

    const byId = new Map(readTasks(files).map((task) => [task.id, task]))
    expect(byId.get('t-1')?.paused).toEqual({ reason: 'budget', at: 1_000, scope: 'task' })
    expect(byId.get('c-1')?.paused).toEqual({ reason: 'budget', at: 1_000, scope: 'task' })
    expect(byId.get('c-done')?.paused).toBeUndefined()
    // Esc stops each developer whose task the budget stopped.
    expect(toolCalls.filter((call) => call.name === 'press_keys').map((call) => call.args.session)).toEqual([
      'dev-1',
      'dev-2'
    ])
    expect(notices).toContainEqual({
      title: 'Office: budget reached',
      body: 'Dark mode — $0.15 / $0.10'
    })
    expect(sounds).toEqual(['office-question'])

    // A second check never pauses the same task again.
    await fireTimers(30_000)
    expect(readTasks(files).find((task) => task.id === 't-1')?.notes.filter((note) => note === 'Paused: the budget was reached')).toHaveLength(1)
  })

  it('continues past a day cap for the rest of the local day', async () => {
    const { wiring, files, fireTimers } = setup({
      sessions: [developer],
      runtimes: { 'dev-1': { ...runtime('dev-1'), activity: 'working' } },
      turns: { 'dev-1': [turn('dev-1', 5, 0.2)] }
    })
    files.set(CONFIG_PATH, settingsText({ budget: { perTaskUsd: 0, perDayUsd: 0.1 } }))
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1', lastStep: STEP })
    ])
    await wiring.start()

    await fireTimers(30_000)
    expect(readTasks(files)[0]?.paused).toEqual({ reason: 'budget', at: 1_000, scope: 'day' })

    await invoke(IPC.officeTaskAction, 't-1', 'continue')
    expect(readTasks(files)[0]?.paused).toBeUndefined()

    // The day is still over its cap, but the person allowed it: today is not paused again.
    await fireTimers(30_000)
    expect(readTasks(files)[0]?.paused).toBeUndefined()
  })
})

describe('createOfficeWiring D105 quota', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const developer = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer' })
  const architect = session({ id: 'sa-1', name: 'Architect', officeRole: 'sa' })
  const STEP = { sessionId: 'dev-1', label: 'Assignment to Ada', prompt: 'Build it.', at: 5 }

  it("pauses the developer's task when Claude's usage limit cuts the turn", async () => {
    const { wiring, files } = setup({ sessions: [developer] })
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1' })
    ])
    await wiring.start()

    wiring.onUsageLimit('dev-1')
    await tick(10)

    const task = readTasks(files)[0]
    expect(task?.paused).toEqual({ reason: 'quota', at: 1_000 })
    expect(task?.notes).toContain("Paused: Claude's usage limit")
  })

  it('continues the quota-paused tasks in order when the window resets', async () => {
    const { wiring, files, revived, toolCalls } = setup({ sessions: [developer] })
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'One', status: 'in-progress', developerSession: 'dev-1', lastStep: STEP, paused: { reason: 'quota', at: 2 } }),
      storedTask({ id: 't-2', title: 'Two', status: 'review', developerSession: 'dev-1', lastStep: STEP, paused: { reason: 'budget', at: 3 } })
    ])
    await wiring.start()

    wiring.onQuotaReset()
    await tick(20)

    const byId = new Map(readTasks(files).map((task) => [task.id, task]))
    expect(byId.get('t-1')?.paused).toBeUndefined()
    // Only the quota pause is the window reset's to continue.
    expect(byId.get('t-2')?.paused).toEqual({ reason: 'budget', at: 3 })
    expect(revived).toEqual(['dev-1'])
    expect(toolCalls.filter((call) => call.name === 'send_prompt')).toHaveLength(1)
  })

  it('treats an ask cut by the usage limit as busy, not as a slow adviser', async () => {
    const { wiring, callTool, releaseWait } = setup({
      sessions: [techLead, architect],
      holdFirstWait: true,
      waitResult: '"Architect" is still working after 300 s. Call wait_for_session again to keep waiting.'
    })
    await wiring.start()

    const ask = callTool('techlead', 'tl-1', 'office_ask', { role: 'sa', question: 'Which stack?' })
    await tick()
    wiring.onUsageLimit('sa-1')
    releaseWait()

    // D119: the tool never retries an unanswered ask; the asker hears that the adviser is busy.
    await expect(ask).resolves.toContain('Solution Architect is busy and did not answer within the wait')
  })
})

describe('createOfficeWiring D105 cleanup', () => {
  const developer = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer', worktreeId: 'wt-1' })
  const plain = session({ id: 'dev-2', name: 'Grace', officeRole: 'developer' })

  function landedDone(id: string): Record<string, unknown> {
    return storedTask({
      id,
      title: 'Done work',
      status: 'done',
      developerSession: 'dev-1',
      landed: { at: 5, message: 'Merged into main.' }
    })
  }

  it('closes a clean developer, forgets its worktree and removes its override', async () => {
    const { wiring, files, removedWorktrees, closedSessions } = setup({
      sessions: [developer],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\one')]
    })
    files.set(CONFIG_PATH, settingsText({ cleanupDevelopers: false }))
    files.set(DEVELOPERS_PATH, JSON.stringify({ version: 1, developers: { 'dev-1': { model: 'opus', extraInstructions: '' } } }))
    writeTasks(files, [landedDone('t-1')])
    await wiring.start()

    await invoke(IPC.officeCleanupDeveloper, 'dev-1')

    expect(removedWorktrees).toEqual(['wt-1'])
    expect(closedSessions).toEqual([])
    expect(JSON.parse(files.get(DEVELOPERS_PATH) ?? '{}')).toEqual({ version: 1, developers: {} })
  })

  it('removes the session of a developer without a worktree (its card goes away)', async () => {
    const { wiring, files, removedWorktrees, closedSessions, removedSessions } = setup({ sessions: [plain] })
    files.set(CONFIG_PATH, settingsText({ cleanupDevelopers: false }))
    writeTasks(files, [storedTask({ id: 't-1', title: 'Done', status: 'done', developerSession: 'dev-2' })])
    await wiring.start()

    await invoke(IPC.officeCleanupDeveloper, 'dev-2')

    expect(removedSessions).toEqual(['dev-2'])
    expect(closedSessions).toEqual([])
    expect(removedWorktrees).toEqual([])
  })

  it('refuses a developer that still has work', async () => {
    const { wiring, files, removedWorktrees } = setup({
      sessions: [developer],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\one')]
    })
    files.set(CONFIG_PATH, settingsText({ cleanupDevelopers: false }))
    writeTasks(files, [storedTask({ id: 't-1', title: 'Live', status: 'in-progress', developerSession: 'dev-1' })])
    await wiring.start()

    await expect(invoke(IPC.officeCleanupDeveloper, 'dev-1')).rejects.toThrow(
      'This developer still has work: finish or cancel its tasks, and merge its done work first.'
    )
    expect(removedWorktrees).toEqual([])
  })

  it('D110: sleeps a developer when its task is cancelled and removes nothing', async () => {
    const { wiring, files, removedWorktrees, closedSessions, removedSessions, sleeping } = setup({
      sessions: [developer],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\one')]
    })
    files.set(CONFIG_PATH, settingsText({ cleanupDevelopers: true }))
    writeTasks(files, [storedTask({ id: 't-1', title: 'Live', status: 'in-progress', developerSession: 'dev-1' })])
    await wiring.start()
    expect(removedWorktrees).toEqual([])

    await invoke(IPC.officeTaskAction, 't-1', 'cancel')
    await tick(20)

    // D110: the ticket-bound session is parked (sleep), and auto-cleanup no longer removes it or its worktree.
    expect(sleeping()).toContain('dev-1')
    expect(removedWorktrees).toEqual([])
    expect(removedSessions).toEqual([])
    expect(closedSessions).toEqual([])
  })

  it('shows the cleanable flag on the developer card', async () => {
    const { wiring, files } = setup({ sessions: [developer], worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\one')] })
    files.set(CONFIG_PATH, settingsText({ cleanupDevelopers: false }))
    writeTasks(files, [landedDone('t-1')])
    await wiring.start()

    const snapshot = await wiring.snapshot()
    expect(snapshot.developers[0]?.cleanable).toBe(true)
  })
})

describe('createOfficeWiring D105 fresh adviser', () => {
  const architect = session({ id: 'sa-1', name: 'Architect', officeRole: 'sa' })

  it('forgets the adviser session and starts a new one from the same hub', async () => {
    const { wiring, files, removedSessions, created } = setup({ sessions: [architect] })
    await wiring.start()

    await invoke(IPC.officeFreshAdvisor, 'sa')

    expect(removedSessions).toEqual(['sa-1'])
    expect(created.at(-1)).toMatchObject({ officeRole: 'sa', name: 'Solution Architect' })
    const snapshot = await wiring.snapshot()
    expect(snapshot.advisors.find((advisor) => advisor.role === 'sa')?.session?.sessionId).toBe('created-1')
    // The knowledge hub and the project memory are not touched.
    expect(files.has(join(USER_DATA, 'office', 'hubs', 'sa', 'project-memory.md'))).toBe(false)
  })

  it('refuses a role that is not an active adviser', async () => {
    const { wiring, files } = setup({ sessions: [architect] })
    files.set(
      CONFIG_PATH,
      settingsText({ workflow: { ...defaultOfficeSettingsFile().workflow, disabledRoles: ['sa'] } })
    )
    await wiring.start()

    await expect(invoke(IPC.officeFreshAdvisor, 'sa')).rejects.toThrow('That role is not an active adviser.')
    await expect(invoke(IPC.officeFreshAdvisor, 'developer')).rejects.toThrow('That role is not an active adviser.')
  })

  it('reports a new session that could not start in the banner', async () => {
    const { wiring, errors } = setup({ sessions: [architect], failCreateSession: 'claude is missing' })
    await wiring.start()

    await expect(invoke(IPC.officeFreshAdvisor, 'sa')).rejects.toThrow('claude is missing')
    expect(errors.join('\n')).toMatch(/Fresh adviser/)
  })
})

describe('createOfficeWiring D105 parallel developers', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const first = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer', worktreeId: 'wt-1' })
  const second = session({ id: 'dev-2', name: 'Grace', officeRole: 'developer', worktreeId: 'wt-2' })

  function harness() {
    return setup({
      sessions: [techLead, first, second],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\one'), worktree('wt-2', 'r1', 'C:\\wt\\two')],
      mergeDelayMs: 5
    })
  }

  it('lands two tasks of one repo one at a time', async () => {
    const { wiring, files, peakMerges, mergedWorktrees } = harness()
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'One', status: 'review', developerSession: 'dev-1', repoId: 'r1' }),
      storedTask({ id: 't-2', title: 'Two', status: 'review', developerSession: 'dev-2', repoId: 'r1' })
    ])
    await wiring.start()

    await Promise.all([
      invoke(IPC.officeTaskAction, 't-1', 'land'),
      invoke(IPC.officeTaskAction, 't-2', 'land')
    ])

    expect(mergedWorktrees).toHaveLength(2)
    expect(peakMerges()).toBe(1)
  })

  it("marks the other open tests of the repo stale after a merge", async () => {
    const { wiring, files } = harness()
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'One', status: 'review', developerSession: 'dev-1', repoId: 'r1' }),
      storedTask({
        id: 't-2',
        title: 'Two',
        status: 'review',
        repoId: 'r1',
        test: { verdict: 'pass', summary: 'All green.', at: 4 }
      }),
      storedTask({ id: 'other-repo', title: 'Other', status: 'review', repoId: 'r2', test: { verdict: 'pass', summary: 'Green.', at: 4 } })
    ])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'land')

    const byId = new Map(readTasks(files).map((task) => [task.id, task]))
    expect(byId.get('t-2')?.testStale).toBe(true)
    expect(byId.get('t-2')?.notes).toContain('Test again: another branch was merged into the base')
    expect(byId.get('other-repo')?.testStale).toBeUndefined()
    expect(byId.get('t-1')?.landed).toBeDefined()
  })
})

describe('createOfficeWiring D105 review before merge', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const developer = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer', worktreeId: 'wt-1' })

  function reviewHarness() {
    const harness = setup({ sessions: [techLead, developer], worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\one')] })
    harness.files.set(
      CONFIG_PATH,
      settingsText({ workflow: { ...defaultOfficeSettingsFile().workflow, reviewBeforeLand: true } })
    )
    writeTasks(harness.files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'review', developerSession: 'dev-1' })])
    return harness
  }

  it('refuses a merge until the person marked the changes reviewed', async () => {
    const { wiring, mergedWorktrees } = reviewHarness()
    await wiring.start()

    await expect(invoke(IPC.officeTaskAction, 't-1', 'land')).rejects.toThrow(
      'Mark the changes reviewed before merging.'
    )
    expect(mergedWorktrees).toEqual([])
  })

  it('records the review and then lands', async () => {
    const { wiring, files, mergedWorktrees } = reviewHarness()
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'mark-reviewed')
    const reviewed = readTasks(files)[0]
    expect(reviewed?.reviewed).toEqual({ at: 1_000 })
    expect(reviewed?.notes).toContain('Changes reviewed by the user')

    await invoke(IPC.officeTaskAction, 't-1', 'land')
    expect(mergedWorktrees).toEqual(['wt-1'])
  })

  it('refuses to mark a task without a developer worktree reviewed', async () => {
    const { wiring, files } = setup({ sessions: [techLead] })
    writeTasks(files, [storedTask({ id: 't-1', title: 'No developer', status: 'review' })])
    await wiring.start()

    await expect(invoke(IPC.officeTaskAction, 't-1', 'mark-reviewed')).rejects.toThrow(
      'This task has no developer worktree to review.'
    )
  })
})

describe('createOfficeWiring D105 backlog', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const pm = session({ id: 'pm-1', name: 'Project Manager', officeRole: 'pm' })

  it('saves a backlog task without sending anything', async () => {
    const { wiring, files, toolCalls, created } = setup()
    // D145: auto-start is on by default; this D105 test covers the off switch (Auto-start backlog).
    files.set(CONFIG_PATH, settingsText({ workflow: { ...defaultOfficeSettingsFile().workflow, autoStartBacklog: false } }))
    await wiring.start()

    await invoke(IPC.officeSubmitTask, 'Later idea', 'Try it next week.', null, { backlog: true, priority: 2 })

    const [task] = readTasks(files)
    expect(task?.status).toBe('backlog')
    expect(task?.origin).toBe('user')
    expect(task?.priority).toBe(2)
    expect(task?.events?.map((event) => event.text)).toEqual(['Added to the backlog'])
    // Not even the team is started for a task nobody works on yet.
    expect(toolCalls).toEqual([])
    expect(created).toEqual([])
  })

  it('starts a backlog task: planning, then the brief to the PM', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [pm, techLead] })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Later idea', status: 'backlog' })])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'start')

    const task = readTasks(files)[0]
    expect(task?.status).toBe('planning')
    expect(task?.notes).toContain('Started by the user')
    expect(task?.notes).toContain('Sent to PM')
    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sent).toHaveLength(1)
    expect(sent[0]?.args.session).toBe('pm-1')
    expect(String(sent[0]?.args.text)).toContain('[Office] New task from the user (id t-1): Later idea')
  })

  it('refuses start on a task that is not in the backlog, and bad submit options', async () => {
    const { wiring, files } = setup({ sessions: [techLead] })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Live', status: 'in-progress' })])
    await wiring.start()

    await expect(invoke(IPC.officeTaskAction, 't-1', 'start')).rejects.toThrow('only a backlog task can be started')
    await expect(invoke(IPC.officeSubmitTask, 'T', 'D', null, { priority: 4 })).rejects.toThrow(/priority/)
    await expect(invoke(IPC.officeSubmitTask, 'T', 'D', null, { backlog: 'yes' })).rejects.toThrow(/backlog option/)
    await expect(invoke(IPC.officeSubmitTask, 'T', 'D', null, 'later')).rejects.toThrow(/object/)
  })

  it('sets a task priority and refuses a value outside 0..3', async () => {
    const { wiring, files } = setup()
    writeTasks(files, [storedTask({ id: 't-1', title: 'Prioritise me', status: 'planning' })])
    await wiring.start()

    await invoke(IPC.officeSetTaskPriority, 't-1', 3)
    expect(readTasks(files)[0]?.priority).toBe(3)
    await expect(invoke(IPC.officeSetTaskPriority, 't-1', 4)).rejects.toThrow('A task priority must be 0, 1, 2 or 3.')
  })
})

describe('createOfficeWiring D105 templates', () => {
  const TEMPLATES_PATH = join(USER_DATA, 'office', 'templates.json')

  it('saves a task as a template and serves it in the snapshot', async () => {
    const { wiring, files } = setup({ repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'Dark mode', description: 'Follow the system theme.', status: 'planning', repoId: 'r1', priority: 2 })
    ])
    await wiring.start()

    const snapshot = (await invoke(IPC.officeSaveTemplate, 't-1')) as OfficeSnapshot

    expect(JSON.parse(files.get(TEMPLATES_PATH) ?? '{}')).toEqual({
      version: 1,
      templates: [
        { id: 'generated-id', title: 'Dark mode', description: 'Follow the system theme.', repoId: 'r1', priority: 2 }
      ]
    })
    expect(snapshot.templates).toEqual([
      { id: 'generated-id', title: 'Dark mode', description: 'Follow the system theme.', repoId: 'r1', priority: 2 }
    ])
  })

  it('deletes a template and ignores an unknown id', async () => {
    const { wiring, files } = setup()
    const templates = [
      { id: 'keep', title: 'Keep', description: '' },
      { id: 'drop', title: 'Drop', description: '' }
    ]
    files.set(TEMPLATES_PATH, JSON.stringify({ version: 1, templates }))
    await wiring.start()

    const snapshot = (await invoke(IPC.officeDeleteTemplate, 'drop')) as OfficeSnapshot
    expect(snapshot.templates).toEqual([{ id: 'keep', title: 'Keep', description: '' }])
    await expect(invoke(IPC.officeDeleteTemplate, 'nope')).resolves.toBeDefined()
  })

  it('drops a broken stored template instead of failing the snapshot', async () => {
    const { wiring, files } = setup()
    files.set(
      TEMPLATES_PATH,
      JSON.stringify({ version: 1, templates: [{ id: 'ok', title: 'Good', description: '' }, { id: '', title: 'Bad' }] })
    )
    await wiring.start()

    const snapshot = await wiring.snapshot()
    expect(snapshot.templates).toEqual([{ id: 'ok', title: 'Good', description: '' }])
  })
})

describe('createOfficeWiring D105 release notes', () => {
  const REPORT = ['# Report', '', '## Summary', 'Added the dark theme.', '', '## What changed', '- The toggle.'].join('\n')

  function localDate(at: number): string {
    const date = new Date(at)
    const pad = (value: number): string => String(value).padStart(2, '0')
    return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  }

  it('builds the notes from the done reports, saves them and does not mark the inbox read', async () => {
    const { wiring, files } = setup({ repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    writeTasks(files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'done',
        repoId: 'r1',
        report: { summary: 'Added the dark theme.', at: 5, read: false }
      }),
      storedTask({
        id: 'later',
        title: 'Not yet',
        status: 'done',
        report: { summary: 'Future.', at: 9, read: false }
      })
    ])
    // The second report is after "now" (1_000), so the range leaves it out.
    const tasks = readTasks(files)
    files.set(TASKS_PATH, JSON.stringify({ version: 1, tasks: [{ ...tasks[0] }, { ...tasks[1], updatedAt: 2_000 }] }))
    files.set(join(REPORTS_DIR, 't-1.md'), `${REPORT}\n`)
    await wiring.start()

    const notes = (await invoke(IPC.officeReleaseNotes, 7)) as {
      markdown: string
      path: string
      taskCount: number
    }

    expect(notes.taskCount).toBe(1)
    expect(notes.markdown).toContain('# Release notes')
    expect(notes.markdown).toContain('## shop')
    expect(notes.markdown).toContain('### Dark mode')
    expect(notes.markdown).toContain('Added the dark theme.')
    expect(notes.path).toBe(join(USER_DATA, 'office', 'release-notes', `${localDate(1_000)}-7d.md`))
    expect(files.get(notes.path)).toBe(notes.markdown)
    // Building the notes reads the report file directly: the inbox dot is still there.
    expect(readTasks(files).find((task) => task.id === 't-1')?.report?.read).toBe(false)
  })

  it('refuses a range that is not 1..365 whole days', async () => {
    const { wiring } = setup()
    await wiring.start()
    await expect(invoke(IPC.officeReleaseNotes, 0)).rejects.toThrow(/1 to 365/)
    await expect(invoke(IPC.officeReleaseNotes, 2.5)).rejects.toThrow(/1 to 365/)
  })
})

describe('createOfficeWiring D105 GitHub issues', () => {
  const ISSUES = JSON.stringify([
    { number: 1, title: 'Crash on start', body: 'It crashes.', url: 'https://github.com/o/r/issues/1', labels: [{ name: 'bug' }] },
    { number: 2, title: 'Slow board', body: '', url: 'https://github.com/o/r/issues/2', labels: [] }
  ])

  function issueHarness(options: { readonly failGh?: string; readonly ghStdout?: string } = {}) {
    const harness = setup({
      repos: [repo('r1', 'shop', 'C:\\src\\shop'), repo('r2', 'blog', 'C:\\src\\blog')],
      ghStdout: options.ghStdout ?? ISSUES,
      ...(options.failGh !== undefined ? { failGh: options.failGh } : {})
    })
    // D145: auto-start is on by default; keep imported issues in the backlog for these D105/D120 tests.
    harness.files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'], workflow: { ...defaultOfficeSettingsFile().workflow, autoStartBacklog: false } }))
    return harness
  }

  it('makes backlog tasks from the issues and never duplicates them on a re-import', async () => {
    const { wiring, files, ghCalls } = issueHarness()
    await wiring.start()

    await invoke(IPC.officeImportIssues, 'r1')
    const first = readTasks(files)
    expect(first).toHaveLength(2)
    expect(first[0]).toMatchObject({
      title: 'Crash on start',
      status: 'backlog',
      origin: 'user',
      repoId: 'r1',
      issue: { number: 1, url: 'https://github.com/o/r/issues/1' }
    })
    expect(first[0]?.description).toContain('GitHub issue #1: https://github.com/o/r/issues/1')
    expect(first[0]?.description).toContain('Labels: bug')
    expect(ghCalls[0]?.cwd).toBe('C:\\src\\shop')

    await invoke(IPC.officeImportIssues, 'r1')
    expect(readTasks(files)).toHaveLength(2)
  })

  it('updates a backlog task whose issue changed, but never a task someone works on', async () => {
    const first = issueHarness()
    await first.wiring.start()
    await invoke(IPC.officeImportIssues, 'r1')

    // A second office over the same files, with the issue's title changed.
    const changed = issueHarness({
      ghStdout: JSON.stringify([
        { number: 1, title: 'Crash on start (fixed once)', body: 'It crashes.', url: 'https://github.com/o/r/issues/1', labels: [] }
      ])
    })
    for (const [path, text] of first.files) changed.files.set(path, text)
    await changed.wiring.start()
    await invoke(IPC.officeImportIssues, 'r1')

    const updated = readTasks(changed.files).find((task) => task.issue?.number === 1)
    expect(updated?.title).toBe('Crash on start (fixed once)')
  })

  it('says gh is not set up when it cannot run, and refuses a repo outside the office', async () => {
    const { wiring } = issueHarness({ failGh: 'gh: command not found' })
    await wiring.start()

    await expect(invoke(IPC.officeImportIssues, 'r1')).rejects.toThrow('GitHub CLI is not set up')
    await expect(invoke(IPC.officeImportIssues, 'r2')).rejects.toThrow('That repository is not one of the office repos.')
  })
})

describe('createOfficeWiring D105 Jarvis API', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })

  it('submits a task with a repo named case-insensitively', async () => {
    const { wiring, files } = setup({ sessions: [techLead], repos: [repo('r1', 'Shop', 'C:\\src\\shop')] })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    await wiring.start()

    const text = await wiring.jarvis.submitTask({ title: 'Dark mode', description: 'Theme.', repo: 'shop' })

    expect(text).toMatch(/^Task .+ was sent to PM\.$/)
    expect(readTasks(files)[0]?.repoId).toBe('r1')
  })

  it('saves a Jarvis task in the backlog when asked, and refuses an unknown repo', async () => {
    const { wiring, files, toolCalls } = setup({ repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    await wiring.start()

    const text = await wiring.jarvis.submitTask({ title: 'Later', description: 'Someday.', backlog: true })
    expect(text).toContain('is in the backlog')
    expect(readTasks(files)[0]?.status).toBe('backlog')
    expect(toolCalls).toEqual([])

    await expect(wiring.jarvis.submitTask({ title: 'X', description: 'Y', repo: 'nope' })).rejects.toThrow(
      'That repository is not one of the office repos.'
    )
  })

  it('lists the tasks one line each, with the pause, priority and cost badges', async () => {
    const { wiring, files } = setup({
      sessions: [session({ id: 'dev-1', name: 'Ada', officeRole: 'developer' })],
      turns: { 'dev-1': [turn('dev-1', 5, 0.5)] }
    })
    writeTasks(files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        developerSession: 'dev-1',
        updatedAt: 10,
        paused: { reason: 'restart', at: 3 },
        priority: 2
      }),
      storedTask({ id: 't-2', title: 'Backlog idea', status: 'backlog', updatedAt: 5 }),
      storedTask({ id: 't-3', title: 'Closed', status: 'done', updatedAt: 1 })
    ])
    await wiring.start()

    const open = await wiring.jarvis.listTasks(false)
    expect(open).toContain('t-1 [in-progress] Dark mode — paused: restart, priority 2, $0.50')
    expect(open).toContain('t-2 [backlog] Backlog idea — backlog')
    expect(open).not.toContain('t-3')

    const all = await wiring.jarvis.listTasks(true)
    expect(all).toContain('t-3 [done] Closed')
  })

  it('runs an action on a task named by its exact title and refuses an ambiguous title', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [techLead] })
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'planning', updatedAt: 10 }),
      storedTask({ id: 't-2', title: 'Same name', status: 'planning', updatedAt: 5 }),
      storedTask({ id: 't-3', title: 'Same name', status: 'planning', updatedAt: 4 })
    ])
    await wiring.start()

    const text = await wiring.jarvis.taskAction('dark mode', 'nudge')
    expect(text).toBe('Task t-1: nudge done.')
    expect(toolCalls.filter((call) => call.name === 'send_prompt')).toHaveLength(1)

    await expect(wiring.jarvis.taskAction('Same name', 'nudge')).rejects.toThrow(/More than one task/)
    await expect(wiring.jarvis.taskAction('nope', 'nudge')).rejects.toThrow(/No task with the id or exact title/)
  })

  it('lists the open questions with their options and recommended answer, and answers one', async () => {
    const { wiring, files } = setup()
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'planning' })])
    files.set(
      QUESTIONS_PATH,
      JSON.stringify({
        version: 1,
        questions: [
          {
            id: 'q1',
            task: 't-1',
            askedBy: 'techlead',
            text: 'Which theme?',
            context: '',
            status: 'open',
            createdAt: 1,
            kind: 'single',
            options: [
              { id: 'a', label: 'Dark' },
              { id: 'b', label: 'Light' }
            ],
            recommended: 'a'
          }
        ]
      })
    )
    await wiring.start()

    const list = await wiring.jarvis.listQuestions()
    expect(list).toContain('q1 [single] Which theme?')
    expect(list).toContain('a: Dark | b: Light')
    expect(list).toContain('recommended: a')

    const text = await wiring.jarvis.answerQuestion('q1', ['a'], '')
    expect(text).toBe('Answer saved for question q1.')
    const questions = (JSON.parse(files.get(QUESTIONS_PATH) ?? '{}') as { questions: { id: string; status: string }[] })
      .questions
    expect(questions.find((question) => question.id === 'q1')?.status).toBe('answered')
  })
})

describe('createOfficeWiring D105 safe files', () => {
  it('reports an unreadable Office file in the person\'s banner', async () => {
    const { wiring, files } = setup()
    files.set(TASKS_PATH, '{ not json')
    await wiring.start()

    const snapshot = await wiring.snapshot()
    expect(snapshot.errors[0]).toMatchObject({ where: 'Office files' })
    expect(snapshot.errors[0]?.message).toContain('Office tasks file was unreadable')
    // The office still opens with an empty board rather than not opening.
    expect(snapshot.tasks).toEqual([])
  })
})

describe('createOfficeWiring D106 config export/import', () => {
  const EXPORT_PATH = join('C:\\backup', 'office-config.json')
  const IMPORT_PATH = join('C:\\backup', 'imported.json')

  it('writes the config to the file the person picked and returns its path', async () => {
    const { wiring, files, saveDefaults } = setup({ saveFile: EXPORT_PATH })
    files.set(CONFIG_PATH, settingsText({ workflowPrompt: 'My flow: {{TASK_ID}}' }))
    await wiring.start()

    await expect(invoke(IPC.officeExportConfig)).resolves.toBe(EXPORT_PATH)

    expect(saveDefaults).toEqual(['sessiondeck-office-config.json'])
    const text = files.get(EXPORT_PATH) ?? ''
    expect(text.endsWith('\n')).toBe(true)
    const saved = JSON.parse(text) as {
      kind: string
      workflowPrompt: string
      developer: { agent: string }
      repoIds?: unknown
    }
    expect(saved.kind).toBe('sessiondeck-office-config')
    expect(saved.workflowPrompt).toBe('My flow: {{TASK_ID}}')
    expect(saved.developer.agent).toBe('claude')
    // Paths, repos and budgets belong to one PC, so they never leave it.
    expect(saved.repoIds).toBeUndefined()
  })

  it('returns null when the Save dialog is cancelled and writes nothing', async () => {
    const { wiring, files } = setup()
    await wiring.start()

    await expect(invoke(IPC.officeExportConfig)).resolves.toBeNull()
    expect([...files.keys()].some((path) => path.endsWith('office-config.json'))).toBe(false)
  })

  it('reads a config file and lists what would change, saving nothing', async () => {
    const { wiring, files } = setup({ openFile: IMPORT_PATH })
    const imported = buildConfigExport({ ...defaultOfficeSettingsFile(), workflowPrompt: 'New flow' }, 500)
    files.set(IMPORT_PATH, JSON.stringify(imported))
    await wiring.start()

    const preview = (await invoke(IPC.officeReadConfigFile)) as OfficeConfigImportPreview

    expect(preview.path).toBe(IMPORT_PATH)
    expect(preview.config.workflowPrompt).toBe('New flow')
    expect(preview.changes).toContain('Workflow prompt replaced')
    // Nothing is applied here: the renderer saves the settings itself.
    expect(files.get(CONFIG_PATH)).toBeUndefined()
  })

  it('returns null when the Open dialog is cancelled', async () => {
    const { wiring } = setup()
    await wiring.start()

    await expect(invoke(IPC.officeReadConfigFile)).resolves.toBeNull()
  })

  it('throws a plain error for a file that is not an Office config', async () => {
    const { wiring, files } = setup({ openFile: IMPORT_PATH })
    files.set(IMPORT_PATH, '{"kind":"something-else"}')
    await wiring.start()

    await expect(invoke(IPC.officeReadConfigFile)).rejects.toThrow('This is not a SessionDeck Office config file.')
  })
})

describe('createOfficeWiring D109 Jarvis Office API', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const developer = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer' })

  it('reports the office state and the settings as JSON', async () => {
    const { wiring } = setup({ sessions: [techLead] })
    await wiring.start()

    const state = await wiring.jarvis.getState()
    expect(state).toContain('Business Analyst [ba]')
    expect(state).toContain('Tech Lead [techlead]')
    expect(state).toContain('model default')
    expect(state).toContain('Tasks: backlog 0, planning 0')
    expect(state).toContain('Repos: none')
    expect(state).toContain('Open questions: 0')
    expect(state).toContain('Phone page: off')
    expect(state).toContain('Budgets: $0.00 per task, $0.00 per day')
    expect(state).toContain('Workflow: approve plan off')

    const settings = JSON.parse(await wiring.jarvis.getSettings()) as OfficeSettingsFile
    expect(settings.workflow.reviewer).toBe('')
    expect(settings.developer.agent).toBe('claude')
    expect(settings.model).toBe('')
  })

  it('merges a settings patch, shows the BA title in the snapshot and pushes the window', async () => {
    const { wiring, broadcasts } = setup()
    await wiring.start()
    await wiring.snapshot()

    const text = await wiring.jarvis.updateSettings({ templates: { ba: { title: 'Product Analyst' } } })
    expect(text).toBe('Saved: templates.')
    await tick(10)
    const snapshot = await wiring.snapshot()
    expect(snapshot.advisors.find((advisor) => advisor.role === 'ba')?.title).toBe('Product Analyst')
    expect(broadcasts.some((broadcast) => broadcast.channel === IPC.evOfficeChanged)).toBe(true)

    // One level: the Developer's instructions are kept when only its model changes.
    const second = await wiring.jarvis.updateSettings({ developer: { model: 'haiku' } })
    expect(second).toBe('Saved: developer.')
    expect((await wiring.snapshot()).settings.developer).toEqual({
      model: 'haiku',
      extraInstructions: '',
      agent: 'claude'
    })

    // A role set to null drops its override; one that does not exist changes nothing.
    expect(await wiring.jarvis.updateSettings({ templates: { sa: null } })).toBe('Nothing changed.')
  })

  it('refuses an invalid patch and an unknown top-level key', async () => {
    const { wiring } = setup()
    await wiring.start()

    await expect(wiring.jarvis.updateSettings({ model: 'bad model!' })).rejects.toThrow(/Office model/)
    await expect(wiring.jarvis.updateSettings({ nope: true })).rejects.toThrow('Unknown Office settings keys: nope.')
    expect((await wiring.snapshot()).settings.model).toBe('')
  })

  it('edits a built-in role and resets it to the shipped template', async () => {
    const { wiring } = setup()
    await wiring.start()

    const text = await wiring.jarvis.setRole('ba', { title: 'Product Analyst', system_prompt: 'Think products.' })
    expect(text).toBe('Updated Product Analyst: title, systemPrompt.')
    let snapshot = await wiring.snapshot()
    expect(snapshot.advisors.find((advisor) => advisor.role === 'ba')?.title).toBe('Product Analyst')
    expect(snapshot.settings.templates.ba?.systemPrompt).toBe('Think products.')

    expect(await wiring.jarvis.resetRole('ba')).toBe('Reset Product Analyst to the default template.')
    snapshot = await wiring.snapshot()
    expect(snapshot.advisors.find((advisor) => advisor.role === 'ba')?.title).toBe('Business Analyst')
    expect(snapshot.settings.templates.ba).toBeUndefined()
  })

  it('creates a custom role, then deletes it and clears it from the workflow', async () => {
    const { wiring } = setup()
    await wiring.start()

    const created = await wiring.jarvis.setRole('custom-qa', { title: 'QA Lead', system_prompt: 'Check quality.' })
    expect(created).toBe('Created custom role "QA Lead" (custom-qa).')
    let snapshot = await wiring.snapshot()
    expect(snapshot.advisors.map((advisor) => advisor.role)).toContain('custom-qa')
    expect(snapshot.advisors.find((advisor) => advisor.role === 'custom-qa')?.title).toBe('QA Lead')

    const referenced = await wiring.jarvis.updateSettings({
      workflow: { intake: ['custom-qa'], reviewer: 'custom-qa', routing: [{ role: 'custom-qa', keywords: ['qa'] }] }
    })
    expect(referenced).toBe('Saved: workflow.')

    expect(await wiring.jarvis.resetRole('custom-qa')).toBe('Deleted custom role "QA Lead".')
    snapshot = await wiring.snapshot()
    expect(snapshot.advisors.map((advisor) => advisor.role)).not.toContain('custom-qa')
    expect(snapshot.settings.workflow.intake).toEqual([])
    expect(snapshot.settings.workflow.reviewer).toBe('')
    expect(snapshot.settings.workflow.routing).toEqual([])

    await expect(wiring.jarvis.setRole('custom-ops', { summary: 'Ops.' })).rejects.toThrow('needs a title')
    await expect(wiring.jarvis.resetRole('custom-ops')).rejects.toThrow('There is no custom role "custom-ops".')
  })

  it('refuses agent and model on the Developer role but takes its prompt fields', async () => {
    const { wiring } = setup()
    await wiring.start()

    await expect(wiring.jarvis.setRole('developer', { agent: 'opencode' })).rejects.toThrow(/Developer settings/)
    await expect(wiring.jarvis.setRole('developer', { model: 'opus' })).rejects.toThrow(/Developer settings/)

    const text = await wiring.jarvis.setRole('developer', { systemPrompt: 'Ship small changes.' })
    expect(text).toBe('Updated Developer: systemPrompt.')
    expect((await wiring.snapshot()).settings.templates.developer?.systemPrompt).toBe('Ship small changes.')
  })

  it('starts every adviser and lists them with their states', async () => {
    const { wiring, created } = setup({ sessions: [techLead] })
    await wiring.start()

    const text = await wiring.jarvis.startTeam()

    expect(text).toContain('Project Manager (pm): stopped')
    expect(text).toContain('Tech Lead (techlead): stopped')
    expect(text).toContain('Business Analyst (ba): stopped')
    // D118: Start team never creates a bare Tester session.
    expect(created.map((input) => input.officeRole)).toEqual(['pm', 'ba', 'sa', 'dba'])
  })

  it('starts one adviser on a fresh conversation and refuses a role that does not advise', async () => {
    const ba = session({ id: 'ba-1', name: 'Business Analyst', officeRole: 'ba' })
    const { wiring, removedSessions } = setup({ sessions: [ba] })
    await wiring.start()

    expect(await wiring.jarvis.freshAdvisor('ba')).toBe('Started a fresh conversation for Business Analyst.')
    expect(removedSessions).toEqual(['ba-1'])
    await expect(wiring.jarvis.freshAdvisor('developer')).rejects.toThrow('That role is not an active adviser.')
  })

  it('creates a developer in a repo named case-insensitively', async () => {
    const { wiring, files, created, worktreesCreated } = setup({ repos: [repo('r1', 'Shop', 'C:\\src\\shop')] })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    await wiring.start()

    const text = await wiring.jarvis.createDeveloper('Ada', 'shop', 'opencode')

    expect(text).toBe('Developer "Ada" started in a worktree of Shop (created-1).')
    expect(worktreesCreated).toEqual([{ repoId: 'r1', name: 'office-ada' }])
    expect(created[0]).toMatchObject({ name: 'Ada', officeRole: 'developer', agent: 'opencode' })
    await expect(wiring.jarvis.createDeveloper('Grace', 'nope')).rejects.toThrow(
      'That repository is not one of the office repos.'
    )
  })

  it('saves and clears one developer\u2019s config, and refuses a developer it cannot find', async () => {
    const { wiring, files } = setup({ sessions: [developer] })
    await wiring.start()

    expect(await wiring.jarvis.setDeveloperConfig('ada', { model: 'opus', extraInstructions: 'Careful.' })).toBe(
      'Settings saved for Ada.'
    )
    expect(JSON.parse(files.get(DEVELOPERS_PATH) ?? '{}')).toEqual({
      version: 1,
      developers: { 'dev-1': { model: 'opus', extraInstructions: 'Careful.' } }
    })

    // Only the model: the instructions saved above stay.
    await wiring.jarvis.setDeveloperConfig('Ada', { model: 'sonnet' })
    expect(JSON.parse(files.get(DEVELOPERS_PATH) ?? '{}').developers['dev-1']).toEqual({
      model: 'sonnet',
      extraInstructions: 'Careful.'
    })

    expect(await wiring.jarvis.setDeveloperConfig('dev-1', null)).toBe(
      'Settings reset to the Developer settings for Ada.'
    )
    expect(JSON.parse(files.get(DEVELOPERS_PATH) ?? '{}')).toEqual({ version: 1, developers: {} })
    await expect(wiring.jarvis.setDeveloperConfig('Nobody', null)).rejects.toThrow('No developer matches "Nobody".')
  })

  it('cleans up a developer with nothing left to do, and refuses one with work', async () => {
    const { wiring, files, removedSessions } = setup({ sessions: [developer] })
    files.set(CONFIG_PATH, settingsText({ cleanupDevelopers: false }))
    writeTasks(files, [storedTask({ id: 't-1', title: 'Done', status: 'done', developerSession: 'dev-1' })])
    await wiring.start()

    expect(await wiring.jarvis.cleanupDeveloper('Ada')).toBe('Closed developer Ada.')
    expect(removedSessions).toEqual(['dev-1'])
    await expect(wiring.jarvis.cleanupDeveloper('Nobody')).rejects.toThrow('No developer matches "Nobody".')
  })

  it('adds, removes and imports from repos named by id or name', async () => {
    const { wiring, files, addedRepoFolders, ghCalls } = setup({
      repos: [repo('r1', 'Shop', 'C:\\src\\shop')],
      ghStdout: JSON.stringify([
        { number: 1, title: 'Crash', body: 'It crashes.', url: 'https://github.com/o/r/issues/1', labels: [] }
      ])
    })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    await wiring.start()

    expect(await wiring.jarvis.addRepo('C:\\src\\new')).toBe('Added new to the office repos.')
    expect(addedRepoFolders).toEqual(['C:\\src\\new'])
    expect((await wiring.snapshot()).repos.map((entry) => entry.name)).toEqual(['Shop', 'new'])

    expect(await wiring.jarvis.importIssues('shop')).toBe('Imported the GitHub issues of Shop.')
    expect(readTasks(files).map((task) => task.title)).toEqual(['Crash'])
    expect(ghCalls[0]?.cwd).toBe('C:\\src\\shop')

    expect(await wiring.jarvis.removeRepo('new')).toBe('Removed the repo new.')
    expect((await wiring.snapshot()).repos.map((entry) => entry.name)).toEqual(['Shop'])
    await expect(wiring.jarvis.removeRepo('gone')).rejects.toThrow('That repository is not one of the office repos.')
  })

  it('sends plan feedback, sets a priority and reads a report', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [techLead] })
    writeTasks(files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'planning',
        updatedAt: 10,
        plan: { text: 'Plan.', at: 5, status: 'waiting' },
        report: { summary: 'Done.', at: 5, read: false }
      })
    ])
    files.set(join(REPORTS_DIR, 't-1.md'), '# Report\n\nDone.\n')
    await wiring.start()

    expect(await wiring.jarvis.planFeedback('dark mode', 'Use the toggle.')).toBe(
      'Feedback sent to the Tech Lead for task t-1.'
    )
    expect(
      toolCalls.some((call) => call.name === 'send_prompt' && String(call.args.text).includes('Use the toggle.'))
    ).toBe(true)

    expect(await wiring.jarvis.setPriority('Dark mode', 2)).toBe('Task t-1: priority 2.')
    expect(readTasks(files).find((task) => task.id === 't-1')?.priority).toBe(2)

    expect(await wiring.jarvis.readReport('t-1')).toContain('Done.')
    expect(readTasks(files).find((task) => task.id === 't-1')?.report).toMatchObject({ read: true })

    await expect(wiring.jarvis.setPriority('Dark mode', 4)).rejects.toThrow('A task priority must be 0, 1, 2 or 3.')
    await expect(wiring.jarvis.planFeedback('t-1', '   ')).rejects.toThrow(/plan feedback/)
    await expect(wiring.jarvis.readReport('nope')).rejects.toThrow(/No task with the id or exact title/)
  })

  it('saves a task as a template, lists and deletes it', async () => {
    const { wiring, files } = setup({ repos: [repo('r1', 'Shop', 'C:\\src\\shop')] })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', repoId: 'r1' })])
    await wiring.start()

    expect(await wiring.jarvis.saveTaskTemplate('Dark mode')).toBe('Saved task t-1 as a task template.')
    const templates = (
      JSON.parse(files.get(TEMPLATES_PATH) ?? '{}') as {
        templates: { id: string; title: string; repoId?: string }[]
      }
    ).templates
    expect(templates[0]).toMatchObject({ title: 'Dark mode', repoId: 'r1' })

    expect(await wiring.jarvis.taskTemplates()).toBe(`${templates[0]?.id} Dark mode (Shop)`)
    expect(await wiring.jarvis.taskTemplates(templates[0]?.id)).toBe(`Deleted task template ${templates[0]?.id}.`)
    expect(await wiring.jarvis.taskTemplates()).toBe('No task templates.')
    await expect(wiring.jarvis.taskTemplates('nope')).rejects.toThrow('No task template with id nope.')
  })

  it('builds release notes with the path, the task count and the markdown', async () => {
    const { wiring, files } = setup()
    writeTasks(files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'done',
        report: { summary: 'Added the theme.', at: 5, read: false }
      })
    ])
    await wiring.start()

    const text = await wiring.jarvis.releaseNotes(7)

    expect(text).toContain(`${join(USER_DATA, 'office', 'release-notes')}${sep}`)
    expect(text).toContain('(1 task).')
    expect(text).toContain('### Dark mode')
    expect(text).toContain('Added the theme.')
    await expect(wiring.jarvis.releaseNotes(0)).rejects.toThrow(/1 to 365/)
  })

  it('clears the error banner', async () => {
    // A fresh conversation that cannot start is reported to the person's banner (the same path the IPC uses).
    const { wiring } = setup({ failCreateSession: 'no space left' })
    await wiring.start()

    await expect(wiring.jarvis.freshAdvisor('ba')).rejects.toThrow('no space left')
    expect((await wiring.snapshot()).errors.some((entry) => entry.where === 'Fresh adviser')).toBe(true)

    expect(await wiring.jarvis.dismissErrors()).toBe('Errors dismissed.')
    expect((await wiring.snapshot()).errors).toEqual([])
  })

  it('exports the config to an absolute path whose folder exists', async () => {
    const exportPath = join('C:\\backup', 'office-config.json')
    const { wiring, files } = setup({ folders: ['C:\\backup'] })
    files.set(CONFIG_PATH, settingsText({ workflowPrompt: 'My flow' }))
    await wiring.start()

    expect(await wiring.jarvis.exportConfig(exportPath)).toBe(`Config saved to ${exportPath}.`)
    const saved = JSON.parse(files.get(exportPath) ?? '{}') as {
      kind: string
      workflowPrompt: string
      repoIds?: unknown
    }
    expect(saved.kind).toBe('sessiondeck-office-config')
    expect(saved.workflowPrompt).toBe('My flow')
    expect(saved.repoIds).toBeUndefined()

    await expect(wiring.jarvis.exportConfig('relative.json')).rejects.toThrow('The export path must be absolute.')
    await expect(wiring.jarvis.exportConfig(join('C:\\gone', 'x.json'))).rejects.toThrow(/does not exist/)
  })

  it('previews an import without saving, then applies it', async () => {
    const importPath = join('C:\\backup', 'imported.json')
    const { wiring, files } = setup()
    files.set(CONFIG_PATH, settingsText({ workflowPrompt: 'My flow' }))
    const imported = buildConfigExport(
      { ...defaultOfficeSettingsFile(), workflowPrompt: 'New flow', templates: { ba: { title: 'Product Analyst' } } },
      500
    )
    files.set(importPath, JSON.stringify(imported))
    await wiring.start()

    const preview = await wiring.jarvis.importConfig(importPath, false)
    expect(preview).toContain('Business Analyst template changed')
    expect(preview).toContain('Workflow prompt replaced')
    expect((await wiring.snapshot()).settings.workflowPrompt).toBe('My flow')

    const applied = await wiring.jarvis.importConfig(importPath, true)
    expect(applied.startsWith('Imported: ')).toBe(true)
    const snapshot = await wiring.snapshot()
    expect(snapshot.settings.workflowPrompt).toBe('New flow')
    expect(snapshot.advisors.find((advisor) => advisor.role === 'ba')?.title).toBe('Product Analyst')
  })

  it('says nothing would change and refuses a file that is not a config', async () => {
    const importPath = join('C:\\backup', 'imported.json')
    const { wiring, files } = setup()
    await wiring.start()

    const current = (await wiring.snapshot()).settings
    files.set(importPath, JSON.stringify(buildConfigExport(current, 500)))
    expect(await wiring.jarvis.importConfig(importPath, false)).toBe('Nothing would change.')

    files.set(importPath, '{"kind":"something-else"}')
    await expect(wiring.jarvis.importConfig(importPath, false)).rejects.toThrow(
      'This is not a SessionDeck Office config file.'
    )
    await expect(wiring.jarvis.importConfig(join('C:\\gone', 'x.json'), false)).rejects.toThrow(/could not be read/)
  })
})

describe('createOfficeWiring D119 long briefs', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const pm = session({ id: 'pm-1', name: 'Project Manager', officeRole: 'pm' })
  const architect = session({ id: 'sa-1', name: 'Solution Architect', officeRole: 'sa' })
  const MEMORY_PATH = join(HUB_ROOT, 'techlead', 'project-memory.md')

  it('writes an over-long brief to briefs/ and records the full text as the last step', async () => {
    const harness = setup({ sessions: [pm, techLead] })
    const { wiring, files, toolCalls } = harness
    const lessons = Array.from(
      { length: 15 },
      (_, index) => `- 2026-11-01 [general] ${String(index).padStart(2, '0')} brief ${'x'.repeat(500)}`
    )
    files.set(MEMORY_PATH, ['# Project memory (lessons from finished tasks)', ...lessons, ''].join('\n'))
    await wiring.start()

    await wiring.submitTask({ title: 'Long brief', description: 'Do it.' })
    const taskId = readTasks(files)[0]?.id ?? ''
    await handOffToTechLead(harness, taskId)

    const sent = toolCalls.find((call) => call.name === 'send_prompt' && call.args.session === 'tl-1')
    const prompt = String(sent?.args.text)
    const path = join(USER_DATA, 'office', 'briefs', `${taskId}-1000.md`)
    expect(prompt.startsWith(`[Office] Your full brief is in this file; read it completely before you act: ${path}`)).toBe(
      true
    )
    const stored = files.get(path) ?? ''
    expect(stored.length).toBeGreaterThan(3500)
    // The pointer names the brief's first line, not the whole text.
    expect(prompt.split('\n')[1]).toBe(stored.split('\n')[0])
    expect(prompt.length).toBeLessThan(500)
    // Retry must resend the full brief (through a file again), not the pointer.
    expect(readTasks(files)[0]?.lastStep?.prompt).toBe(stored.replace(/\n$/, ''))

    await invoke(IPC.officeTaskAction, taskId, 'retry')
    const retrySend = [...toolCalls].reverse().find((call) => call.name === 'send_prompt' && call.args.session === 'tl-1')
    expect(String(retrySend?.args.text).startsWith('[Office] Your full brief is in this file; read it completely')).toBe(
      true
    )
    // The retry sends the original step again, so a second Retry does not resend the retry itself.
    expect(readTasks(files)[0]?.lastStep?.prompt).toBe(stored.replace(/\n$/, ''))
  })

  it('writes a long ask to briefs/ before sending it to the adviser', async () => {
    const harness = setup({ sessions: [techLead, architect] })
    const { wiring, files, callTool, toolCalls } = harness
    await wiring.start()

    const long = 'q'.repeat(3500)
    const text = await callTool('techlead', 'tl-1', 'office_ask', { role: 'sa', question: long })

    expect(text).toContain('answers: the answer')
    const path = join(USER_DATA, 'office', 'briefs', 'sa-1-1000.md')
    expect(files.get(path)).toContain(long)
    const sent = [...toolCalls].reverse().find((call) => call.name === 'send_prompt' && call.args.session === 'sa-1')
    const prompt = String(sent?.args.text)
    expect(prompt.split('\n')[0]).toBe(
      `[Office] Your full brief is in this file; read it completely before you act: ${path}`
    )
    // The first line of a one-line ask is all of it, but the send itself stays under the 4000-character cap.
    expect(prompt.length).toBeLessThan(4000)
  })
})

describe('createOfficeWiring D119 Tester placement and names', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const developer = session({
    id: 'dev-1',
    name: 'Ada',
    officeRole: 'developer',
    cwd: 'C:\\wt\\ada',
    worktreeId: 'wt-1'
  })

  it('starts the Tester in the developer worktree and creates no second worktree', async () => {
    const harness = setup({ sessions: [techLead, developer], repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    harness.files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        origin: 'techlead',
        developerSession: 'dev-1',
        repoId: 'r1'
      })
    ])
    await harness.wiring.start()

    await harness.callTool('techlead', 'tl-1', 'office_request_test', { task_id: 't-1' })

    expect(harness.created[0]?.cwd).toBe('C:\\wt\\ada')
    expect(harness.created[0]?.worktreeId).toBeUndefined()
    expect(harness.worktreesCreated).toEqual([])
    expect(harness.created[0]?.name).toBe('Tester · t-1')
  })

  it('gives a test-only task its own worktree and a ticket+id name when there is no developer', async () => {
    const harness = setup({ repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    harness.files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    await harness.wiring.start()

    await harness.wiring.submitTask({
      title: 'Test SHGHL-9',
      description: 'Run the suite.',
      repoId: 'r1',
      intent: 'test',
      options: { intent: 'test' }
    })

    expect(harness.worktreesCreated).toEqual([{ repoId: 'r1', name: 'office-tester-shghl-9' }])
    expect(harness.created[0]?.worktreeId).toBe('wt-new')
    // The task id is the fake store's fixed id: its first 6 characters name the session.
    expect(harness.created[0]?.name).toBe('Tester · SHGHL-9 · genera')
  })

  it('reuses a Tester whose name carries the ticket, so one task has one Tester', async () => {
    const oldTester = session({ id: 'tester-old', name: 'Tester · SHGHL-9', officeRole: 'tester' })
    const harness = setup({ sessions: [techLead, oldTester] })
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Test the fix', status: 'in-progress', intent: 'test', ticketId: 'SHGHL-9' })
    ])
    await harness.wiring.start()

    await harness.callTool('techlead', 'tl-1', 'office_ask', {
      role: 'tester',
      question: 'Is the fix testable?',
      task_id: 't-1'
    })

    expect(harness.created).toEqual([])
    expect(readTasks(harness.files)[0]?.testerSession).toBe('tester-old')
    expect(
      harness.toolCalls.some((call) => call.name === 'send_prompt' && call.args.session === 'tester-old')
    ).toBe(true)
  })
})

describe('createOfficeWiring D119 asks never return a wrong answer', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const architect = session({ id: 'sa-1', name: 'Solution Architect', officeRole: 'sa' })

  it('turns a queued ask into "busy" and never waits for the previous answer', async () => {
    const harness = setup({
      sessions: [techLead, architect],
      sendPromptResult: 'Queued for "Solution Architect" (position 1); it is typed in when the current turn finishes.'
    })
    await harness.wiring.start()

    const text = await harness.callTool('techlead', 'tl-1', 'office_ask', {
      role: 'sa',
      question: 'Which stack?'
    })

    expect(text).toContain('Solution Architect is busy and did not answer within the wait')
    expect(harness.toolCalls.some((call) => call.name === 'wait_for_session')).toBe(false)
    expect(harness.toolCalls.some((call) => call.name === 'get_last_answer')).toBe(false)
  })

  it('refuses an answer screen with no reply instead of returning it as the answer', async () => {
    const harness = setup({
      sessions: [techLead, architect],
      lastAnswer: 'The last prompt has no reply yet; "Solution Architect" is working. Its screen:\n----- screen -----'
    })
    await harness.wiring.start()

    await expect(
      harness.callTool('techlead', 'tl-1', 'office_ask', { role: 'sa', question: 'Which stack?' })
    ).rejects.toThrow(/gave no readable answer/)
    expect(harness.toolCalls.some((call) => call.name === 'get_last_answer')).toBe(true)
  })

  it('reads again when a just-started adviser has no conversation yet (D122)', async () => {
    const harness = setup({
      sessions: [techLead, architect],
      lastAnswers: ['No saved conversation to read for "Solution Architect". Its screen:', 'Use Postgres.']
    })
    await harness.wiring.start()

    const text = await harness.callTool('techlead', 'tl-1', 'office_ask', { role: 'sa', question: 'Which stack?' })

    expect(text).toContain('Use Postgres.')
    expect(harness.toolCalls.filter((call) => call.name === 'get_last_answer')).toHaveLength(2)
  })
})

describe('createOfficeWiring D119 one cancel path', () => {
  const pm = session({ id: 'pm-1', name: 'Project Manager', officeRole: 'pm' })
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })

  it('notes the calling role when a tool cancels, and tells the owner once', async () => {
    const harness = setup({ sessions: [pm, techLead] })
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', ownerRole: 'pm' })
    ])
    await harness.wiring.start()

    await harness.callTool('techlead', 'tl-1', 'office_set_task_status', { task_id: 't-1', status: 'cancelled' })

    expect(readTasks(harness.files)[0]?.notes).toContain('Cancelled by techlead')
    const sent = harness.toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sent.map((call) => call.args.session)).toEqual(['pm-1'])
  })

  it('cancels active sub-tasks recursively and withdraws their questions', async () => {
    const harness = setup({ sessions: [pm] })
    writeTasks(harness.files, [
      storedTask({ id: 'p-1', title: 'Dark mode', status: 'in-progress' }),
      storedTask({ id: 'c-1', title: 'Theme', status: 'in-progress', parentId: 'p-1' }),
      storedTask({ id: 'g-1', title: 'Colours', status: 'assigned', parentId: 'c-1' }),
      storedTask({ id: 'done-1', title: 'Finished', status: 'done', parentId: 'p-1' })
    ])
    writeQuestions(harness.files, [
      { id: 'q1', task: 'c-1', text: 'Which theme?' },
      { id: 'q2', task: 'g-1', text: 'Which colours?' }
    ])
    await harness.wiring.start()

    await invoke(IPC.officeTaskAction, 'p-1', 'cancel')

    const byId = new Map(readTasks(harness.files).map((task) => [task.id, task]))
    expect(byId.get('p-1')?.status).toBe('cancelled')
    expect(byId.get('c-1')?.status).toBe('cancelled')
    expect(byId.get('g-1')?.status).toBe('cancelled')
    expect(byId.get('done-1')?.status).toBe('done')
    const questions = (
      JSON.parse(harness.files.get(QUESTIONS_PATH) ?? '{}') as { questions: { id: string; status: string }[] }
    ).questions
    expect(questions.map((question) => question.status)).toEqual(['withdrawn', 'withdrawn'])
  })

  it('never sends "continue the task" for an answer that arrives after the cancel', async () => {
    const dev = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer' })
    const harness = setup({ sessions: [pm, dev] })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'cancelled',
        developerSession: 'dev-1',
        lastStep: { sessionId: 'dev-1', label: 'Assignment', prompt: 'Go.', at: 1 }
      })
    ])
    writeQuestions(harness.files, [{ id: 'q1', task: 't-1', text: 'Which theme?' }])
    await harness.wiring.start()

    await invoke(IPC.officeAnswerQuestion, 'q1', 'Dark')

    const sends = harness.toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sends).toEqual([])
    expect(readTasks(harness.files)[0]?.status).toBe('cancelled')
  })
})

describe('createOfficeWiring D119 Jira go closes a test-only task', () => {
  const tester = session({ id: 'tester-1', name: 'Tester · SHGHL-9 · genera', officeRole: 'tester' })

  it('plays one "Test passed" notice, then closes the task done after the answer', async () => {
    const harness = setup({ sessions: [tester] })
    // D120: the Jira go question exists only once the person wrote a Jira guide.
    harness.files.set(CONFIG_PATH, settingsText({ jiraGuide: 'Use jira-cli: jira issue comment add <ID>' }))
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'QA the fix',
        status: 'review',
        intent: 'test',
        ownerRole: 'tester',
        ticketId: 'SHGHL-9',
        testerSession: 'tester-1',
        report: { summary: 'QA PASS', at: 1, read: false },
        test: { verdict: 'pass', summary: 'All green.', at: 1 }
      })
    ])
    await harness.wiring.start()

    await harness.callTool('tester', 'tester-1', 'office_test_report', {
      task_id: 't-1',
      verdict: 'pass',
      summary: 'All green.'
    })

    // D119: not "task done" plus a question: the one Jira notice carries the question.
    expect(harness.notices.some((notice) => notice.title === 'Office: task done')).toBe(false)
    expect(harness.notices.some((notice) => notice.title === 'Test passed: one answer needed')).toBe(true)

    const question = (
      JSON.parse(harness.files.get(QUESTIONS_PATH) ?? '{}') as {
        questions: { id: string; status: string; text: string }[]
      }
    ).questions[0]
    expect(question?.text).toContain('Post the QA comment to Jira for SHGHL-9?')

    await invoke(IPC.officeAnswerQuestions, [{ questionId: question?.id ?? '', selected: ['yes'], text: '' }])

    const task = readTasks(harness.files)[0]
    expect(task?.status).toBe('done')
    expect(task?.notes).toContain('Closed after the Jira answer')
    // The Tester heard the answer first, then (D120) the person's Jira guide to post the comment with.
    const sends = harness.toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sends.some((call) => String(call.args.text).includes('All questions for task t-1 are answered; continue the task now.'))).toBe(true)
    expect(String(sends.at(-1)?.args.text)).toContain('jira issue comment add')
  })

  it('D120: without a Jira guide a test-only PASS closes done with no Jira question', async () => {
    const harness = setup({ sessions: [tester] })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'QA the fix',
        status: 'review',
        intent: 'test',
        ownerRole: 'tester',
        ticketId: 'SHGHL-9',
        testerSession: 'tester-1',
        report: { summary: 'QA PASS', at: 1, read: false }
      })
    ])
    await harness.wiring.start()

    await harness.callTool('tester', 'tester-1', 'office_test_report', { task_id: 't-1', verdict: 'pass', summary: 'All green.' })

    const questions = (JSON.parse(harness.files.get(QUESTIONS_PATH) ?? '{"questions":[]}') as { questions: unknown[] }).questions
    expect(questions).toEqual([])
    expect(readTasks(harness.files)[0]?.status).toBe('done')
  })

  it('D120: Jira import is refused without a guide, then creates backlog tasks once and never duplicates', async () => {
    const harness = setup({ sessions: [tester] })
    await harness.wiring.start()
    await expect(invoke(IPC.officeImportJira, ['ABC-1'], null)).rejects.toThrow('Write a Jira guide in Office setup first.')

    harness.files.set(
      CONFIG_PATH,
      settingsText({ jiraGuide: 'Read with jira-cli.', workflow: { ...defaultOfficeSettingsFile().workflow, autoStartBacklog: false } })
    )
    await invoke(IPC.officeImportJira, ['ABC-1', 'ABC-2'], null)
    await invoke(IPC.officeImportJira, ['ABC-1'], null)

    const tasks = readTasks(harness.files)
    expect(tasks.map((task) => task.ticketId).sort()).toEqual(['ABC-1', 'ABC-2'])
    expect(tasks.every((task) => task.status === 'backlog')).toBe(true)
  })
})

describe('createOfficeWiring D119 needs merge', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const developer = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer', cwd: 'C:\\wt\\ada', worktreeId: 'wt-1' })

  it('notifies once when a task is done but its developer worktree is not landed', async () => {
    const harness = setup({ sessions: [techLead, developer] })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'review',
        origin: 'techlead',
        developerSession: 'dev-1',
        test: { verdict: 'pass', summary: 'ok', at: 1 }
      })
    ])
    await harness.wiring.start()

    await harness.callTool('techlead', 'tl-1', 'office_set_task_status', { task_id: 't-1', status: 'done' })
    await harness.wiring.jarvis.setPriority('t-1', 1)

    expect(harness.notices.filter((notice) => notice.title === 'Office: merge needed')).toEqual([
      { title: 'Office: merge needed', body: 'Dark mode' }
    ])
  })

  it('writes the merge result into the report file after a land', async () => {
    const reportPath = join(REPORTS_DIR, 't-1.md')
    const harness = setup({
      sessions: [techLead, developer],
      repos: [repo('r1', 'shop', 'C:\\src\\shop')],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')]
    })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'review',
        origin: 'techlead',
        developerSession: 'dev-1',
        report: { summary: 'All good.', at: 1, read: false }
      })
    ])
    harness.files.set(reportPath, '# Dark mode\n\nAll good.\n')
    await harness.wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'land')

    expect(harness.files.get(reportPath)).toBe('# Dark mode\n\nAll good.\nMerge: Merged wt-1 into main.\n')
  })

  it('writes a failed merge into the report file too', async () => {
    const reportPath = join(REPORTS_DIR, 't-1.md')
    const harness = setup({
      sessions: [techLead, developer],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      failMerge: 'the worktree has uncommitted changes'
    })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'review',
        origin: 'techlead',
        developerSession: 'dev-1',
        report: { summary: 'All good.', at: 1, read: false }
      })
    ])
    harness.files.set(reportPath, '# Dark mode\n\nAll good.\n')
    await harness.wiring.start()

    await expect(invoke(IPC.officeTaskAction, 't-1', 'land')).rejects.toThrow('uncommitted changes')

    expect(harness.files.get(reportPath)).toBe(
      '# Dark mode\n\nAll good.\nMerge: failed (the worktree has uncommitted changes)\n'
    )
  })
})

describe('createOfficeWiring D119 start only what is needed', () => {
  it('skips the PM entirely for a test-only task and keeps the Tester brief as the last step', async () => {
    const harness = setup()
    await harness.wiring.start()

    await harness.wiring.submitTask({
      title: 'Test SHGHL-9',
      description: 'Run the suite.',
      intent: 'test',
      options: { intent: 'test' }
    })

    expect(harness.created.map((input) => input.officeRole)).toEqual(['tester'])
    const sends = harness.toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sends).toHaveLength(1)
    expect(sends[0]?.args.session).toBe('created-1')
    expect(readTasks(harness.files)[0]?.lastStep).toMatchObject({ label: 'Handoff to Tester (test)' })
  })

  it('starts only the PM for a build task and sends it the brief', async () => {
    const harness = setup()
    await harness.wiring.start()

    await harness.wiring.submitTask({ title: 'Build it', description: 'Do the work.' })

    expect(harness.created.map((input) => input.officeRole)).toEqual(['pm'])
    const sends = harness.toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sends).toHaveLength(1)
    expect(readTasks(harness.files)[0]?.lastStep).toMatchObject({ label: 'Brief to PM' })
  })
})

describe('createOfficeWiring D119 Tester worktree cleanup', () => {
  it('Stop team forgets a Tester worktree through Code mode instead of only the session', async () => {
    const tester = session({
      id: 'tester-1',
      name: 'Tester · SHGHL-9 · genera',
      officeRole: 'tester',
      worktreeId: 'wt-1'
    })
    const harness = setup({
      sessions: [tester],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\tester')]
    })
    await harness.wiring.start()

    await harness.wiring.jarvis.resetTeam()

    expect(harness.removedWorktrees).toEqual(['wt-1'])
    expect(harness.removedSessions).toEqual([])
  })
})

describe('createOfficeWiring D119 stuck watchdog', () => {
  const pm = session({ id: 'pm-1', name: 'Project Manager', officeRole: 'pm' })
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const tester = session({ id: 'tester-1', name: 'Tester · SHGHL-9 · genera', officeRole: 'tester' })

  function staleStep(sessionId: string, at = -400_000): { sessionId: string; label: string; prompt: string; at: number } {
    return { sessionId, label: 'Hand-off', prompt: 'Do it.', at }
  }

  it('nudges the ticket Tester of tester-owned work, not an adviser', async () => {
    const harness = setup({ sessions: [pm, techLead, tester] })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'QA the fix',
        status: 'in-progress',
        intent: 'test',
        ownerRole: 'tester',
        testerSession: 'tester-1',
        lastStep: staleStep('tester-1')
      })
    ])
    harness.setRuntime('tester-1', { ...runtime('tester-1'), activity: 'working' })
    await harness.wiring.start()
    // The app opened while it was working; now it went quiet and the watchdog must notice.
    harness.setRuntime('tester-1', undefined)

    await harness.fireTimers(60_000)

    const sends = harness.toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sends.map((call) => call.args.session)).toEqual(['tester-1'])
    expect(readTasks(harness.files)[0]?.stuck?.message).toContain('nudged the owner')
  })

  /** D143: moves the stored stuck marker back in time, as if `ms` had passed since the ladder's last move. */
  function ageStuck(files: Map<string, string>, ms: number): void {
    const stored = readTasks(files)[0]
    if (stored?.stuck === undefined) throw new Error('no stuck marker to age')
    writeTasks(files, [{ ...storedTask(stored), stuck: { ...stored.stuck, at: 1_000 - ms } }])
  }

  it('climbs the ladder for a PM-owned task: resend the last step, then the person, then slow checks, never a reroute', async () => {
    const harness = setup({ sessions: [pm] })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        ownerRole: 'pm',
        lastStep: staleStep('pm-1', -1_200_000),
        stuck: { role: 'pm', message: 'No progress; nudged the owner', at: -400_000, count: 1 }
      })
    ])
    harness.setRuntime('pm-1', { ...runtime('pm-1'), activity: 'working' })
    await harness.wiring.start()
    harness.setRuntime('pm-1', undefined)
    const sends = (): readonly string[] =>
      harness.toolCalls.filter((call) => call.name === 'send_prompt').map((call) => String(call.args.text))

    // 5 minutes after the nudge: the real last step goes again, and stays the task's last step.
    await harness.fireTimers(60_000)
    let task = readTasks(harness.files)[0]
    expect(sends()).toEqual(['[Office] Retry of the last step: Do it.'])
    expect(task?.stuck?.count).toBe(2)
    expect(task?.lastStep?.prompt).toBe('Do it.')

    // Too soon for the next move: nothing.
    await harness.fireTimers(60_000)
    expect(sends()).toHaveLength(1)

    // 5 more quiet minutes: left for the person (told once), nothing typed, the PM keeps it.
    ageStuck(harness.files, 300_000)
    await harness.fireTimers(60_000)
    task = readTasks(harness.files)[0]
    expect(sends()).toHaveLength(1)
    expect(task?.notes.join('\n')).toContain('waiting for the person')
    expect(task?.ownerRole).toBe('pm')
    expect(harness.notices.map((notice) => notice.title)).toEqual(['Office: Dark mode is stuck'])

    // Every 30 minutes after that: one cheap nudge, 3 at most; the card still says the person is needed.
    for (let check = 1; check <= 4; check += 1) {
      ageStuck(harness.files, 1_800_000)
      await harness.fireTimers(60_000)
    }
    task = readTasks(harness.files)[0]
    expect(sends()).toHaveLength(4)
    expect(sends()[1]).toContain('Status check on task t-1')
    expect(task?.stuck?.message).toContain('slow check 3/3; left for the person')
    expect(task?.notes.join('\n')).not.toContain('handed to the PM')
  })

  it('hands a quiet non-PM owner to the PM after the nudge and the resend', async () => {
    const ba = session({ id: 'ba-1', name: 'Business Analyst', officeRole: 'ba' })
    const harness = setup({ sessions: [pm, techLead, ba] })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'planning',
        ownerRole: 'ba',
        lastStep: staleStep('ba-1', -1_200_000),
        stuck: { role: 'ba', message: 'No progress; resent the last step', at: -400_000, count: 2 }
      })
    ])
    harness.setRuntime('ba-1', { ...runtime('ba-1'), activity: 'working' })
    await harness.wiring.start()
    harness.setRuntime('ba-1', undefined)

    await harness.fireTimers(60_000)

    const task = readTasks(harness.files)[0]
    expect(task?.ownerRole).toBeUndefined()
    expect(task?.notes.join('\n')).toContain('handed to the PM')
    // The PM's own ladder starts again from the beginning.
    expect(task?.stuck).toBeUndefined()
    expect(harness.toolCalls.filter((call) => call.name === 'send_prompt').map((call) => call.args.session)).toContain('pm-1')
  })

  it('retries a turn that ended on a temporary API error after 1, 3 and 10 minutes, then the ladder takes over', async () => {
    let clock = 1_000
    const harness = setup({ sessions: [pm, techLead, tester], io: { now: () => clock } })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'QA the fix',
        status: 'in-progress',
        intent: 'test',
        ownerRole: 'tester',
        testerSession: 'tester-1',
        lastStep: staleStep('tester-1', -100_000)
      })
    ])
    harness.setRuntime('tester-1', { ...runtime('tester-1'), activity: 'working' })
    await harness.wiring.start()
    harness.setRuntime('tester-1', undefined)
    const retries = (): number =>
      harness.toolCalls.filter((call) => String(call.args.text).includes('temporary error')).length

    harness.wiring.onAgentError('tester-1', 'API Error: 529 overloaded_error')
    // Within the first wait (1 minute): nothing typed, and the stuck ladder holds off too.
    clock += 30_000
    await harness.fireTimers(60_000)
    expect(retries()).toBe(0)
    expect(harness.toolCalls.filter((call) => call.name === 'send_prompt')).toEqual([])
    clock += 30_000
    await harness.fireTimers(60_000)
    expect(retries()).toBe(1)
    expect(String(harness.toolCalls.at(-1)?.args.text)).toContain('Automatic retry 1 of 3')
    expect(readTasks(harness.files)[0]?.notes.join('\n')).toContain('retry 1/3 after a temporary error')

    // The same error again: the second wait is 3 minutes, the third 10; then the ladder takes over.
    harness.wiring.onAgentError('tester-1', 'API Error: 529 overloaded_error')
    clock += 120_000
    await harness.fireTimers(60_000)
    expect(retries()).toBe(1)
    clock += 60_000
    await harness.fireTimers(60_000)
    expect(retries()).toBe(2)
    harness.wiring.onAgentError('tester-1', 'API Error: 529 overloaded_error')
    clock += 600_000
    await harness.fireTimers(60_000)
    expect(retries()).toBe(3)
    harness.wiring.onAgentError('tester-1', 'API Error: 529 overloaded_error')
    clock += 600_000
    await harness.fireTimers(60_000)
    expect(retries()).toBe(3)
    expect(harness.toolCalls.filter((call) => String(call.args.text).includes('Status check'))).toHaveLength(1)
  })

  it('never retries a non-Office session and skips retries when the switch is off', async () => {
    const harness = setup({ sessions: [pm, techLead, tester] })
    harness.files.set(CONFIG_PATH, settingsText({ recovery: { retryApiErrors: false } }))
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'QA the fix',
        status: 'in-progress',
        intent: 'test',
        ownerRole: 'tester',
        testerSession: 'tester-1',
        lastStep: staleStep('tester-1', -100_000)
      })
    ])
    harness.setRuntime('tester-1', { ...runtime('tester-1'), activity: 'working' })
    await harness.wiring.start()
    harness.setRuntime('tester-1', undefined)

    harness.wiring.onAgentError('tester-1', 'API Error: 500')
    harness.wiring.onAgentError('not-office', 'API Error: 500')
    await harness.fireTimers(60_000)

    expect(harness.toolCalls.filter((call) => String(call.args.text).includes('temporary error'))).toHaveLength(0)
  })

  it('interrupts a working owner whose screen stayed quiet 10 minutes, once, then leaves it for the person', async () => {
    const harness = setup({ sessions: [pm, techLead, tester], lastOutputAt: { 'tester-1': -700_000 } })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'QA the fix',
        status: 'in-progress',
        intent: 'test',
        ownerRole: 'tester',
        testerSession: 'tester-1',
        lastStep: staleStep('tester-1', -800_000)
      })
    ])
    harness.setRuntime('tester-1', { ...runtime('tester-1'), activity: 'working', activityAt: -800_000 })
    await harness.wiring.start()

    await harness.fireTimers(60_000)
    const keys = harness.toolCalls.filter((call) => call.name === 'press_keys')
    expect(keys.map((call) => call.args.keys)).toEqual([['esc']])
    const now = harness.toolCalls.filter((call) => call.name === 'send_prompt')
    expect(now.map((call) => call.args.when)).toEqual(['now'])
    expect(readTasks(harness.files)[0]?.notes.join('\n')).toContain('interrupted it and asked it to continue')

    // Still quiet on the next minute: no second Esc (the person is told only after another 10 minutes).
    await harness.fireTimers(60_000)
    expect(harness.toolCalls.filter((call) => call.name === 'press_keys')).toHaveLength(1)
    expect(harness.notices).toEqual([])
  })

  it('does not treat a working owner as hung while its screen keeps changing', async () => {
    const harness = setup({ sessions: [pm, techLead, tester], lastOutputAt: { 'tester-1': 500 } })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'QA the fix',
        status: 'in-progress',
        intent: 'test',
        ownerRole: 'tester',
        testerSession: 'tester-1',
        lastStep: staleStep('tester-1', -3_600_000)
      })
    ])
    harness.setRuntime('tester-1', { ...runtime('tester-1'), activity: 'working', activityAt: -3_600_000 })
    await harness.wiring.start()

    await harness.fireTimers(60_000)

    expect(harness.toolCalls.filter((call) => call.name === 'press_keys')).toEqual([])
    expect(harness.toolCalls.filter((call) => call.name === 'send_prompt')).toEqual([])
  })

  it('never types into an owner that waits for input: the person is told once', async () => {
    const harness = setup({ sessions: [pm, techLead, tester] })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'QA the fix',
        status: 'in-progress',
        intent: 'test',
        ownerRole: 'tester',
        testerSession: 'tester-1',
        lastStep: staleStep('tester-1', -800_000)
      })
    ])
    harness.setRuntime('tester-1', { ...runtime('tester-1'), activity: 'working' })
    await harness.wiring.start()
    harness.setRuntime('tester-1', { ...runtime('tester-1'), activity: 'needs-input', activityAt: -400_000 })

    await harness.fireTimers(60_000)
    await harness.fireTimers(60_000)

    expect(harness.toolCalls.filter((call) => call.name === 'send_prompt')).toEqual([])
    expect(harness.notices.map((notice) => notice.title)).toEqual(['Office: QA the fix needs you'])
    expect(readTasks(harness.files)[0]?.notes.join('\n')).toContain('waiting for input in its terminal')
  })

  it('continues a quota-paused task once a new Claude window started, even with reset notices off', async () => {
    const developer = session({ id: 'dev-1', name: 'Developer', officeRole: 'developer' })
    // The window that cut the turn ended; the poll already shows the next one (it resets in 5 hours from now-ish).
    const harness = setup({ sessions: [developer], claudeResetAt: 1_000 + 5 * 60 * 60_000 - 120_000 })
    harness.files.set(CONFIG_PATH, settingsText({ recovery: { autoContinueAfterRestart: false } }))
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        developerSession: 'dev-1',
        paused: { reason: 'quota', at: -3_000_000 },
        lastStep: staleStep('dev-1', -3_000_000)
      })
    ])
    await harness.wiring.start()

    await harness.fireTimers(60_000)

    expect(readTasks(harness.files)[0]?.paused).toBeUndefined()
    expect(harness.toolCalls.filter((call) => call.name === 'send_prompt').map((call) => call.args.session)).toEqual([
      'dev-1'
    ])
  })

  it('reports a quota resume that fails once; the stuck ladder then takes the task over', async () => {
    const developer = session({ id: 'dev-1', name: 'Developer', officeRole: 'developer' })
    const harness = setup({ sessions: [developer], claudeResetAt: null, failSendPrompt: 'the session is gone' })
    harness.files.set(CONFIG_PATH, settingsText({ recovery: { autoContinueAfterRestart: false } }))
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        developerSession: 'dev-1',
        paused: { reason: 'quota', at: -6 * 60 * 60_000 },
        lastStep: staleStep('dev-1', -6 * 60 * 60_000)
      })
    ])
    await harness.wiring.start()

    await harness.fireTimers(60_000)
    await harness.fireTimers(60_000)

    const sent = harness.toolCalls.filter((call) => call.name === 'send_prompt').map((call) => String(call.args.text))
    expect(sent[0]).toContain('[Office] Retry of the last step')
    // Continue cleared the pause, so the next minute is the ladder's nudge, not a second resume.
    expect(sent[1]).toContain('Status check on task t-1')
    expect(readTasks(harness.files)[0]?.paused).toBeUndefined()
    expect(harness.errors.filter((entry) => entry.includes('Office quota continue'))).toHaveLength(1)
  })

  it('continues a day-budget pause on the next local day, never a per-task cap pause (D144)', async () => {
    const developer = session({ id: 'dev-1', name: 'Developer', officeRole: 'developer' })
    const harness = setup({ sessions: [developer] })
    harness.files.set(CONFIG_PATH, settingsText({ recovery: { autoContinueAfterRestart: false } }))
    const yesterday = 1_000 - 24 * 60 * 60_000
    writeTasks(harness.files, [
      storedTask({
        id: 't-day',
        title: 'Day paused',
        status: 'in-progress',
        developerSession: 'dev-1',
        paused: { reason: 'budget', at: yesterday, scope: 'day' },
        lastStep: staleStep('dev-1', yesterday)
      }),
      storedTask({
        id: 't-cap',
        title: 'Cap paused',
        status: 'in-progress',
        developerSession: 'dev-1',
        paused: { reason: 'budget', at: yesterday, scope: 'task' },
        lastStep: staleStep('dev-1', yesterday)
      })
    ])
    await harness.wiring.start()

    await harness.fireTimers(60_000)

    const tasks = readTasks(harness.files)
    expect(tasks.find((task) => task.id === 't-day')?.paused).toBeUndefined()
    expect(tasks.find((task) => task.id === 't-cap')?.paused?.reason).toBe('budget')
  })

  it('reminds the person once at 1 hour of open questions, and does not answer for them (D144)', async () => {
    let clock = 1_000
    const harness = setup({ sessions: [pm, techLead], io: { now: () => clock } })
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Pricing page', status: 'pending-question', heldFrom: 'in-progress' })
    ])
    writeQuestions(harness.files, [
      { id: 'q-1', task: 't-1', text: 'Monthly or yearly first?' },
      { id: 'q-2', task: 't-1', text: 'Which currency?' }
    ])
    await harness.wiring.start()

    clock = 1 + 30 * 60_000
    await harness.fireTimers(60_000)
    expect(harness.notices).toEqual([])
    clock = 1 + 61 * 60_000
    await harness.fireTimers(60_000)
    await harness.fireTimers(60_000)
    expect(harness.notices.map((notice) => notice.title)).toEqual(['Office: Pricing page waits for you'])
    expect(harness.notices[0]?.body).toContain('2 questions wait for your answer (1h)')
    clock = 1 + 4 * 60 * 60_000
    await harness.fireTimers(60_000)
    expect(harness.notices).toHaveLength(2)
    expect(readTasks(harness.files)[0]?.status).toBe('pending-question')
    expect(harness.toolCalls.filter((call) => call.name === 'send_prompt')).toEqual([])
  })

  it('tells the person once when queued work waits behind tasks that cannot move (D144)', async () => {
    const busyDeveloper = session({ id: 'dev-9', name: 'Developer', officeRole: 'developer' })
    const harness = setup({ sessions: [pm, techLead, busyDeveloper] })
    // One slot, held by a task that waits for the person's answers: the queue cannot start anything by itself.
    harness.files.set(
      CONFIG_PATH,
      settingsText({
        recovery: { autoContinueAfterRestart: false },
        workflow: { ...defaultOfficeSettingsFile().workflow, maxParallelDevelopers: 1 }
      })
    )
    writeTasks(harness.files, [
      storedTask({ id: 't-held', title: 'Held work', status: 'pending-question', heldFrom: 'in-progress', developerSession: 'dev-9' }),
      storedTask({ id: 't-queued', title: 'Queued work', status: 'planning', queuedDeveloper: { name: 'Q', at: 1 } })
    ])
    await harness.wiring.start()

    await harness.fireTimers(60_000)
    await harness.fireTimers(60_000)

    expect(harness.notices.map((notice) => notice.title)).toEqual(['Office: Queued work is waiting'])
    const queued = readTasks(harness.files).find((task) => task.id === 't-queued')
    expect(queued?.notes.join('\n')).toContain('"Held work" cannot move by itself')
  })

  it('starts a brand-new office from the given settings, and leaves an existing one alone (D144)', async () => {
    const economy = (): OfficeSettingsFile => ({ ...defaultOfficeSettingsFile(), templates: { pm: { model: 'haiku', effort: 'low' } } })
    const fresh = setup({ sessions: [], newOfficeSettings: economy })
    await fresh.wiring.start()
    expect(JSON.parse(fresh.files.get(CONFIG_PATH) ?? '{}').templates).toEqual({ pm: { model: 'haiku', effort: 'low' } })

    const existing = setup({ sessions: [], newOfficeSettings: economy })
    writeTasks(existing.files, [storedTask({ id: 't-1', title: 'Old work', status: 'done' })])
    await existing.wiring.start()
    expect(existing.files.has(CONFIG_PATH)).toBe(false)
  })

  it('keeps a quota pause while the window that cut it is still running', async () => {
    const developer = session({ id: 'dev-1', name: 'Developer', officeRole: 'developer' })
    const harness = setup({ sessions: [developer], claudeResetAt: 1_000 + 60 * 60_000 })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        developerSession: 'dev-1',
        paused: { reason: 'quota', at: -60_000 },
        lastStep: staleStep('dev-1', -60_000)
      })
    ])
    await harness.wiring.start()

    await harness.fireTimers(60_000)

    expect(readTasks(harness.files)[0]?.paused?.reason).toBe('quota')
    expect(harness.toolCalls.filter((call) => call.name === 'send_prompt')).toEqual([])
  })

  it('reroutes a task whose owner session is gone to the PM once', async () => {
    const harness = setup({ sessions: [] })
    await harness.wiring.start()
    // Written after start: start recovery only sees what existed when the app opened.
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        developerSession: 'gone-1',
        lastStep: staleStep('gone-1', -600_000)
      })
    ])

    await harness.fireTimers(60_000)

    expect(harness.created.map((input) => input.officeRole)).toEqual(['pm'])
    const sends = harness.toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sends).toHaveLength(1)
    expect(sends[0]?.args.session).toBe('created-1')
    const task = readTasks(harness.files)[0]
    expect(task?.notes.join('\n')).toContain('was missing; rerouted to PM')
    expect(task?.ownerRole).toBeUndefined()
  })

  it('recreates the ticket Tester of a test task whose owner session is gone', async () => {
    const harness = setup({ sessions: [] })
    await harness.wiring.start()
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'QA the fix',
        status: 'in-progress',
        intent: 'test',
        ownerRole: 'tester',
        testerSession: 'gone-1',
        ticketId: 'SHGHL-9',
        lastStep: staleStep('gone-1', -600_000)
      })
    ])

    await harness.fireTimers(60_000)

    expect(harness.created.map((input) => input.officeRole)).toEqual(['tester'])
    expect(harness.created[0]?.name).toBe('Tester · SHGHL-9 · t-1')
    const task = readTasks(harness.files)[0]
    expect(task?.testerSession).toBe('created-1')
    expect(task?.notes.join('\n')).toContain('recreated the missing Tester')
    expect(harness.toolCalls.filter((call) => call.name === 'send_prompt')).toHaveLength(1)
  })

  it('reports a recovery that keeps failing once, not every minute', async () => {
    const harness = setup({ sessions: [], failCreateSession: 'the folder is gone' })
    await harness.wiring.start()
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'QA the fix',
        status: 'in-progress',
        intent: 'test',
        ownerRole: 'tester',
        testerSession: 'gone-1',
        lastStep: staleStep('gone-1', -600_000)
      })
    ])

    await harness.fireTimers(60_000)
    await harness.fireTimers(60_000)

    expect(harness.errors.filter((entry) => entry.startsWith('office stuck owner:'))).toHaveLength(1)
  })
})

describe('createOfficeWiring D123 PM round and idle Office sessions', () => {
  const pm = session({ id: 'pm-1', name: 'Project Manager', officeRole: 'pm' })
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })

  it('sends the PM one board prompt after 15 minutes while a task is open', async () => {
    const harness = setup({ sessions: [pm] })
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', ownerRole: 'techlead' })
    ])
    await harness.wiring.start()

    await harness.fireTimers(PM_ROUND_MS)

    const sends = harness.toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sends).toHaveLength(1)
    expect(sends[0]?.args.session).toBe('pm-1')
    expect(String(sends[0]?.args.text)).toContain('[Office] PM round (every 15 min):')
    expect(String(sends[0]?.args.text)).toContain('t-1')
    expect(String(sends[0]?.args.text)).toContain('owner techlead')
  })

  it('sends nothing when no task is open', async () => {
    const harness = setup({ sessions: [pm] })
    writeTasks(harness.files, [
      storedTask({ id: 't-done', title: 'Done', status: 'done' }),
      storedTask({ id: 't-backlog', title: 'Later', status: 'backlog' })
    ])
    await harness.wiring.start()

    await harness.fireTimers(PM_ROUND_MS)

    expect(harness.toolCalls.filter((call) => call.name === 'send_prompt')).toEqual([])
  })

  it('skips the next round when nothing the PM can act on changed (D143)', async () => {
    const harness = setup({ sessions: [pm] })
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', ownerRole: 'techlead' }),
      storedTask({ id: 't-2', title: 'Waits for you', status: 'pending-question', heldFrom: 'in-progress' })
    ])
    await harness.wiring.start()
    const rounds = (): number =>
      harness.toolCalls.filter((call) => String(call.args.text).includes('[Office] PM round')).length

    await harness.fireTimers(PM_ROUND_MS)
    expect(rounds()).toBe(1)
    await harness.fireTimers(PM_ROUND_MS)
    expect(rounds()).toBe(1)

    // A status change is news: the next round goes out.
    const [first, second] = readTasks(harness.files)
    if (first === undefined || second === undefined) throw new Error('tasks missing')
    writeTasks(harness.files, [{ ...storedTask(first), status: 'review' }, storedTask(second)])
    await harness.fireTimers(PM_ROUND_MS)
    expect(rounds()).toBe(2)
  })

  it('sends no round for a board where every open task waits for the person or is paused (D143)', async () => {
    const harness = setup({ sessions: [pm] })
    harness.files.set(CONFIG_PATH, settingsText({ recovery: { autoContinueAfterRestart: false } }))
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Waits', status: 'pending-question', heldFrom: 'in-progress' }),
      storedTask({ id: 't-2', title: 'Paused', status: 'in-progress', paused: { reason: 'budget', at: 1 } })
    ])
    await harness.wiring.start()

    await harness.fireTimers(PM_ROUND_MS)

    expect(harness.toolCalls.filter((call) => String(call.args.text).includes('[Office] PM round'))).toEqual([])
  })

  it('sends every round when the quiet PM round is switched off (D143)', async () => {
    const harness = setup({ sessions: [pm] })
    harness.files.set(CONFIG_PATH, settingsText({ recovery: { quietPmRound: false } }))
    writeTasks(harness.files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', ownerRole: 'techlead' })])
    await harness.wiring.start()

    await harness.fireTimers(PM_ROUND_MS)
    await harness.fireTimers(PM_ROUND_MS)

    expect(harness.toolCalls.filter((call) => String(call.args.text).includes('[Office] PM round'))).toHaveLength(2)
  })

  it('never interrupts a working PM: that round is skipped', async () => {
    const harness = setup({ sessions: [pm] })
    writeTasks(harness.files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress' })])
    harness.setRuntime('pm-1', { ...runtime('pm-1'), activity: 'working' })
    await harness.wiring.start()

    await harness.fireTimers(PM_ROUND_MS)

    expect(harness.toolCalls.filter((call) => call.name === 'send_prompt')).toEqual([])
  })

  it('removes an Office developer whose last activity is 4h+ old and logs it', async () => {
    const developer = session({
      id: 'dev-1',
      name: 'Ada',
      officeRole: 'developer',
      createdAt: -20 * 60 * 60_000
    })
    const harness = setup({ sessions: [developer] })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'done',
        developerSession: 'dev-1',
        landed: { at: 1, message: 'Merged into main.' }
      })
    ])
    await harness.wiring.start()

    await harness.fireTimers(PM_ROUND_MS)
    await tick(5)

    expect(harness.removedSessions).toEqual(['dev-1'])
    expect(harness.files.get(join(USER_DATA, 'office', 'activity', 'office.jsonl'))).toContain(
      'Removed Ada: no activity for 4h+'
    )
  })

  it('lets the PM nudge a task owner and appends its message', async () => {
    const harness = setup({ sessions: [pm, techLead] })
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', ownerRole: 'techlead' })
    ])
    await harness.wiring.start()

    const result = await harness.callTool('pm', 'pm-1', 'office_nudge', {
      task_id: 't-1',
      message: 'Any news on the theme?'
    })

    expect(result).toContain('t-1')
    const sends = harness.toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sends).toHaveLength(1)
    expect(sends[0]?.args.session).toBe('tl-1')
    expect(String(sends[0]?.args.text)).toContain('Any news on the theme?')
    expect(readTasks(harness.files)[0]?.lastStep).toMatchObject({ label: 'Nudge', sessionId: 'tl-1' })
  })

  it('stops the 15-minute round with the Office', async () => {
    const harness = setup({ sessions: [pm] })
    writeTasks(harness.files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress' })])
    await harness.wiring.start()
    expect(harness.timerCount(PM_ROUND_MS)).toBe(1)

    await harness.wiring.stop()
    await harness.fireTimers(PM_ROUND_MS)

    // The stopped round never schedules itself again.
    expect(harness.timerCount(PM_ROUND_MS)).toBe(1)
  })
})


describe('createOfficeWiring D120 flow, slots and activity', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const developer = session({
    id: 'dev-1',
    name: 'Ada',
    officeRole: 'developer',
    cwd: 'C:\wt\ada',
    worktreeId: 'wt-1'
  })
  const tester = session({ id: 'tester-1', name: 'Tester · t-1', officeRole: 'tester' })

  /** The default workflow with the switches a flow test needs changed. */
  function workflow(patch: Partial<OfficeSettingsFile['workflow']> = {}): OfficeSettingsFile['workflow'] {
    return { ...defaultOfficeSettingsFile().workflow, ...patch }
  }

  it('sends a developer done to the Tester with the acceptance criteria, attempt and the repo commands', async () => {
    const harness = setup({ sessions: [techLead, developer] })
    harness.files.set(
      CONFIG_PATH,
      settingsText({
        workflow: workflow({ testBeforeDone: true }),
        repoCommands: { r1: { test: 'npm test', build: 'npm run build', setup: '', copyFiles: [] } }
      })
    )
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        developerSession: 'dev-1',
        repoId: 'r1',
        acceptance: ['The toggle works']
      })
    ])
    await harness.wiring.start()

    const answer = await harness.callTool('developer', 'dev-1', 'office_report', {
      task_id: 't-1',
      status: 'done',
      message: 'Built it.'
    })

    expect(answer).toContain('The app sent it to the Tester.')
    const task = readTasks(harness.files)[0]
    expect(task?.status).toBe('review')
    expect(task?.attempt).toBe(1)
    expect(task?.notes).toContain('Office sent it to the Tester')
    expect(harness.created[0]?.name).toBe('Tester · t-1')
    const brief = String(
      harness.toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === 'created-1').at(-1)
        ?.args.text
    )
    expect(brief).toContain('[Office] Test task t-1')
    expect(brief).toContain('The toggle works')
    expect(brief).toContain('Run: npm test')
    expect(brief).toContain('Run: npm run build')
    expect(brief).toContain('This is attempt 1')
  })

  it('sends a Tester fail straight back to the developer with a new attempt', async () => {
    const harness = setup({ sessions: [techLead, developer, tester] })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'review',
        developerSession: 'dev-1',
        testerSession: 'tester-1'
      })
    ])
    await harness.wiring.start()

    const answer = await harness.callTool('tester', 'tester-1', 'office_test_report', {
      task_id: 't-1',
      verdict: 'fail',
      summary: 'Suite red.'
    })

    expect(answer).toContain('The app sent it back to the developer.')
    const task = readTasks(harness.files)[0]
    expect(task?.status).toBe('in-progress')
    expect(task?.attempt).toBe(1)
    const brief = String(
      harness.toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === 'dev-1').at(-1)
        ?.args.text
    )
    expect(brief).toContain('Tester found problems on t-1 (attempt 1)')
    expect(brief).toContain('Suite red.')
  })

  it('closes a sub-task and asks the Tech Lead for the parent report', async () => {
    const harness = setup({ sessions: [techLead, developer] })
    writeTasks(harness.files, [
      storedTask({ id: 'p-1', title: 'Big feature', status: 'in-progress', origin: 'user' }),
      storedTask({
        id: 't-1',
        title: 'Part one',
        status: 'in-progress',
        origin: 'techlead',
        parentId: 'p-1',
        developerSession: 'dev-1'
      })
    ])
    await harness.wiring.start()

    const answer = await harness.callTool('developer', 'dev-1', 'office_report', {
      task_id: 't-1',
      status: 'done',
      message: 'Part done.'
    })

    expect(answer).toContain('The app closed the task.')
    const tasks = readTasks(harness.files)
    expect(tasks.find((task) => task.id === 't-1')?.status).toBe('done')
    expect(tasks.find((task) => task.id === 't-1')?.notes).toContain('Closed by Office: tested/reviewed')
    const brief = String(
      harness.toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === 'tl-1').at(-1)?.args
        .text
    )
    expect(brief).toContain('[Office] Every sub-task of p-1')
    expect(brief).toContain('t-1')

    // D120: the app's own move is in the task's activity.
    const entries = (await invoke(IPC.officeTaskActivity, 't-1')) as { readonly kind: string }[]
    expect(entries.some((entry) => entry.kind === 'flow')).toBe(true)
  })

  it('asks the Tech Lead for the report of a user task that has none', async () => {
    const harness = setup({ sessions: [techLead, developer] })
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1' })
    ])
    await harness.wiring.start()

    const answer = await harness.callTool('developer', 'dev-1', 'office_report', {
      task_id: 't-1',
      status: 'done',
      message: 'Built it.'
    })

    expect(answer).toContain('The app asked the Tech Lead for the report.')
    expect(readTasks(harness.files)[0]?.status).toBe('review')
    const brief = String(
      harness.toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === 'tl-1').at(-1)?.args
        .text
    )
    expect(brief).toContain('Write the completion report')
  })

  it('leaves the Tech Lead path alone when autoFlow is off', async () => {
    const harness = setup({ sessions: [techLead, developer] })
    harness.files.set(CONFIG_PATH, settingsText({ workflow: workflow({ autoFlow: false }) }))
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1' })
    ])
    await harness.wiring.start()

    const answer = await harness.callTool('developer', 'dev-1', 'office_report', {
      task_id: 't-1',
      status: 'done',
      message: 'Built it.'
    })

    expect(answer).not.toContain('The app')
    expect(readTasks(harness.files)[0]?.status).toBe('review')
    const brief = String(
      harness.toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === 'tl-1').at(-1)?.args
        .text
    )
    expect(brief).toContain('reported on t-1')
  })

  it('writes the developer branch diff and sends it to the reviewer', async () => {
    const reviewer = session({ id: 'sa-1', name: 'Solution Architect', officeRole: 'sa' })
    const harness = setup({
      sessions: [techLead, developer, reviewer],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      git: (_cwd, args) => (args[0] === 'diff' ? 'diff --git a/a b/a\n+line\n' : null)
    })
    harness.files.set(CONFIG_PATH, settingsText({ workflow: workflow({ reviewer: 'sa' }) }))
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1' })
    ])
    await harness.wiring.start()

    const answer = await harness.callTool('developer', 'dev-1', 'office_report', {
      task_id: 't-1',
      status: 'done',
      message: 'Built it.'
    })

    expect(answer).toContain('The app sent it to Solution Architect for review.')
    expect(harness.files.get(join(USER_DATA, 'office', 'reviews', 't-1.diff'))).toContain('diff --git')
    expect(readTasks(harness.files)[0]?.notes).toContain('Office sent it to Solution Architect for review')
    const brief = String(
      harness.toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === 'sa-1').at(-1)?.args
        .text
    )
    expect(brief).toContain('Read the diff at')
    expect(brief).toContain('t-1.diff')
  })

  it('drains the developer queue when a task closes and a slot frees', async () => {
    const harness = setup({ sessions: [techLead, developer] })
    harness.files.set(CONFIG_PATH, settingsText({ workflow: workflow({ maxParallelDevelopers: 1 }) }))
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'First', status: 'in-progress', developerSession: 'dev-1' }),
      storedTask({ id: 't-2', title: 'Second', status: 'planning' })
    ])
    await harness.wiring.start()

    const queued = await harness.callTool('techlead', 'tl-1', 'office_assign_developer', {
      task_id: 't-2',
      name: 'Bob'
    })
    expect(queued).toContain('is queued')
    expect(readTasks(harness.files).find((task) => task.id === 't-2')?.queuedDeveloper).toMatchObject({
      name: 'Bob'
    })
    // D120: the screen sees the slot state and the queue.
    expect((await harness.wiring.snapshot()).developerSlots).toEqual({ running: 1, max: 1, queued: 1 })

    await harness.wiring.jarvis.taskAction('t-1', 'cancel')
    await tick(10)

    const second = readTasks(harness.files).find((task) => task.id === 't-2')
    expect(second?.status).toBe('assigned')
    expect(second?.developerSession).toBe('created-1')
    expect(second?.queuedDeveloper).toBeUndefined()
    expect(second?.attempt).toBe(1)
    expect(harness.created[0]?.name).toBe('Bob')
    const brief = String(
      harness.toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === 'created-1').at(-1)?.args
        .text
    )
    expect(brief).toContain('Task t-2')
  })

  it('lists a tool call in the task activity and adds its sessions turns with their cost', async () => {
    const harness = setup({ sessions: [techLead], turns: { 'dev-1': [turn('dev-1', 500, 0.25)] } })
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1' })
    ])
    await harness.wiring.start()

    await harness.callTool('techlead', 'tl-1', 'office_get_task', { task_id: 't-1' })
    const entries = (await invoke(IPC.officeTaskActivity, 't-1')) as {
      readonly kind: string
      readonly actor: string
      readonly text: string
      readonly costUsd?: number
    }[]

    const toolEntry = entries.find((entry) => entry.kind === 'tool')
    expect(toolEntry?.actor).toBe('Tech Lead')
    expect(toolEntry?.text).toContain('office_get_task:')
    expect(entries.find((entry) => entry.kind === 'turn')?.costUsd).toBe(0.25)
    await expect(invoke(IPC.officeTaskActivity, 'missing')).rejects.toThrow(/No task with id missing/)
  })
})

describe('createOfficeWiring D120 landing, PRs and links', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const developer = session({
    id: 'dev-1',
    name: 'Ada',
    officeRole: 'developer',
    cwd: 'C:\\wt\\ada',
    worktreeId: 'wt-1'
  })
  const second = session({
    id: 'dev-2',
    name: 'Grace',
    officeRole: 'developer',
    cwd: 'C:\\wt\\grace',
    worktreeId: 'wt-2'
  })

  function workflow(patch: Partial<OfficeSettingsFile['workflow']> = {}): OfficeSettingsFile['workflow'] {
    return { ...defaultOfficeSettingsFile().workflow, ...patch }
  }

  function prJson(number: number, state: string, rollup: readonly unknown[] = []): string {
    return JSON.stringify({
      url: `https://github.com/o/r/pull/${String(number)}`,
      number,
      state,
      statusCheckRollup: rollup
    })
  }

  function ghFor(pr: (number: number, args: readonly string[]) => string): (cwd: string, args: readonly string[]) => string {
    return (_cwd, args) => {
      if (args[0] === 'pr' && args[1] === 'create') return 'https://github.com/o/r/pull/7'
      if (args[0] === 'pr' && args[1] === 'view') return pr(Number(args[2]), args)
      return '[]'
    }
  }

  it("records the PR and its note when workflow.landMode is 'pr'", async () => {
    const harness = setup({
      sessions: [developer],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      git: (_cwd, args) => (args[0] === 'push' ? '' : null),
      gh: ghFor((number) => prJson(number, 'OPEN'))
    })
    harness.files.set(CONFIG_PATH, settingsText({ workflow: workflow({ landMode: 'pr' }) }))
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'review', developerSession: 'dev-1', repoId: 'r1' })
    ])
    await harness.wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'land')

    const task = readTasks(harness.files)[0]
    expect(task?.pr).toMatchObject({ number: 7, state: 'open', checks: 'none' })
    expect(task?.notes).toContain('Opened PR #7')
    expect(task?.landed).toBeUndefined()
    expect(harness.mergedWorktrees).toEqual([])
    expect(harness.ghCalls.some((call) => call.args[0] === 'pr' && call.args[1] === 'create')).toBe(true)
    expect(harness.gitCalls.some((call) => call.args[0] === 'push')).toBe(true)
  })

  it('polls an open PR: red checks send the developer the CI brief with a new attempt', async () => {
    const harness = setup({
      sessions: [developer],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      gh: ghFor((number) =>
        prJson(number, 'OPEN', [{ name: 'build', status: 'COMPLETED', conclusion: 'FAILURE' }])
      )
    })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'review',
        developerSession: 'dev-1',
        repoId: 'r1',
        pr: { url: 'https://github.com/o/r/pull/3', number: 3, state: 'open', checks: 'pending', checkedAt: 900 }
      })
    ])
    await harness.wiring.start()

    await harness.fireTimers(120_000)
    await tick(20)

    const task = readTasks(harness.files)[0]
    expect(task?.status).toBe('in-progress')
    expect(task?.attempt).toBe(1)
    expect(task?.pr).toMatchObject({ state: 'open', checks: 'fail' })
    const brief = String(
      harness.toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === 'dev-1').at(-1)?.args
        .text
    )
    expect(brief).toContain('CI found problems on t-1 (attempt 1)')
    expect(brief).toContain('build')
  })

  it('polls an open PR: merged marks it landed and closes the task', async () => {
    const harness = setup({
      sessions: [developer],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      gh: ghFor((number) => prJson(number, 'MERGED'))
    })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'review',
        developerSession: 'dev-1',
        repoId: 'r1',
        pr: { url: 'https://github.com/o/r/pull/2', number: 2, state: 'open', checks: 'pass', checkedAt: 900 }
      })
    ])
    await harness.wiring.start()

    await harness.fireTimers(120_000)
    await tick(20)

    const task = readTasks(harness.files)[0]
    expect(task?.status).toBe('done')
    expect(task?.landed).toEqual({ at: 1_000, message: 'Merged PR #2' })
    expect(task?.pr).toMatchObject({ state: 'merged' })
    expect(harness.sleeping()).toContain('dev-1')
  })

  it('Land all lands every done task of the repo, oldest first, through the same serial land', async () => {
    const harness = setup({
      sessions: [developer, second],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada'), worktree('wt-2', 'r1', 'C:\\wt\\grace')],
      mergeDelayMs: 1
    })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'First',
        status: 'done',
        developerSession: 'dev-1',
        repoId: 'r1',
        createdAt: 1
      }),
      storedTask({
        id: 't-2',
        title: 'Second',
        status: 'done',
        developerSession: 'dev-2',
        repoId: 'r1',
        createdAt: 2
      })
    ])
    await harness.wiring.start()

    await invoke(IPC.officeLandAll, 'r1')

    expect(harness.mergedWorktrees).toEqual(['wt-1', 'wt-2'])
    expect(readTasks(harness.files).every((task) => task.landed !== undefined)).toBe(true)
    expect(harness.peakMerges()).toBe(1)
  })

  it('auto-lands a closed flow task when workflow.autoLand is on', async () => {
    const harness = setup({ sessions: [techLead, developer], worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')] })
    harness.files.set(
      CONFIG_PATH,
      settingsText({
        workflow: workflow({ autoLand: true, testBeforeDone: false, reviewer: '', reviewBeforeLand: false })
      })
    )
    writeTasks(harness.files, [
      storedTask({ id: 'p-1', title: 'Big feature', status: 'in-progress', origin: 'user' }),
      storedTask({
        id: 't-1',
        title: 'Part one',
        status: 'in-progress',
        origin: 'techlead',
        parentId: 'p-1',
        developerSession: 'dev-1',
        repoId: 'r1'
      })
    ])
    await harness.wiring.start()

    await harness.callTool('developer', 'dev-1', 'office_report', {
      task_id: 't-1',
      status: 'done',
      message: 'Part done.'
    })
    await tick(20)

    const task = readTasks(harness.files).find((candidate) => candidate.id === 't-1')
    expect(task?.status).toBe('done')
    expect(task?.landed).toBeDefined()
    expect(harness.mergedWorktrees).toEqual(['wt-1'])
  })

  it('opens a PR on demand whatever the land mode and refreshes one already open', async () => {
    const harness = setup({
      sessions: [developer],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      git: (_cwd, args) => (args[0] === 'push' ? '' : null),
      gh: ghFor((number) => prJson(number, 'OPEN'))
    })
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'review', developerSession: 'dev-1', repoId: 'r1' })
    ])
    await harness.wiring.start()

    await invoke(IPC.officeOpenPr, 't-1')
    expect(readTasks(harness.files)[0]?.pr).toMatchObject({ number: 7, state: 'open' })

    // A second Open PR sees an open one: it refreshes (a view call, no second create).
    await invoke(IPC.officeOpenPr, 't-1')
    expect(harness.ghCalls.filter((call) => call.args[1] === 'create')).toHaveLength(1)
    expect(harness.ghCalls.filter((call) => call.args[1] === 'view')).toHaveLength(2)
  })

  it("refuses a brief outside the briefs folder and opens the PR link's http URL", async () => {
    const harness = setup({ sessions: [techLead] })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'planning',
        briefPath: 'C:\\somewhere\\else\\brief.md',
        pr: { url: 'https://github.com/o/r/pull/9', number: 9, state: 'open', checks: 'pass', checkedAt: 900 }
      })
    ])
    await harness.wiring.start()

    await expect(invoke(IPC.officeOpenTaskLink, 't-1', 'brief')).rejects.toThrow(/briefs/)
    expect(harness.openedPaths).toEqual([])

    await invoke(IPC.officeOpenTaskLink, 't-1', 'pr')
    expect(harness.openedExternal).toEqual(['https://github.com/o/r/pull/9'])
  })
})

describe('createOfficeWiring D120 budget warnings and the day override', () => {
  const developer = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer' })
  const working = { 'dev-1': { ...runtime('dev-1'), activity: 'working' as const } }
  const STEP = { sessionId: 'dev-1', label: 'Assignment to Ada', prompt: 'Build it.', at: 5 }

  it('warns once when a task reaches 80% of its cap', async () => {
    const harness = setup({
      sessions: [developer],
      turns: { 'dev-1': [turn('dev-1', 500, 0.85)] }
    })
    harness.files.set(CONFIG_PATH, settingsText({ budget: { perTaskUsd: 1, perDayUsd: 0 } }))
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1' })
    ])
    await harness.wiring.start()

    await harness.fireTimers(30_000)
    await harness.fireTimers(30_000)

    expect(harness.notices.filter((notice) => notice.body === 'Dark mode used 80% of its budget')).toHaveLength(1)
    expect(readTasks(harness.files)[0]?.budgetWarned).toBe(true)
  })

  it('keeps the day cap Continue raised after a restart of the app', async () => {
    const first = setup({
      sessions: [developer],
      runtimes: working,
      turns: { 'dev-1': [turn('dev-1', 500, 0.2)] }
    })
    first.files.set(CONFIG_PATH, settingsText({ budget: { perTaskUsd: 0, perDayUsd: 0.1 } }))
    writeTasks(first.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1', lastStep: STEP })
    ])
    await first.wiring.start()

    await first.fireTimers(30_000)
    expect(readTasks(first.files)[0]?.paused).toMatchObject({ reason: 'budget' })

    await invoke(IPC.officeTaskAction, 't-1', 'continue')
    const saved = first.files.get(BUDGET_STATE_PATH) ?? ''
    expect(JSON.parse(saved).capUsd).toBeCloseTo(0.3)

    // A new wiring on the same folder reads the raise back and does not pause today again.
    const second = setup({
      sessions: [developer],
      runtimes: working,
      turns: { 'dev-1': [turn('dev-1', 500, 0.2)] },
      initialFiles: [[BUDGET_STATE_PATH, saved]]
    })
    second.files.set(CONFIG_PATH, settingsText({ budget: { perTaskUsd: 0, perDayUsd: 0.1 } }))
    writeTasks(second.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1', lastStep: STEP })
    ])
    await second.wiring.start()

    await second.fireTimers(30_000)

    expect(readTasks(second.files)[0]?.paused).toBeUndefined()
    expect((await second.wiring.snapshot()).todayCapUsd).toBeCloseTo(0.3)
  })
})

describe('createOfficeWiring D120 submit, brief cleanup, continue and setup', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const developer = session({
    id: 'dev-1',
    name: 'Ada',
    officeRole: 'developer',
    cwd: 'C:\\wt\\ada',
    worktreeId: 'wt-1'
  })
  const tester = session({ id: 'tester-1', name: 'Tester · SHGHL-9 · genera', officeRole: 'tester' })

  it('stores the acceptance criteria a submit passes, trimmed and without the blanks', async () => {
    const harness = setup({ sessions: [techLead] })
    await harness.wiring.start()

    await invoke(IPC.officeSubmitTask, 'Dark mode', 'Follow the theme.', null, {
      acceptance: ['  The toggle works ', '', 'It survives a restart']
    })

    expect(readTasks(harness.files)[0]?.acceptance).toEqual(['The toggle works', 'It survives a restart'])
  })

  it('refuses acceptance criteria that are not a list of text', async () => {
    const harness = setup({ sessions: [techLead] })
    await harness.wiring.start()

    await expect(
      invoke(IPC.officeSubmitTask, 'Dark mode', 'Follow the theme.', null, { acceptance: 'The toggle works' })
    ).rejects.toThrow(/acceptance criteria must be a list of text/)
    await expect(
      invoke(IPC.officeSubmitTask, 'Dark mode', 'Follow the theme.', null, { acceptance: ['ok', 3] })
    ).rejects.toThrow(/Every acceptance criterion must be text/)
    // Nothing was stored by either refused submit.
    expect(readTasks(harness.files)).toEqual([])
  })

  it('deletes a done task brief file and clears its briefPath', async () => {
    const removed: string[] = []
    const BRIEF_PATH = join(USER_DATA, 'office', 'briefs', 't-1-1000.md')
    const harness = setup({
      sessions: [tester],
      io: {
        readdir: async (path) =>
          path === join(USER_DATA, 'office', 'briefs') ? ['t-1-1000.md', 't-2-1000.md'] : [],
        removeFile: async (path) => {
          removed.push(path)
        }
      }
    })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'QA the fix',
        status: 'review',
        intent: 'test',
        ownerRole: 'tester',
        ticketId: 'SHGHL-9',
        testerSession: 'tester-1',
        report: { summary: 'QA PASS', at: 1, read: false },
        briefPath: BRIEF_PATH
      })
    ])
    await harness.wiring.start()

    await harness.callTool('tester', 'tester-1', 'office_test_report', {
      task_id: 't-1',
      verdict: 'pass',
      summary: 'All green.'
    })
    await tick(10)

    expect(readTasks(harness.files)[0]?.status).toBe('done')
    expect(removed).toEqual([BRIEF_PATH])
    expect(readTasks(harness.files)[0]?.briefPath).toBeUndefined()
  })

  it('Continue all resumes the restart-paused tasks in priority order', async () => {
    const second = session({ id: 'dev-2', name: 'Bob', officeRole: 'developer' })
    const harness = setup({ sessions: [developer, second] })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Low',
        status: 'in-progress',
        developerSession: 'dev-1',
        priority: 1,
        createdAt: 1,
        paused: { reason: 'restart', at: 1 },
        lastStep: { sessionId: 'dev-1', label: 'Assignment', prompt: 'Build it.', at: 1 }
      }),
      storedTask({
        id: 't-2',
        title: 'High',
        status: 'in-progress',
        developerSession: 'dev-2',
        priority: 3,
        createdAt: 2,
        paused: { reason: 'restart', at: 1 },
        lastStep: { sessionId: 'dev-2', label: 'Assignment', prompt: 'Build it.', at: 1 }
      })
    ])
    await harness.wiring.start()

    await invoke(IPC.officeContinueAll)

    const sends = harness.toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sends.map((call) => call.args.session)).toEqual(['dev-2', 'dev-1'])
    for (const task of readTasks(harness.files)) {
      expect(task.paused).toBeUndefined()
      expect(task.notes).toContain('Continued by the user')
    }
  })

  it('continues a restart-paused task by itself when autoContinueAfterRestart is on', async () => {
    const harness = setup({ sessions: [developer] })
    harness.files.set(CONFIG_PATH, settingsText({ autoContinueAfterRestart: true }))
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        developerSession: 'dev-1',
        paused: { reason: 'restart', at: 1 },
        lastStep: { sessionId: 'dev-1', label: 'Assignment', prompt: 'Build it.', at: 1 }
      })
    ])

    await harness.wiring.start()
    await tick(10)

    expect(readTasks(harness.files)[0]?.paused).toBeUndefined()
    expect(harness.toolCalls.filter((call) => call.name === 'send_prompt').map((call) => call.args.session)).toEqual([
      'dev-1'
    ])
  })

  it('tells the person once when a stuck task is left for the person', async () => {
    const pm = session({ id: 'pm-1', name: 'Project Manager', officeRole: 'pm' })
    const harness = setup({ sessions: [pm] })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        ownerRole: 'pm',
        lastStep: { sessionId: 'pm-1', label: 'Hand-off', prompt: 'Do it.', at: -1_200_000 },
        stuck: { role: 'pm', message: 'No progress; resent the last step', at: -400_000, count: 2 }
      })
    ])
    harness.setRuntime('pm-1', { ...runtime('pm-1'), activity: 'working' })
    await harness.wiring.start()
    harness.setRuntime('pm-1', undefined)

    await harness.fireTimers(60_000)
    await harness.fireTimers(60_000)

    const stuck = harness.notices.filter((notice) => notice.title === 'Office: Dark mode is stuck')
    expect(stuck).toHaveLength(1)
    expect(stuck[0]?.body).toContain('left for the person')
    expect(harness.sounds.filter((sound) => sound === 'office-question')).toHaveLength(1)
    expect(readTasks(harness.files)[0]?.stuck?.message).toContain('left for the person')
  })

  it('summarizes the BA into manual/conversation-<date>.md and then starts a fresh conversation', async () => {
    const ba = session({ id: 'ba-1', name: 'Business Analyst', officeRole: 'ba', cwd: 'C:\\office\\workspace\\ba' })
    const harness = setup({ sessions: [ba] })
    await harness.wiring.start()

    await invoke(IPC.officeSummarizeFreshAdvisor, 'ba')

    const sent = harness.toolCalls.find((call) => call.name === 'send_prompt' && call.args.session === 'ba-1')
    const text = String(sent?.args.text)
    expect(text).toContain('conversation-')
    expect(text).toContain('manual/')
    expect(harness.removedSessions).toContain('ba-1')
    expect(harness.created.some((input) => input.officeRole === 'ba')).toBe(true)
  })

  it('refuses to summarize the Tester', async () => {
    const harness = setup({ sessions: [tester] })
    await harness.wiring.start()

    await expect(invoke(IPC.officeSummarizeFreshAdvisor, 'tester')).rejects.toThrow(/Tester has no shared session/)
  })

  it('runs the repo setup and copies its files when a developer gets a new worktree', async () => {
    const runs: { readonly command: string; readonly cwd: string }[] = []
    const copied: { readonly from: string; readonly to: string }[] = []
    const harness = setup({
      sessions: [techLead],
      repos: [repo('r1', 'shop', 'C:\\src\\shop')],
      io: {
        runCommand: async (command, cwd) => {
          runs.push({ command, cwd })
          return { code: 0, output: 'hi' }
        },
        copyFile: async (from, to) => {
          copied.push({ from, to })
        }
      }
    })
    // A FILE in the repo (the setup io checks files; a folder of that name would not be copied).
    harness.files.set(join('C:\\src\\shop', '.env'), 'E2E=1')
    harness.files.set(
      CONFIG_PATH,
      settingsText({
        repoIds: ['r1'],
        repoCommands: { r1: { test: '', build: '', setup: 'echo hi', copyFiles: ['.env'] } }
      })
    )
    writeTasks(harness.files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'planning', repoId: 'r1' })])
    await harness.wiring.start()

    await harness.callTool('techlead', 'tl-1', 'office_assign_developer', { task_id: 't-1', name: 'Bob' })

    const worktreePath = 'C:\\wt\\office-bob-t-1'
    expect(runs).toEqual([{ command: 'echo hi', cwd: worktreePath }])
    expect(copied).toEqual([{ from: join('C:\\src\\shop', '.env'), to: join(worktreePath, '.env') }])
    expect(readTasks(harness.files)[0]?.notes.join('\n')).toContain('Worktree setup')
  })
})

describe("createOfficeWiring D121 the person's own flow", () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const pm = session({ id: 'pm-1', name: 'Project Manager', officeRole: 'pm' })
  const developer = session({
    id: 'dev-1',
    name: 'Ada',
    officeRole: 'developer',
    cwd: 'C:\\wt\\ada',
    worktreeId: 'wt-1'
  })
  const sa = session({ id: 'sa-1', name: 'Solution Architect', officeRole: 'sa' })
  const ba = session({ id: 'ba-1', name: 'Business Analyst', officeRole: 'ba' })
  const tester = session({ id: 'tester-1', name: 'Tester · t-1', officeRole: 'tester' })

  function plan(routes: readonly OfficeFlowRoute[], defaultRouteId = ''): OfficeFlowPlan {
    return { prompt: 'My own flow.', routes, defaultRouteId, compiledAt: 1 }
  }

  // develop -> review(SA) -> approve -> land(PR): the route the approve tests follow.
  const ship: OfficeFlowRoute = {
    id: 'ship',
    name: 'Ship it',
    match: { intent: 'build' },
    steps: [
      { kind: 'develop' },
      { kind: 'review', role: 'sa' },
      { kind: 'approve', when: 'always', note: 'Ready to ship?' },
      { kind: 'land', landMode: 'pr' }
    ]
  }

  /** The Git/gh fakes a review diff and a PR open need. */
  function reviewAndPr(options: { readonly pr?: boolean } = {}) {
    return {
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      git: (_cwd: string, args: readonly string[]) => {
        if (args[0] === 'diff') return 'diff --git a/a b/a\n+line\n'
        if (options.pr !== false && args[0] === 'push') return ''
        return null
      },
      ...(options.pr === false
        ? {}
        : {
            gh: (_cwd: string, args: readonly string[]) => {
              if (args[0] !== 'pr') return '[]'
              if (args[1] === 'create') return 'https://github.com/o/r/pull/7'
              return JSON.stringify({
                url: 'https://github.com/o/r/pull/7',
                number: 7,
                state: 'OPEN',
                statusCheckRollup: []
              })
            }
          })
    }
  }

  it('compileFlow returns the plan the PM wrote, keeping the prompt and validating the routes', async () => {
    const answer = [
      '```json',
      JSON.stringify({
        prompt: 'the PM rewrote my words',
        routes: [
          {
            id: 'feature',
            name: 'Feature',
            match: { intent: 'build', keywords: ['Crash'] },
            steps: [{ kind: 'develop' }, { kind: 'review', role: 'sa' }]
          }
        ],
        defaultRouteId: 'feature'
      }),
      '```'
    ].join('\n')
    const harness = setup({ sessions: [pm], lastAnswer: answer })
    await harness.wiring.start()

    const compiled = (await invoke(
      IPC.officeCompileFlow,
      'bugs: just a developer; features: developer then SA'
    )) as OfficeFlowPlan

    // The person's words are kept (the PM's copy of them is overwritten) and the routes are normalized.
    expect(compiled.prompt).toBe('bugs: just a developer; features: developer then SA')
    expect(compiled.routes.map((route) => route.id)).toEqual(['feature'])
    expect(compiled.routes[0]?.match).toEqual({ intent: 'build', keywords: ['crash'] })
    expect(compiled.routes[0]?.steps).toEqual([{ kind: 'develop' }, { kind: 'review', role: 'sa' }])
    expect(compiled.defaultRouteId).toBe('feature')
    expect(compiled.compiledAt).toBe(1_000)
    const sent = String(
      harness.toolCalls.find((call) => call.name === 'send_prompt' && call.args.session === 'pm-1')?.args.text
    )
    expect(sent).toContain('bugs: just a developer; features: developer then SA')
    expect(sent).toContain('Answer with ONLY the JSON object')
  })

  it('compileFlow refuses an empty prompt and an answer that is not JSON', async () => {
    const harness = setup({ sessions: [pm], lastAnswer: '{ this is not json }' })
    await harness.wiring.start()

    await expect(invoke(IPC.officeCompileFlow, '   ')).rejects.toThrow('Write the flow first.')
    await expect(invoke(IPC.officeCompileFlow, 'bugs: just a developer')).rejects.toThrow(
      /The PM's flow is not valid: .*Write it more plainly and compile again/
    )
  })

  it('gives a submitted task the route its words match, or the plan default', async () => {
    // One harness per submit: the fixture's newId is a constant, so two tasks in one store would share an id.
    const matched = setup({ sessions: [pm] })
    matched.files.set(
      CONFIG_PATH,
      settingsText({
        flowPlan: plan(
          [
            { id: 'bug', name: 'Bug fix', match: { keywords: ['crash'] }, steps: [{ kind: 'develop' }] },
            { id: 'feature', name: 'Feature', match: { keywords: ['feature'] }, steps: [{ kind: 'develop' }] }
          ],
          'feature'
        )
      })
    )
    await matched.wiring.start()
    await matched.wiring.submitTask({ title: 'Crash on login', description: 'The app crashes.' })
    expect(readTasks(matched.files)[0]?.flowRouteId).toBe('bug')

    const fallback = setup({ sessions: [pm] })
    fallback.files.set(
      CONFIG_PATH,
      settingsText({
        flowPlan: plan(
          [
            { id: 'bug', name: 'Bug fix', match: { keywords: ['crash'] }, steps: [{ kind: 'develop' }] },
            { id: 'feature', name: 'Feature', match: { keywords: ['feature'] }, steps: [{ kind: 'develop' }] }
          ],
          'feature'
        )
      })
    )
    await fallback.wiring.start()
    // No keyword fits: the plan's default route is written instead.
    await fallback.wiring.submitTask({ title: 'Add dark mode', description: 'Follow the system theme.' })
    expect(readTasks(fallback.files)[0]?.flowRouteId).toBe('feature')
  })

  it('leaves flowRouteId off a submitted task when no flow is saved', async () => {
    const harness = setup({ sessions: [pm] })
    await harness.wiring.start()

    await harness.wiring.submitTask({ title: 'Add dark mode', description: 'Follow the system theme.' })

    expect(readTasks(harness.files)[0]?.flowRouteId).toBeUndefined()
  })

  /** A task held at the route's 'approve' step by a real SA approval: the Question hub holds the confirm. */
  async function approvalHeld() {
    const harness = setup({ sessions: [techLead, developer, sa], ...reviewAndPr() })
    harness.files.set(CONFIG_PATH, settingsText({ flowPlan: plan([ship], 'ship') }))
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'review',
        developerSession: 'dev-1',
        flowRouteId: 'ship',
        flowStep: 1
      })
    ])
    await harness.wiring.start()

    const reviewed = await harness.callTool('sa', 'sa-1', 'office_review_report', {
      task_id: 't-1',
      verdict: 'approve',
      summary: 'Looks right.'
    })
    const question = (
      JSON.parse(harness.files.get(QUESTIONS_PATH) ?? '{"questions":[]}') as {
        questions: { id: string; task: string; text: string; context: string }[]
      }
    ).questions[0]
    return { harness, reviewed, question }
  }

  it('advances a route from develop to the SA review with the review brief', async () => {
    const harness = setup({ sessions: [techLead, developer, sa], ...reviewAndPr() })
    harness.files.set(CONFIG_PATH, settingsText({ flowPlan: plan([ship], 'ship') }))
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1', flowRouteId: 'ship' })
    ])
    await harness.wiring.start()

    const answer = await harness.callTool('developer', 'dev-1', 'office_report', {
      task_id: 't-1',
      status: 'done',
      message: 'Built it.'
    })

    expect(answer).toContain('The app sent it to Solution Architect for review.')
    const task = readTasks(harness.files)[0]
    expect(task?.flowStep).toBe(1)
    expect(task?.status).toBe('review')
    const brief = String(
      harness.toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === 'sa-1').at(-1)?.args.text
    )
    expect(brief).toContain('Read the diff at')
    expect(brief).toContain('t-1.diff')
  })

  it('asks ONE Question-hub approval after the review, then lands with the PR on a yes', async () => {
    const { harness, reviewed, question } = await approvalHeld()

    expect(reviewed).toContain('The app asked you to approve it.')
    expect(question?.task).toBe('t-1')
    // The confirm carries the flow's own note and the hub marker applyAnswers keys on.
    expect(question?.context.startsWith('[flow approval]')).toBe(true)
    expect(question?.text).toContain('Ready to ship?')
    const held = readTasks(harness.files)[0]
    expect(held?.status).toBe('pending-question')
    expect(held?.flowStep).toBe(2)

    await invoke(IPC.officeAnswerQuestions, [{ questionId: question?.id ?? '', selected: ['yes'], text: '' }])
    await tick(20)

    const task = readTasks(harness.files)[0]
    expect(task?.status).toBe('done')
    expect(task?.flowStep).toBe(3)
    expect(task?.pr).toMatchObject({ number: 7, state: 'open' })
    expect(harness.ghCalls.some((call) => call.args[0] === 'pr' && call.args[1] === 'create')).toBe(true)
    expect(harness.mergedWorktrees).toEqual([])
  })

  it('sends the developer the reason on a no at the approval step', async () => {
    const { harness, question } = await approvalHeld()

    await invoke(IPC.officeAnswerQuestions, [
      { questionId: question?.id ?? '', selected: ['no'], text: 'The header is wrong.' }
    ])
    await tick(20)

    const task = readTasks(harness.files)[0]
    expect(task?.status).toBe('in-progress')
    expect(task?.flowStep).toBe(0)
    expect(task?.attempt).toBe(1)
    const brief = String(
      harness.toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === 'dev-1').at(-1)?.args.text
    )
    expect(brief).toContain('Reviewer found problems on t-1 (attempt 1)')
    expect(brief).toContain('The header is wrong.')
    expect(harness.ghCalls.some((call) => call.args[0] === 'pr' && call.args[1] === 'create')).toBe(false)
  })

  it('sends a test pass on a route to the BA review step', async () => {
    const route: OfficeFlowRoute = {
      id: 'bugfix',
      name: 'Bug fix',
      match: { intent: 'build' },
      steps: [{ kind: 'develop' }, { kind: 'test' }, { kind: 'review', role: 'ba' }]
    }
    const harness = setup({ sessions: [techLead, developer, ba, tester], ...reviewAndPr() })
    harness.files.set(CONFIG_PATH, settingsText({ flowPlan: plan([route], 'bugfix') }))
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'review',
        developerSession: 'dev-1',
        testerSession: 'tester-1',
        flowRouteId: 'bugfix',
        flowStep: 1
      })
    ])
    await harness.wiring.start()

    const answer = await harness.callTool('tester', 'tester-1', 'office_test_report', {
      task_id: 't-1',
      verdict: 'pass',
      summary: 'All green.'
    })

    expect(answer).toContain('The app sent it to Business Analyst for review.')
    expect(readTasks(harness.files)[0]?.flowStep).toBe(2)
    const brief = String(
      harness.toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === 'ba-1').at(-1)?.args.text
    )
    expect(brief).toContain('Read the diff at')
  })

  it('refuses an SA review while the route waits for the BA', async () => {
    const route: OfficeFlowRoute = {
      id: 'two-reviews',
      name: 'Two reviews',
      match: {},
      steps: [
        { kind: 'develop' },
        { kind: 'review', role: 'ba' },
        { kind: 'review', role: 'sa' }
      ]
    }
    const harness = setup({ sessions: [techLead, developer, sa, ba], ...reviewAndPr() })
    harness.files.set(CONFIG_PATH, settingsText({ flowPlan: plan([route]) }))
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'review',
        developerSession: 'dev-1',
        flowRouteId: 'two-reviews',
        flowStep: 1
      })
    ])
    await harness.wiring.start()

    await expect(
      harness.callTool('sa', 'sa-1', 'office_review_report', {
        task_id: 't-1',
        verdict: 'approve',
        summary: 'Fine by me.'
      })
    ).rejects.toThrow(/waits for Business Analyst's review, not yours/)
  })

  it('keeps the D114/D120 test-only behaviour when the flow has no route for the task', async () => {
    const harness = setup({ sessions: [tester] })
    // A build-only route with no default: a test-only task is left to the built-in logic (the flowEvent guard).
    harness.files.set(CONFIG_PATH, settingsText({ flowPlan: plan([ship]) }))
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'QA the fix',
        status: 'review',
        intent: 'test',
        ownerRole: 'tester',
        testerSession: 'tester-1'
      })
    ])
    await harness.wiring.start()

    await harness.callTool('tester', 'tester-1', 'office_test_report', {
      task_id: 't-1',
      verdict: 'pass',
      summary: 'All green.'
    })

    const task = readTasks(harness.files)[0]
    expect(task?.status).toBe('done')
    expect(task?.flowStep).toBeUndefined()
    expect(task?.notes).toContain('Closed: test-only PASS, report in the Reports inbox')
  })
})

describe('createOfficeWiring D122 flow safety', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const pm = session({ id: 'pm-1', name: 'Project Manager', officeRole: 'pm' })
  const developer = session({
    id: 'dev-1',
    name: 'Ada',
    officeRole: 'developer',
    cwd: 'C:\\wt\\ada',
    worktreeId: 'wt-1'
  })
  const sa = session({ id: 'sa-1', name: 'Solution Architect', officeRole: 'sa' })

  function plan(routes: readonly OfficeFlowRoute[], defaultRouteId = ''): OfficeFlowPlan {
    return { prompt: 'My own flow.', routes, defaultRouteId, compiledAt: 1 }
  }

  /** The window's side of a settings save: the settings themselves, without the file's version field. */
  function settingsPayload(overrides: Partial<OfficeSettingsFile> = {}): Record<string, unknown> {
    const parsed = JSON.parse(settingsText(overrides)) as Record<string, unknown>
    delete parsed.version
    return parsed
  }

  function savedPlanVersion(files: ReadonlyMap<string, string>): number | undefined {
    const parsed = JSON.parse(files.get(CONFIG_PATH) ?? '{}') as { flowPlan?: { version?: number } }
    return parsed.flowPlan?.version
  }

  interface StoredQuestion {
    readonly id: string
    readonly task: string
    readonly askedBy: string
    readonly text: string
    readonly context: string
    readonly status: string
    readonly flow?: { readonly taskId: string; readonly step: number; readonly attempt: number }
    readonly expiresAt?: number
  }

  function readQuestions(files: ReadonlyMap<string, string>): StoredQuestion[] {
    return (JSON.parse(files.get(QUESTIONS_PATH) ?? '{"questions":[]}') as { questions: StoredQuestion[] }).questions
  }

  /** Changes one field of the first stored question: a test raises it for another attempt or with an expiry. */
  function rewriteQuestion(files: Map<string, string>, change: Partial<StoredQuestion>): void {
    const parsed = JSON.parse(files.get(QUESTIONS_PATH) ?? '{"questions":[]}') as { questions: StoredQuestion[] }
    parsed.questions = parsed.questions.map((question, index) => (index === 0 ? { ...question, ...change } : question))
    files.set(QUESTIONS_PATH, JSON.stringify(parsed))
  }

  function lastPrompt(harness: Pick<Awaited<ReturnType<typeof setup>>, 'toolCalls'>, sessionId: string): string {
    return String(
      harness.toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === sessionId).at(-1)?.args.text
    )
  }

  // develop -> SA review -> approve (every time) -> land(PR): the route the approval tests follow.
  const ship: OfficeFlowRoute = {
    id: 'ship',
    name: 'Ship it',
    match: { intent: 'build' },
    steps: [
      { kind: 'develop' },
      { kind: 'review', role: 'sa' },
      { kind: 'approve', when: 'always', note: 'Ready to ship?' },
      { kind: 'land', landMode: 'pr' }
    ]
  }

  /** The worktree, git and gh fakes a risk check and a PR open need. */
  function prFakes(numstat = '3\t1\tsrc/a.ts') {
    return {
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      git: (_cwd: string, args: readonly string[]) => {
        if (args[0] === 'diff') return numstat
        if (args[0] === 'push') return ''
        return null
      },
      gh: (_cwd: string, args: readonly string[]) => {
        if (args[0] !== 'pr') return '[]'
        if (args[1] === 'create') return 'https://github.com/o/r/pull/7'
        return JSON.stringify({ url: 'https://github.com/o/r/pull/7', number: 7, state: 'OPEN', statusCheckRollup: [] })
      }
    }
  }

  /** A task held at the route's approve step by a real SA review: the Question hub holds the confirm. */
  async function approvalHeld(extra: Partial<StoredTask> = {}) {
    const harness = setup({ sessions: [techLead, developer, sa], ...prFakes() })
    harness.files.set(CONFIG_PATH, settingsText({ flowPlan: plan([ship], 'ship') }))
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'review',
        developerSession: 'dev-1',
        flowRouteId: 'ship',
        flowStep: 1,
        attempt: 2,
        ...extra
      })
    ])
    await harness.wiring.start()

    await harness.callTool('sa', 'sa-1', 'office_review_report', {
      task_id: 't-1',
      verdict: 'approve',
      summary: 'Looks right.'
    })
    return { harness, question: readQuestions(harness.files)[0] }
  }

  it("keeps a task's copied route after the plan is saved again with other steps for the same route id", async () => {
    const copied: OfficeFlowRoute = {
      id: 'ship',
      name: 'Ship it',
      match: { intent: 'build' },
      steps: [{ kind: 'develop' }, { kind: 'land', landMode: 'merge' }]
    }
    const harness = setup({
      sessions: [techLead, developer],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')]
    })
    harness.files.set(CONFIG_PATH, settingsText({ flowPlan: plan([copied], 'ship') }))
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        developerSession: 'dev-1',
        flowRouteId: 'ship',
        flowRoute: copied
      })
    ])
    await harness.wiring.start()

    // The plan is recompiled: the same route id now has a Tester step the task never copied.
    const changed: OfficeFlowRoute = { ...copied, steps: [{ kind: 'develop' }, { kind: 'test' }, { kind: 'land' }] }
    await invoke(IPC.officeSetSettings, settingsPayload({ flowPlan: plan([changed], 'ship') }))

    await harness.callTool('developer', 'dev-1', 'office_report', {
      task_id: 't-1',
      status: 'done',
      message: 'Built it.'
    })
    await tick(20)

    // The copied route landed directly; the new plan's Tester step never ran.
    expect(harness.mergedWorktrees).toEqual(['wt-1'])
    expect(harness.toolCalls.some((call) => call.name === 'send_prompt' && call.args.session === 'tester-1')).toBe(false)
    expect(readTasks(harness.files)[0]?.status).toBe('done')
  })

  it('submitting a task stores flowRoute and flowVersion', async () => {
    const route: OfficeFlowRoute = {
      id: 'bug',
      name: 'Bug fix',
      match: { keywords: ['crash'] },
      steps: [{ kind: 'develop' }, { kind: 'land', landMode: 'merge' }]
    }
    const harness = setup({ sessions: [pm] })
    harness.files.set(CONFIG_PATH, settingsText({ flowPlan: { ...plan([route], 'bug'), version: 7 } }))
    await harness.wiring.start()

    await harness.wiring.submitTask({ title: 'Crash on login', description: 'The app crashes.' })

    const task = readTasks(harness.files)[0]
    expect(task?.flowRouteId).toBe('bug')
    expect(task?.flowRoute).toEqual(route)
    expect(task?.flowVersion).toBe(7)
  })

  it('bumps the plan version on a changed save and keeps it on an identical one', async () => {
    const first: OfficeFlowRoute = {
      id: 'bug',
      name: 'Bug fix',
      match: {},
      steps: [{ kind: 'develop' }, { kind: 'land' }]
    }
    const harness = setup()
    harness.files.set(CONFIG_PATH, settingsText({ flowPlan: { ...plan([first]), version: 2 } }))
    await harness.wiring.start()

    await invoke(IPC.officeSetSettings, settingsPayload({ flowPlan: { ...plan([first]), version: 2 } }))
    expect(savedPlanVersion(harness.files)).toBe(2)

    const changed: OfficeFlowRoute = { ...first, steps: [{ kind: 'develop' }, { kind: 'test' }, { kind: 'land' }] }
    await invoke(IPC.officeSetSettings, settingsPayload({ flowPlan: { ...plan([changed]), version: 2 } }))
    expect(savedPlanVersion(harness.files)).toBe(3)

    // A save with no change is not a new plan.
    await invoke(IPC.officeSetSettings, settingsPayload({ flowPlan: { ...plan([changed]), version: 3 } }))
    expect(savedPlanVersion(harness.files)).toBe(3)
  })

  it('lists a flow warning for a review step naming a switched-off adviser', async () => {
    const route: OfficeFlowRoute = {
      id: 'ship',
      name: 'Feature',
      match: {},
      steps: [{ kind: 'develop' }, { kind: 'review', role: 'sa' }]
    }
    const harness = setup()
    harness.files.set(
      CONFIG_PATH,
      settingsText({
        flowPlan: plan([route]),
        workflow: { ...defaultOfficeSettingsFile().workflow, disabledRoles: ['sa'] }
      })
    )
    await harness.wiring.start()

    const snapshot = await harness.wiring.snapshot()

    expect(snapshot.flowWarnings).toContainEqual({
      routeId: 'ship',
      text: 'Route "Feature" step 2: the Solution Architect is switched off.'
    })
  })

  it("ties an approval question to its task, step and attempt and asks it as the task's owner", async () => {
    const { question } = await approvalHeld({ ownerRole: 'pm' })

    expect(question?.askedBy).toBe('pm')
    expect(question?.flow).toEqual({ taskId: 't-1', step: 2, attempt: 2 })
    expect(question?.context.startsWith('[flow approval]')).toBe(true)
    expect(question?.text).toContain('Ready to ship?')
  })

  it('records an answer for an older attempt without moving the flow', async () => {
    const { harness, question } = await approvalHeld()
    // The person answers the approval the app raised at attempt 1, while the task is on attempt 2.
    rewriteQuestion(harness.files, { flow: { taskId: 't-1', step: 2, attempt: 1 } })

    await invoke(IPC.officeAnswerQuestions, [{ questionId: question?.id ?? '', selected: ['yes'], text: '' }])
    await tick(20)

    const task = readTasks(harness.files)[0]
    expect(task?.flowStep).toBe(2)
    // The hold ends and the task goes back to where it was; the stale answer moves nothing.
    expect(task?.status).toBe('review')
    expect(task?.notes).toContain('An answer for an older step was recorded; nothing moved.')
    expect(harness.mergedWorktrees).toEqual([])
    expect(harness.ghCalls.some((call) => call.args[0] === 'pr' && call.args[1] === 'create')).toBe(false)
  })

  it('answers an expired approval as yes on the periodic tick and the flow continues', async () => {
    const { harness, question } = await approvalHeld()
    rewriteQuestion(harness.files, { expiresAt: 900 })

    await harness.fireTimers(30_000)
    await tick(20)

    const task = readTasks(harness.files)[0]
    expect(task?.status).toBe('done')
    expect(task?.flowStep).toBe(3)
    expect(task?.pr).toMatchObject({ number: 7, state: 'open' })
    expect(readQuestions(harness.files)[0]?.status).toBe('answered')
    expect(readQuestions(harness.files)[0]?.id).toBe(question?.id)
  })

  it('skips an approve step without when for a small diff and asks for a migration change', async () => {
    const route: OfficeFlowRoute = {
      id: 'risky-ship',
      name: 'Risky ship',
      match: {},
      steps: [{ kind: 'develop' }, { kind: 'review', role: 'sa' }, { kind: 'approve' }, { kind: 'land' }]
    }
    const small = setup({
      sessions: [techLead, developer, sa],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      git: (_cwd, args) => (args[0] === 'diff' ? '3\t1\tsrc/a.ts' : null)
    })
    small.files.set(CONFIG_PATH, settingsText({ flowPlan: plan([route], 'risky-ship') }))
    writeTasks(small.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'review',
        developerSession: 'dev-1',
        flowRouteId: 'risky-ship',
        flowStep: 1
      })
    ])
    await small.wiring.start()
    await small.callTool('sa', 'sa-1', 'office_review_report', {
      task_id: 't-1',
      verdict: 'approve',
      summary: 'Looks right.'
    })
    await tick(20)

    expect(readQuestions(small.files)).toEqual([])
    expect(small.mergedWorktrees).toEqual(['wt-1'])
    expect(readTasks(small.files)[0]?.notes).toContain('Approve step skipped: not risky.')

    const risky = setup({
      sessions: [techLead, developer, sa],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      git: (_cwd, args) => (args[0] === 'diff' ? '3\t1\tdb/migrations/001.sql' : null)
    })
    risky.files.set(CONFIG_PATH, settingsText({ flowPlan: plan([route], 'risky-ship') }))
    writeTasks(risky.files, [
      storedTask({
        id: 't-1',
        title: 'Add the audit table',
        status: 'review',
        developerSession: 'dev-1',
        flowRouteId: 'risky-ship',
        flowStep: 1
      })
    ])
    await risky.wiring.start()
    await risky.callTool('sa', 'sa-1', 'office_review_report', {
      task_id: 't-1',
      verdict: 'approve',
      summary: 'Looks right.'
    })
    await tick(20)

    const question = readQuestions(risky.files)[0]
    expect(question?.context.startsWith('[flow approval]')).toBe(true)
    expect(question?.context).toContain('touches db/migrations/001.sql')
    expect(readTasks(risky.files)[0]?.status).toBe('pending-question')
    expect(risky.mergedWorktrees).toEqual([])
  })

  /** Built-in auto-land with the files the fake git reports as changed (the risk check reads --numstat). */
  function autoLandHarness(numstat: string) {
    const harness = setup({
      sessions: [developer],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      git: (_cwd, args) => {
        if (args[0] === 'diff') return numstat
        return null
      }
    })
    harness.files.set(
      CONFIG_PATH,
      settingsText({
        workflow: {
          ...defaultOfficeSettingsFile().workflow,
          autoLand: true,
          testBeforeDone: false,
          reviewer: '',
          reviewBeforeLand: false
        }
      })
    )
    // A sub-task closes (and auto-lands) on its developer's done; a user task would ask for its report first.
    writeTasks(harness.files, [
      storedTask({ id: 'p-1', title: 'Audit log', status: 'in-progress', origin: 'user' }),
      storedTask({
        id: 't-1',
        title: 'Add the audit table',
        status: 'in-progress',
        origin: 'techlead',
        parentId: 'p-1',
        developerSession: 'dev-1',
        repoId: 'r1'
      })
    ])
    return harness
  }

  it('holds a risky auto-land in a [risk approval] question and lands it on a yes', async () => {
    const harness = autoLandHarness('3\t1\tdb/migrations/001.sql')
    await harness.wiring.start()

    await harness.callTool('developer', 'dev-1', 'office_report', {
      task_id: 't-1',
      status: 'done',
      message: 'Built it.'
    })
    await tick(20)

    const question = readQuestions(harness.files)[0]
    expect(question?.context.startsWith('[risk approval]')).toBe(true)
    expect(readTasks(harness.files).find((task) => task.id === 't-1')?.status).toBe('pending-question')
    expect(harness.mergedWorktrees).toEqual([])

    await invoke(IPC.officeAnswerQuestions, [{ questionId: question?.id ?? '', selected: ['yes'], text: '' }])
    await tick(20)

    expect(readTasks(harness.files).find((task) => task.id === 't-1')?.status).toBe('done')
    expect(harness.mergedWorktrees).toEqual(['wt-1'])
  })

  it('sends the developer the risk reasons on a no to landing', async () => {
    const harness = autoLandHarness('3\t1\tdb/migrations/001.sql')
    await harness.wiring.start()

    await harness.callTool('developer', 'dev-1', 'office_report', {
      task_id: 't-1',
      status: 'done',
      message: 'Built it.'
    })
    await tick(20)
    const question = readQuestions(harness.files)[0]

    await invoke(IPC.officeAnswerQuestions, [
      { questionId: question?.id ?? '', selected: ['no'], text: 'The migration is too risky.' }
    ])
    await tick(20)

    const task = readTasks(harness.files).find((task) => task.id === 't-1')
    expect(task?.status).toBe('in-progress')
    expect(task?.attempt).toBe(1)
    expect(harness.mergedWorktrees).toEqual([])
    expect(lastPrompt(harness, 'dev-1')).toContain('touches db/migrations/001.sql')
  })

  it('gives the reviewer the worktree only while reviewerRunsCode is on', async () => {
    const route: OfficeFlowRoute = {
      id: 'review-only',
      name: 'Review it',
      match: {},
      steps: [{ kind: 'develop' }, { kind: 'review', role: 'sa' }]
    }
    const withCode = setup({
      sessions: [techLead, developer, sa],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      git: (_cwd, args) => (args[0] === 'diff' ? 'diff --git a/a b/a\n+line\n' : null)
    })
    withCode.files.set(CONFIG_PATH, settingsText({ flowPlan: plan([route], 'review-only') }))
    writeTasks(withCode.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        developerSession: 'dev-1',
        flowRouteId: 'review-only'
      })
    ])
    await withCode.wiring.start()
    await withCode.callTool('developer', 'dev-1', 'office_report', {
      task_id: 't-1',
      status: 'done',
      message: 'Built it.'
    })

    const withCodeBrief = lastPrompt(withCode, 'sa-1')
    expect(withCodeBrief).toContain('then work in C:\\wt\\ada')

    const diffOnly = setup({
      sessions: [techLead, developer, sa],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      git: (_cwd, args) => (args[0] === 'diff' ? 'diff --git a/a b/a\n+line\n' : null)
    })
    diffOnly.files.set(
      CONFIG_PATH,
      settingsText({
        flowPlan: plan([route], 'review-only'),
        workflow: { ...defaultOfficeSettingsFile().workflow, reviewerRunsCode: false }
      })
    )
    writeTasks(diffOnly.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        developerSession: 'dev-1',
        flowRouteId: 'review-only'
      })
    ])
    await diffOnly.wiring.start()
    await diffOnly.callTool('developer', 'dev-1', 'office_report', {
      task_id: 't-1',
      status: 'done',
      message: 'Built it.'
    })

    const diffOnlyBrief = lastPrompt(diffOnly, 'sa-1')
    expect(diffOnlyBrief).toContain('review only the diff file')
    expect(diffOnlyBrief).not.toContain('then work in C:\\wt\\ada')
  })

  it('officeMetrics returns the days it covered and refuses days 0', async () => {
    const harness = setup()
    await harness.wiring.start()

    const metrics = (await invoke(IPC.officeMetrics, 7)) as { days: number }
    expect(metrics.days).toBe(7)

    await expect(invoke(IPC.officeMetrics, 0)).rejects.toThrow('days must be a whole number from 1 to 365.')
  })
})

describe('createOfficeWiring D122 parallel work and sizes', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const sa = session({ id: 'sa-1', name: 'Solution Architect', officeRole: 'sa' })
  const ada = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer', cwd: 'C:\\wt\\ada', worktreeId: 'wt-1' })
  const bob = session({ id: 'dev-2', name: 'Bob', officeRole: 'developer', cwd: 'C:\\wt\\bob', worktreeId: 'wt-2' })

  /** Only the fields the scope rule reads; the rest of a stored task does not matter to it. */
  function task(partial: Partial<OfficeTask> & Pick<OfficeTask, 'id'>): OfficeTask {
    return { title: partial.id, description: '', status: 'in-progress', repoId: 'r1', ...partial } as OfficeTask
  }

  /** The workflow with no test gate and no reviewer, so a sub-task closes on its developer's done. */
  function plainWorkflow(extra: Record<string, unknown> = {}) {
    return {
      ...defaultOfficeSettingsFile().workflow,
      testBeforeDone: false,
      reviewer: '' as const,
      reviewBeforeLand: false,
      ...extra
    }
  }

  function promptsTo(harness: Pick<Awaited<ReturnType<typeof setup>>, 'toolCalls'>, sessionId: string): string[] {
    return harness.toolCalls
      .filter((call) => call.name === 'send_prompt' && call.args.session === sessionId)
      .map((call) => String(call.args.text))
  }

  it('scopeBlockersFor: only an active same-repo task whose files overlap blocks a scoped task', () => {
    const next = task({ id: 'n', scope: ['src/a/**'] })
    const running = task({ id: 'r', developerSession: 'dev-1', scope: ['src/a/x.ts'] })
    expect(scopeBlockersFor(next, [next, running]).map((blocker) => blocker.id)).toEqual(['r'])
    // Disjoint files, another repo, a finished or landed task, a task with no developer: none of them block.
    expect(scopeBlockersFor(next, [task({ id: 'd', developerSession: 'dev-1', scope: ['src/b/**'] })])).toEqual([])
    expect(scopeBlockersFor(next, [task({ id: 'o', developerSession: 'dev-1', repoId: 'r2' })])).toEqual([])
    expect(scopeBlockersFor(next, [task({ id: 'f', developerSession: 'dev-1', status: 'done' })])).toEqual([])
    expect(scopeBlockersFor(next, [task({ id: 'l', developerSession: 'dev-1', landed: { at: 1 } as OfficeTask['landed'] })])).toEqual([])
    expect(scopeBlockersFor(next, [task({ id: 'q' })])).toEqual([])
    // An unknown scope on the running side overlaps everything.
    expect(scopeBlockersFor(next, [task({ id: 'u', developerSession: 'dev-1' })]).map((blocker) => blocker.id)).toEqual(['u'])
    // A task without a scope never waits (today's behaviour), and a waiting task never blocks another one.
    expect(scopeBlockersFor(task({ id: 'plain' }), [running])).toEqual([])
    expect(scopeBlockersFor(next, [task({ id: 'w', developerSession: 'dev-1', scopeWait: ['x'] })])).toEqual([])
  })

  async function scopedHarness(nextScope: readonly string[] | undefined) {
    const harness = setup({
      sessions: [techLead, ada],
      repos: [repo('r1', 'shop', 'C:\\src\\shop')],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')]
    })
    harness.files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'], workflow: plainWorkflow() }))
    writeTasks(harness.files, [
      storedTask({ id: 'p-1', title: 'Checkout', status: 'in-progress', origin: 'user' }),
      storedTask({
        id: 't-1',
        title: 'Cart totals',
        status: 'in-progress',
        origin: 'techlead',
        parentId: 'p-1',
        repoId: 'r1',
        developerSession: 'dev-1',
        scope: ['src/cart/totals.ts']
      }),
      storedTask({
        id: 't-2',
        title: 'Cart badge',
        status: 'planning',
        origin: 'techlead',
        parentId: 'p-1',
        repoId: 'r1',
        ...(nextScope !== undefined ? { scope: nextScope } : {})
      })
    ])
    await harness.wiring.start()
    await harness.callTool('techlead', 'tl-1', 'office_assign_developer', { task_id: 't-2', name: 'Bob' })
    await tick(20)
    return harness
  }

  it('holds an assignment whose files overlap a running task and starts it when that task finishes', async () => {
    const harness = await scopedHarness(['src/cart/**'])

    const waiting = readTasks(harness.files).find((candidate) => candidate.id === 't-2')
    expect(waiting?.scopeWait).toEqual(['t-1'])
    expect(waiting?.notes).toContain('Waits for Cart totals: their files overlap.')
    expect(promptsTo(harness, 'created-1')).toEqual([])

    await harness.callTool('developer', 'dev-1', 'office_report', { task_id: 't-1', status: 'done', message: 'Done.' })
    await tick(30)

    const started = readTasks(harness.files).find((candidate) => candidate.id === 't-2')
    expect(started?.scopeWait).toBeUndefined()
    expect(promptsTo(harness, 'created-1').some((text) => text.includes('t-2'))).toBe(true)
  })

  it('assigns a sub-task without a scope at once, as before', async () => {
    const harness = await scopedHarness(undefined)

    expect(readTasks(harness.files).find((candidate) => candidate.id === 't-2')?.scopeWait).toBeUndefined()
    expect(promptsTo(harness, 'created-1').some((text) => text.includes('t-2'))).toBe(true)
  })

  it('asks the other developers of the repo to merge the base after a land, and clears it on their done', async () => {
    const harness = setup({
      sessions: [techLead, ada, bob],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada'), worktree('wt-2', 'r1', 'C:\\wt\\bob')]
    })
    harness.files.set(CONFIG_PATH, settingsText({ workflow: plainWorkflow({ autoLand: true }) }))
    writeTasks(harness.files, [
      storedTask({ id: 'p-1', title: 'Checkout', status: 'in-progress', origin: 'user' }),
      storedTask({
        id: 't-1',
        title: 'Cart totals',
        status: 'in-progress',
        origin: 'techlead',
        parentId: 'p-1',
        repoId: 'r1',
        developerSession: 'dev-1'
      }),
      storedTask({
        id: 't-2',
        title: 'Cart badge',
        status: 'in-progress',
        origin: 'techlead',
        parentId: 'p-1',
        repoId: 'r1',
        developerSession: 'dev-2'
      })
    ])
    await harness.wiring.start()

    await harness.callTool('developer', 'dev-1', 'office_report', { task_id: 't-1', status: 'done', message: 'Done.' })
    await tick(30)

    expect(harness.mergedWorktrees).toEqual(['wt-1'])
    const brief = promptsTo(harness, 'dev-2').at(-1) ?? ''
    expect(brief).toContain('Cart totals was merged into main.')
    expect(brief).toContain('git merge main')
    expect(readTasks(harness.files).find((candidate) => candidate.id === 't-2')?.syncBase).toEqual({ at: 1_000, base: 'main' })

    await harness.callTool('developer', 'dev-2', 'office_report', { task_id: 't-2', status: 'done', message: 'Merged and done.' })
    await tick(30)

    expect(readTasks(harness.files).find((candidate) => candidate.id === 't-2')?.syncBase).toBeUndefined()
  })

  it('sessionOverrideFor: a route step wins, else a small task takes the small-task model and effort', () => {
    const workflow = { smallTaskModel: 'haiku', smallTaskEffort: 'low' as const }
    expect(sessionOverrideFor({ size: 'S' }, undefined, undefined, workflow, 'developer')).toEqual({
      model: 'haiku',
      effort: 'low'
    })
    expect(sessionOverrideFor({}, { size: 'S' }, undefined, workflow, 'tester')).toEqual({ model: 'haiku', effort: 'low' })
    expect(sessionOverrideFor({ size: 'M' }, undefined, undefined, workflow, 'developer')).toEqual({})
    expect(sessionOverrideFor({ size: 'L' }, undefined, undefined, workflow, 'developer')).toEqual({})
    expect(sessionOverrideFor({ size: 'S' }, undefined, undefined, {}, 'developer')).toEqual({})
    // D107: the small-task model is a Claude model name; an OpenCode developer keeps its own model (effort only).
    expect(sessionOverrideFor({ size: 'S' }, undefined, undefined, workflow, 'developer', 'opencode')).toEqual({
      effort: 'low'
    })
    const route: OfficeFlowRoute = {
      id: 'r',
      name: 'R',
      match: {},
      steps: [{ kind: 'develop', model: 'opus', effort: 'high' }, { kind: 'test', model: 'sonnet' }]
    }
    expect(sessionOverrideFor({ size: 'S' }, undefined, route, workflow, 'developer')).toEqual({
      model: 'opus',
      effort: 'high'
    })
    // Per field: the test step names only a model, so the small-task effort still applies.
    expect(sessionOverrideFor({ size: 'S' }, undefined, route, workflow, 'tester')).toEqual({
      model: 'sonnet',
      effort: 'low'
    })
  })

  it('starts a developer for a small task on the small-task model and effort; an existing one keeps its own', async () => {
    const harness = setup({ sessions: [techLead, ada], repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    harness.files.set(
      CONFIG_PATH,
      settingsText({ repoIds: ['r1'], workflow: plainWorkflow({ smallTaskModel: 'haiku', smallTaskEffort: 'low' }) })
    )
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Typo in footer', status: 'planning', repoId: 'r1', size: 'S' })
    ])
    await harness.wiring.start()

    await harness.callTool('techlead', 'tl-1', 'office_assign_developer', { task_id: 't-1', name: 'Bob' })
    await tick(20)

    const created = session({ id: 'created-1', name: 'Bob · t-1', officeRole: 'developer', cwd: 'C:\\wt\\new' })
    const args = harness.wiring.launchExtrasFor(created).claudeArgs ?? []
    expect(args.join(' ')).toContain('--effort low')
    expect(args.join(' ')).toContain('--model haiku')

    // Ada was not created for the small task, so she keeps her usual launch options.
    const adaArgs = (harness.wiring.launchExtrasFor(ada).claudeArgs ?? []).join(' ')
    expect(adaArgs).not.toContain('--effort low')
    expect(adaArgs).not.toContain('haiku')
  })

  it('lifts a usage-limit pause when the worker reports again and moves the flow on', async () => {
    const harness = setup({ sessions: [techLead, ada], worktrees: [worktree('wt-1', 'r1', 'C:\wt\ada')] })
    harness.files.set(CONFIG_PATH, settingsText({ workflow: plainWorkflow({ autoLand: true }) }))
    writeTasks(harness.files, [
      storedTask({ id: 'p-1', title: 'Checkout', status: 'in-progress', origin: 'user' }),
      storedTask({
        id: 't-1',
        title: 'Cart totals',
        status: 'in-progress',
        origin: 'techlead',
        parentId: 'p-1',
        repoId: 'r1',
        developerSession: 'dev-1',
        paused: { reason: 'quota', at: 2 }
      })
    ])
    await harness.wiring.start()

    await harness.callTool('developer', 'dev-1', 'office_report', { task_id: 't-1', status: 'done', message: 'Done.' })
    await tick(30)

    const task = readTasks(harness.files).find((candidate) => candidate.id === 't-1')
    expect(task?.paused).toBeUndefined()
    expect(task?.notes).toContain('Continued: its worker reported again after the usage limit')
    expect(task?.status).toBe('done')
    expect(harness.mergedWorktrees).toEqual(['wt-1'])
  })

  it("keeps a created session's small-task model after an app restart", async () => {
    const harness = setup({ sessions: [techLead], repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    harness.files.set(
      CONFIG_PATH,
      settingsText({ repoIds: ['r1'], workflow: plainWorkflow({ smallTaskModel: 'haiku', smallTaskEffort: 'low' }) })
    )
    writeTasks(harness.files, [storedTask({ id: 't-1', title: 'Typo in footer', status: 'planning', repoId: 'r1', size: 'S' })])
    await harness.wiring.start()
    await harness.callTool('techlead', 'tl-1', 'office_assign_developer', { task_id: 't-1', name: 'Bob' })
    await tick(20)

    // A new wiring over the same files is the app after a restart: the session resumes on the model it was made with.
    const restarted = setup({ sessions: [techLead], initialFiles: [...harness.files.entries()] })
    await restarted.wiring.start()
    const created = session({ id: 'created-1', name: 'Bob · t-1', officeRole: 'developer', cwd: 'C:\\wt\\new' })
    const args = (restarted.wiring.launchExtrasFor(created).claudeArgs ?? []).join(' ')
    expect(args).toContain('--model haiku')
    expect(args).toContain('--effort low')
  })

  it("adds an adviser's measured ask cost to the task it was asked for, and nothing without a task", async () => {
    const harness = setup({
      sessions: [techLead, sa],
      turns: { 'sa-1': [turn('sa-1', 1_000, 0.4)] }
    })
    writeTasks(harness.files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress' })])
    await harness.wiring.start()

    await harness.callTool('techlead', 'tl-1', 'office_ask', { role: 'sa', question: 'Which stack?', task_id: 't-1' })
    await tick(10)
    expect(readTasks(harness.files)[0]?.adviserCostUsd).toBeCloseTo(0.4)

    await harness.callTool('techlead', 'tl-1', 'office_ask', { role: 'sa', question: 'Anything else?' })
    await tick(10)
    expect(readTasks(harness.files)[0]?.adviserCostUsd).toBeCloseTo(0.4)
  })
})
