// The shared scaffolding of the session-controller tests: the mock pty, the fake attention and the store setup
// every suite needs. It is not a test file (vitest only collects *.test.ts), so the helpers live here once.

import { vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AttentionReason, Id, RuntimeState, Session, StoreData } from '../../../shared/types'
import { SessionStore } from '../../store'
import { createActiveSessions } from '../activeSessions'
import { PtyManager, type StartOptions } from '../../pty/PtyManager'
import type { AttentionService } from '../../attention/AttentionService'
import { createRuntimeRegistry } from '../runtimeRegistry'
import { MAIN_ERROR_LOG_FILE } from '../errorLog'
import { createSessionController } from '../sessionController'

/** The temp folders the helpers made in this run. */
const mainCreatedDirs: string[] = []
/** The temp folders the hook helpers made in this run. */
const hookDirs: string[] = []

/** Removes the temp folders the helpers made (the suites that need a cleanup call this). */
export function cleanupTempDirs(): void {
  for (const dir of mainCreatedDirs) rmSync(dir, { recursive: true, force: true })
  mainCreatedDirs.length = 0
  for (const dir of hookDirs) rmSync(dir, { recursive: true, force: true })
  hookDirs.length = 0
}

export function mainTempDir(): string {
  return mkdtempSync(join(tmpdir(), 'sessiondeck-test-'))
}

export function mainMakeSession(overrides: Partial<Session> & { id: Id; name: string }): Session {
  return {
    cwd: mainTempDir(),
    groupId: null,
    statusId: null,
    order: 0,
    createdAt: Date.now(),
    claudeArgs: [],
    claudeSessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    ...overrides
  } as Session
}

function mainMakeStoreData(sessions: Session[] = []): StoreData {
  return {
    version: 1,
    sessions,
    groups: [],
    statuses: [
      { id: 'todo', name: 'Todo', color: '#9e9e9e' },
      { id: 'working', name: 'Working', color: '#42a5f5' }
    ],
    groupOrder: []
  }
}

export interface MainMockProcess {
  writes: string[]
  resizes: Array<{ cols: number; rows: number }>
  killed: boolean
  exitCode: number | null
  startOpts: StartOptions
  buffer: string
}

export interface MainTestPtyManager extends PtyManager {
  forgetCalls: Id[]
  fireData: (id: Id, data: string) => void
  fireExit: (id: Id, code: number | null) => void
  getLastStartOpts: (id: Id) => StartOptions | undefined
  writesOf: (id: Id) => string[]
}

export function createMainPty(): MainTestPtyManager {
  const processes = new Map<Id, MainMockProcess>()
  const dataListeners = new Set<(id: Id, data: string, seq: number) => void>()
  const exitListeners = new Set<(id: Id, code: number | null) => void>()
  const forgetCalls: Id[] = []

  const mockPty = {
    processes,
    dataListeners,
    exitListeners,
    forgetCalls,

    start(opts: StartOptions): void {
      const previous = processes.get(opts.sessionId)
      if (previous && !previous.killed) {
        throw new Error(`Session already running: ${opts.sessionId}`)
      }
      processes.set(opts.sessionId, {
        writes: [],
        resizes: [],
        killed: false,
        exitCode: null,
        startOpts: opts,
        buffer: ''
      })
    },

    restart(opts: StartOptions): void {
      const existing = processes.get(opts.sessionId)
      if (existing) {
        existing.killed = true
      }
      processes.set(opts.sessionId, {
        writes: [],
        resizes: [],
        killed: false,
        exitCode: null,
        startOpts: opts,
        buffer: ''
      })
    },

    write(id: Id, data: string): void {
      const proc = processes.get(id)
      if (!proc) throw new Error(`Session not running: ${id}`)
      proc.writes.push(data)
      proc.buffer += data
    },

    resize(id: Id, cols: number, rows: number): void {
      const proc = processes.get(id)
      if (!proc) return
      proc.resizes.push({ cols, rows })
    },

    kill(id: Id): void {
      const proc = processes.get(id)
      if (proc) proc.killed = true
    },

    killAll(): void {
      for (const proc of processes.values()) {
        proc.killed = true
      }
    },

    forget(id: Id): void {
      forgetCalls.push(id)
      processes.delete(id)
    },

    replay(id: Id): { data: string; seq: number } {
      const proc = processes.get(id)
      if (!proc) return { data: '', seq: 0 }
      return { data: proc.buffer, seq: proc.writes.length }
    },

    isRunning(id: Id): boolean {
      const proc = processes.get(id)
      return proc !== undefined && !proc.killed
    },

    onData(cb: (id: Id, data: string, seq: number) => void): () => void {
      dataListeners.add(cb)
      return () => dataListeners.delete(cb)
    },

    onExit(cb: (id: Id, code: number | null) => void): () => void {
      exitListeners.add(cb)
      return () => exitListeners.delete(cb)
    },

    fireData(id: Id, data: string): void {
      const proc = processes.get(id)
      if (proc) {
        proc.buffer += data
      }
      let seq = 0
      for (const cb of dataListeners) {
        seq++
        cb(id, data, seq)
      }
    },

    fireExit(id: Id, code: number | null): void {
      const proc = processes.get(id)
      if (proc) {
        proc.exitCode = code
        proc.killed = true
      }
      for (const cb of exitListeners) {
        cb(id, code)
      }
    },

    getLastStartOpts(id: Id): StartOptions | undefined {
      return processes.get(id)?.startOpts
    },

    writesOf(id: Id): string[] {
      return processes.get(id)?.writes ?? []
    },

    dispose(): void {
      for (const proc of processes.values()) {
        proc.killed = true
      }
      processes.clear()
      dataListeners.clear()
      exitListeners.clear()
    }
  } as unknown as MainTestPtyManager

  return mockPty
}

