// The shared scaffolding of the agent suites (OpenCode, Cursor): their mock pty, their fake attention and the
// setup that installs the agent's CLI stub. Not a test file: vitest only collects *.test.ts.

import { vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AttentionReason, Id, RuntimeState, Session, StoreData } from '../../../shared/types'
import { SessionStore } from '../../store'
import type { PtyManager, StartOptions } from '../../pty/PtyManager'
import type { AttentionService } from '../../attention/AttentionService'
import { createRuntimeRegistry } from '../runtimeRegistry'
import { createSessionController } from '../sessionController'
import { setOpencodeSupportsStandaloneForTests } from '../../opencode/capabilities'
import { setCursorCommandRunnerForTests, resetCursorCommandCache } from '../../cursor/command'

/** The temp folders the OpenCode helpers made in this run. */
const opencodeDirs: string[] = []
/** The temp folders the Cursor helpers made in this run. */
const cursorDirs: string[] = []

/** Removes the temp folders the agent helpers made. */
export function cleanupAgentTempDirs(): void {
  for (const dir of opencodeDirs) rmSync(dir, { recursive: true, force: true })
  opencodeDirs.length = 0
  for (const dir of cursorDirs) rmSync(dir, { recursive: true, force: true })
  cursorDirs.length = 0
}

/** Resets the Cursor CLI stub (the suites that use the Cursor helpers call this). */
export function resetCursorCommand(): void {
  setCursorCommandRunnerForTests(null)
  resetCursorCommandCache()
}

export function ocTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sessiondeck-oc-'))
  opencodeDirs.push(dir)
  return dir
}

export const OC_ID = 'ses_abcdef12345678'

