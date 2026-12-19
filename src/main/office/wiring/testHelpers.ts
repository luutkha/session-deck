// Office mode (D101): the shared test harness of the Office wiring — the fake session store, the fake io and

// the fake Jarvis tools, so every capability's test drives the same wiring without touching Electron.

import { vi } from 'vitest'
import { basename, join, resolve, sep } from 'node:path'
import type { IncomingHttpHeaders } from 'node:http'
import type { OfficeFlowRoute, OfficeSettingsFile } from '../../../shared/officeTypes'
import { defaultOfficeSettingsFile } from '../../../shared/officeWorkflow'
import type { MergeResult, Repo, RuntimeState, Session, TimelineTurn, Worktree } from '../../../shared/types'
import type { SessionStore } from '../../store/SessionStore'
import type { SessionController } from '../../app/sessionController'
import type { OfficeWiring, OfficeWiringDeps, OfficeWiringIo } from '../officeWiring'
import { createOfficeWiring } from '../officeWiring'
import { OFFICE_ROLE_HEADER, OFFICE_SESSION_HEADER } from '../officeContract'
import type { McpTool } from '../../jarvis/mcpProtocol'

export { basename, join, resolve, sep } from 'node:path'
export type { IncomingHttpHeaders } from 'node:http'
export type { OfficeConfigImportPreview, OfficeFlowPlan, OfficeFlowRoute, OfficeSettingsFile, OfficeSnapshot } from '../../../shared/officeTypes'
export { defaultOfficeSettingsFile } from '../../../shared/officeWorkflow'
export type { MergeResult, Repo, RuntimeState, Session, TimelineTurn, Worktree } from '../../../shared/types'
export { IPC } from '../../../shared/ipc'
export type { SessionStore } from '../../store/SessionStore'
export type { SessionController } from '../../app/sessionController'
export type { OfficeReportDeps, OfficeWiring, OfficeWiringDeps, OfficeWiringIo } from '../officeWiring'
export { createOfficeWiring, findDeveloper, readTaskReport, saveTaskReport, scopeBlockersFor, sessionOverrideFor } from '../officeWiring'
export type { OfficeTask } from '../officeContract'
export { PM_ROUND_MS } from '../officeWiringLogic'
export { createOfficeTasks } from '../officeTasks'
export { buildConfigExport } from '../officeConfigTransfer'
export { OFFICE_ROLE_HEADER, OFFICE_SESSION_HEADER } from '../officeContract'
export type { McpTool } from '../../jarvis/mcpProtocol'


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

export const USER_DATA = 'C:\\data'
export const CONFIG_PATH = join(USER_DATA, 'office', 'config.json')
export const TASKS_PATH = join(USER_DATA, 'office', 'tasks.json')
export const QUESTIONS_PATH = join(USER_DATA, 'office', 'questions.json')
export const DEVELOPERS_PATH = join(USER_DATA, 'office', 'developers.json')
export const TEMPLATES_PATH = join(USER_DATA, 'office', 'templates.json')
export const REPORTS_DIR = join(USER_DATA, 'office', 'reports')
export const KNOWLEDGE_PATH = join(USER_DATA, 'office', 'knowledge.json')
export const BUDGET_STATE_PATH = join(USER_DATA, 'office', 'budget-state.json')
export const HUB_ROOT = join(USER_DATA, 'office', 'hubs')

export function session(partial: Partial<Session> & Pick<Session, 'id' | 'name'>): Session {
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

export function repo(id: string, name: string, path: string): Repo {
  return { id, name, path, createdAt: 1, collapsed: false }
}

export function worktree(id: string, repoId: string, path: string): Worktree {
  return { id, repoId, name: id, branch: id, path, baseBranch: 'main', baseCommit: 'abc', createdAt: 1, collapsed: false }
}

export function runtime(sessionId: string): RuntimeState {
  return { sessionId, run: 'running', exitCode: null, attention: null }
}

export interface StoredTask {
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

export function readTasks(files: ReadonlyMap<string, string>): StoredTask[] {
  const text = files.get(TASKS_PATH)
  return text === undefined ? [] : (JSON.parse(text) as { tasks: StoredTask[] }).tasks
}

export function writeTasks(files: Map<string, string>, tasks: readonly Record<string, unknown>[]): void {
  files.set(TASKS_PATH, JSON.stringify({ version: 1, tasks }))
}

export function storedTask(partial: Partial<StoredTask> & Pick<StoredTask, 'id' | 'title'>): Record<string, unknown> {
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

export function writeQuestions(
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

export function settingsText(overrides: Partial<OfficeSettingsFile> = {}): string {
  return JSON.stringify({ version: 3, ...defaultOfficeSettingsFile(), ...overrides })
}

export interface SetupOptions {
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

export function turn(sessionId: string, startedAt: number, costUsd: number | null): TimelineTurn {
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

export function setup(options: SetupOptions = {}) {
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
export async function tick(times = 3): Promise<void> {
  for (let index = 0; index < times; index += 1) await new Promise((done) => setTimeout(done, 0))
}

/** The window's side of an IPC call: the handler registered by registerIpc (which imports Electron lazily). */
export async function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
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
export async function handOffToTechLead(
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
export function techLeadPrompt(harness: Pick<Awaited<ReturnType<typeof setup>>, 'toolCalls'>): string {
  const sent = [...harness.toolCalls]
    .reverse()
    .find((call) => call.name === 'send_prompt' && call.args.session === 'tl-1')
  return String(sent?.args.text)
}