export function createMainAttention(): AttentionService {
  let started = true
  const settingsFilePath = '/fake/settings.json'
  const port = 12345
  const token = 'fake-token'
  const attentionMap = new Map<Id, AttentionReason | null>()

  return {
    injectHook: () => undefined,
    async start() {
      started = true
    },
    async stop() {
      started = false
    },
    claudeArgs(): string[] {
      if (!started) throw new Error('AttentionService not started')
      return ['--settings', settingsFilePath]
    },
    envFor(sessionId: string): Record<string, string> {
      if (!started) throw new Error('AttentionService not started')
      return {
        SESSIONDECK_SESSION_ID: sessionId,
        SESSIONDECK_PORT: String(port),
        SESSIONDECK_TOKEN: token
      }
    },
    opencodeEnv(): Record<string, string> {
      if (!started) throw new Error('AttentionService not started')
      return { OPENCODE_CONFIG_CONTENT: '{}' }
    },
    workerEnv(): Record<string, string> {
      return { OPENCODE_CONFIG_CONTENT: '{"plugin":[]}' }
    },
    prepareCursor(): void {},
    endpoint(): { port: number; token: string } {
      return { port, token }
    },
    noteOutput(_id: string): void {},
    noteInput(_id: string): void {},
    clear(id: string): void {
      attentionMap.delete(id)
    },
    markUnread(id: string): void {
      if (!attentionMap.has(id)) attentionMap.set(id, 'unread')
    },
    get(id: string): AttentionReason | null {
      return attentionMap.get(id) ?? null
    },
    onChange(_callback: (id: string, reason: AttentionReason | null) => void): () => void {
      return () => {}
    },
    setSoundEnabled(_enabled: boolean): void {},
    suspend(_id: string): void {},
    forget(id: string): void {
      attentionMap.delete(id)
    },
    raise(id: string, reason: AttentionReason): void {
      attentionMap.set(id, reason)
    }
  }
}

export function setupController(initialSessions: Session[] = [], extra: Partial<StoreData> = {}) {
  const initialData: StoreData = { ...mainMakeStoreData(initialSessions), ...extra }
  const saved: StoreData[] = []
  const saver = { schedule: (d: StoreData) => saved.push(d) }
  const deps = { newId: () => `id-${Date.now()}-${Math.random()}`, now: () => Date.now() }
  const store = new SessionStore(initialData, saver, deps)

  const pty = createMainPty()

  const attention = createMainAttention()
  const runtime = createRuntimeRegistry()

  const sendPtyData = vi.fn()
  const userDataDir = mainTempDir()
  mainCreatedDirs.push(userDataDir)

  const activeSessions = createActiveSessions()
  const controller = createSessionController({ store, pty, attention, runtime, sendPtyData, userDataDir, activeSessions })

  return { controller, store, pty, attention, runtime, sendPtyData, saved, userDataDir, activeSessions }
}

export function readErrorLog(dir: string): string {
  const path = join(dir, MAIN_ERROR_LOG_FILE)
  return existsSync(path) ? readFileSync(path, 'utf-8') : ''
}

export function hookTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sessiondeck-hooks-'))
  hookDirs.push(dir)
  return dir
}

export function hookSession(overrides: Partial<Session> & { id: Id }): Session {
  return {
    name: overrides.id,
    cwd: '/tmp/x',
    groupId: null,
    statusId: 'todo',
    order: 0,
    createdAt: 1,
    claudeArgs: [],
    ...overrides
  }
}

function hookData(sessions: Session[]): StoreData {
  return {
    version: 1,
    sessions,
    groups: [],
    statuses: [
      { id: 'todo', name: 'Todo', color: '#9e9e9e' },
      { id: 'working', name: 'Working', color: '#42a5f5' },
      { id: 'waiting', name: 'Waiting', color: '#ffb300' },
      { id: 'review', name: 'Review', color: '#ab47bc' },
      { id: 'done', name: 'Done', color: '#66bb6a' }
    ],
    groupOrder: []
  }
}

/**
 * The hook path only touches the store and the runtime registry. The pty and attention collaborators are inert
 * stubs, cast once here because the controller needs the full interfaces at construction time.
 */
export function setupHooks(sessions: Session[]) {
  const store = new SessionStore(hookData(sessions), { schedule: vi.fn() }, { newId: () => 'x', now: () => 10 })
  const runtime = createRuntimeRegistry()
  let dataHandler: (id: Id, data: string, seq: number) => void = () => {}
  const pty = {
    onData: (handler: typeof dataHandler): void => {
      dataHandler = handler
    },
    onExit: (): void => {},
    isRunning: (): boolean => false
  } as unknown as PtyManager
  const attention = {
    onChange: (): (() => void) => () => {},
    noteOutput: (): void => {},
    noteInput: (): void => {},
    clear: vi.fn(),
    forget: (): void => {}
  } as unknown as AttentionService
  const userDataDir = hookTempDir()
  const controller = createSessionController({
    store,
    pty,
    attention,
    runtime,
    sendPtyData: vi.fn(),
    userDataDir
  })
  const stateOf = (id: Id): RuntimeState | undefined => runtime.get(id)
  const output = (id: Id, data: string): void => dataHandler(id, data, 1)
  return { controller, store, runtime, stateOf, attention, output }
}