function ocMakeStoreData(sessions: Session[] = []): StoreData {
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

export interface ocMockProcess {
  killed: boolean
  exitCode: number | null
  startOpts: StartOptions
  buffer: string
}

export function createOpencodePty(): PtyManager & {
  fireExit: (id: Id, code: number | null) => void
  fireData: (id: Id, data: string) => void
  getLastStartOpts: (id: Id) => StartOptions | undefined
} {
  const processes = new Map<Id, ocMockProcess>()
  const dataListeners = new Set<(id: Id, data: string, seq: number) => void>()
  const exitListeners = new Set<(id: Id, code: number | null) => void>()

  const mock = {
    processes,

    start(opts: StartOptions): void {
      const previous = processes.get(opts.sessionId)
      if (previous && !previous.killed) {
        throw new Error(`Session already running: ${opts.sessionId}`)
      }
      processes.set(opts.sessionId, { killed: false, exitCode: null, startOpts: opts, buffer: '' })
    },

    restart(opts: StartOptions): void {
      const existing = processes.get(opts.sessionId)
      if (existing) existing.killed = true
      processes.set(opts.sessionId, { killed: false, exitCode: null, startOpts: opts, buffer: '' })
    },

    write(): void {},

    resize(): void {},

    kill(id: Id): void {
      const proc = processes.get(id)
      if (proc) proc.killed = true
    },

    killAll(): void {
      for (const proc of processes.values()) proc.killed = true
    },

    replay(id: Id): { data: string; seq: number } {
      const proc = processes.get(id)
      return { data: proc?.buffer ?? '', seq: 0 }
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

    fireExit(id: Id, code: number | null): void {
      const proc = processes.get(id)
      if (proc) {
        proc.exitCode = code
        proc.killed = true
      }
      for (const cb of exitListeners) cb(id, code)
    },

    fireData(id: Id, data: string): void {
      const proc = processes.get(id)
      if (proc) proc.buffer += data
      for (const cb of dataListeners) cb(id, data, 0)
    },

    getLastStartOpts(id: Id): StartOptions | undefined {
      return processes.get(id)?.startOpts
    },

    dispose(): void {
      processes.clear()
      dataListeners.clear()
      exitListeners.clear()
    }
  } as unknown as ReturnType<typeof createOpencodePty>

  return mock
}

export function createOpencodeAttention(): AttentionService {
  let started = true
  const attentionMap = new Map<Id, AttentionReason | null>()
  return {
    async start() {},
    async stop() {},
    claudeArgs(): string[] {
      if (!started) throw new Error('AttentionService not started')
      return ['--settings', '/fake/settings.json']
    },
    envFor(sessionId: string): Record<string, string> {
      return { SESSIONDECK_SESSION_ID: sessionId }
    },
    opencodeEnv(): Record<string, string> {
      if (!started) throw new Error('AttentionService not started')
      return { OPENCODE_CONFIG_CONTENT: '{"plugin":["file:///x.mjs"]}' }
    },
    workerEnv(): Record<string, string> {
      return { OPENCODE_CONFIG_CONTENT: '{"plugin":[]}' }
    },
    endpoint(): { port: number; token: string } {
      return { port: 1, token: 't' }
    },
    noteOutput(): void {},
    noteInput(): void {},
    clear(id: string): void {
      attentionMap.delete(id)
    },
    get(id: string): AttentionReason | null {
      return attentionMap.get(id) ?? null
    },
    onChange(): () => void {
      return () => {}
    },
    setSoundEnabled(): void {},
    suspend(_id: string): void {},
    forget(id: string): void {
      attentionMap.delete(id)
    },
    raise(id: string, reason: AttentionReason): void {
      attentionMap.set(id, reason)
    }
  } as unknown as AttentionService
}

export interface OpencodeSetupOptions {
  readonly runOpencode?: (args: string[]) => Promise<string>
  readonly opencodeHealthGraceMs?: number
  readonly onUsageLimit?: (id: Id) => void
}

export function setupOpencode(sessions: Session[] = [], options: OpencodeSetupOptions = {}) {
  // v2.x is the normal case here (--standalone present); the probe itself would spawn the real opencode CLI.
  setOpencodeSupportsStandaloneForTests(true)
  const saver = vi.fn()
  let nextId = 0
  const store = new SessionStore(ocMakeStoreData(sessions), { schedule: saver }, { newId: () => `new-id-${++nextId}`, now: () => 10 })
  const pty = createOpencodePty()
  const runtime = createRuntimeRegistry()
  const notice = vi.fn()
  const controller = createSessionController({
    store,
    pty,
    attention: createOpencodeAttention(),
    runtime,
    sendPtyData: vi.fn(),
    userDataDir: ocTempDir(),
    // Unit tests never spawn the real CLI: the default list is empty.
    runOpencode: options.runOpencode ?? (async () => '[]'),
    ...(options.opencodeHealthGraceMs !== undefined ? { opencodeHealthGraceMs: options.opencodeHealthGraceMs } : {}),
    ...(options.onUsageLimit !== undefined ? { onUsageLimit: options.onUsageLimit } : {})
  })
  controller.setNoticeHandler(notice)
  const stateOf = (id: Id): RuntimeState | undefined => runtime.get(id)
  return { controller, store, pty, runtime, stateOf, saver, notice }
}

export const CLAUDE_FLAGS = ['--dangerously-skip-permissions', '--session-id', '--resume', '--settings']

export function listRow(id: string, directory: string, at: number): string {
  return JSON.stringify([{ id, directory, created: at, updated: at }])
}

export const CHAT_ID = 'chat_12345678'


export function cursorTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sessiondeck-cursor-'))
  cursorDirs.push(dir)
  return dir
}

function cursorMakeStoreData(sessions: Session[] = []): StoreData {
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

export interface cursorMockProcess {
  killed: boolean
  exitCode: number | null
  startOpts: StartOptions
  buffer: string
}

export function createCursorPty(): PtyManager & { getLastStartOpts: (id: Id) => StartOptions | undefined } {
  const processes = new Map<Id, cursorMockProcess>()
  const mock = {
    start(opts: StartOptions): void {
      const previous = processes.get(opts.sessionId)
      if (previous && !previous.killed) throw new Error(`Session already running: ${opts.sessionId}`)
      processes.set(opts.sessionId, { killed: false, exitCode: null, startOpts: opts, buffer: '' })
    },
    restart(opts: StartOptions): void {
      const existing = processes.get(opts.sessionId)
      if (existing) existing.killed = true
      processes.set(opts.sessionId, { killed: false, exitCode: null, startOpts: opts, buffer: '' })
    },
    write(): void {},
    resize(): void {},
    kill(id: Id): void {
      const proc = processes.get(id)
      if (proc) proc.killed = true
    },
    killAll(): void {
      for (const proc of processes.values()) proc.killed = true
    },
    forget(id: Id): void {
      processes.delete(id)
    },
    replay(id: Id): { data: string; seq: number } {
      const proc = processes.get(id)
      return { data: proc?.buffer ?? '', seq: 0 }
    },
    isRunning(id: Id): boolean {
      const proc = processes.get(id)
      return proc !== undefined && !proc.killed
    },
    onData(): () => void {
      return () => {}
    },
    onExit(): () => void {
      return () => {}
    },
    getLastStartOpts(id: Id): StartOptions | undefined {
      return processes.get(id)?.startOpts
    },
    dispose(): void {
      processes.clear()
    }
  } as unknown as PtyManager & { getLastStartOpts: (id: Id) => StartOptions | undefined }
  return mock
}

export function createCursorAttention(): AttentionService & { prepareCursor: ReturnType<typeof vi.fn> } {
  const attentionMap = new Map<Id, AttentionReason | null>()
  return {
    async start() {},
    async stop() {},
    claudeArgs: (): string[] => ['--settings', '/fake/settings.json'],
    envFor: (sessionId: string): Record<string, string> => ({ SESSIONDECK_SESSION_ID: sessionId }),
    opencodeEnv: (): Record<string, string> => ({ OPENCODE_CONFIG_CONTENT: '{}' }),
    workerEnv: (): Record<string, string> => ({ OPENCODE_CONFIG_CONTENT: '{"plugin":[]}' }),
    prepareCursor: vi.fn(),
    endpoint: (): { port: number; token: string } => ({ port: 1, token: 't' }),
    noteOutput(): void {},
    noteInput(): void {},
    clear: vi.fn((id: string) => {
      attentionMap.delete(id)
    }),
    get: (id: string): AttentionReason | null => attentionMap.get(id) ?? null,
    onChange: (): (() => void) => () => {},
    setSoundEnabled(): void {},
    suspend(_id: string): void {},
    forget(id: string): void {
      attentionMap.delete(id)
    },
    raise(id: string, reason: AttentionReason): void {
      attentionMap.set(id, reason)
    }
  } as unknown as AttentionService & { prepareCursor: ReturnType<typeof vi.fn> }
}

export function setupCursor(sessions: Session[] = [], options: { prepareCursorThrows?: boolean } = {}) {
  // A session start must never spawn the real CLI in a unit test.
  setCursorCommandRunnerForTests((command) => command === 'cursor-agent')
  const store = new SessionStore(cursorMakeStoreData(sessions), { schedule: vi.fn() }, { newId: () => 'new-id', now: () => 10 })
  const pty = createCursorPty()
  const attention = createCursorAttention()
  if (options.prepareCursorThrows === true) attention.prepareCursor.mockImplementation(() => { throw new Error('hooks.json is not valid JSON') })
  const runtime = createRuntimeRegistry()
  const controller = createSessionController({
    store,
    pty,
    attention,
    runtime,
    sendPtyData: vi.fn(),
    userDataDir: cursorTempDir()
  })
  const stateOf = (id: Id): RuntimeState | undefined => runtime.get(id)
  return { controller, store, pty, attention, runtime, stateOf }
}