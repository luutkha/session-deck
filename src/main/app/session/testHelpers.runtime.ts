// The shared scaffolding of the runtime suites (the usage-limit signal, the sleep and the wake): their mock pty,
// their fake attention and their setup. Not a test file: vitest only collects *.test.ts.

import { vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AttentionReason, HookEvent, Id, RuntimeState, Session, StoreData } from '../../../shared/types'
import { SessionStore } from '../../store'
import type { PtyManager, StartOptions } from '../../pty/PtyManager'
import type { AttentionService } from '../../attention/AttentionService'
import { createRuntimeRegistry, type RuntimeRegistry } from '../runtimeRegistry'
import { createSessionController, type SessionController } from '../sessionController'

/** The temp folders the quota helpers made in this run. */
const quotaDirs: string[] = []
/** The temp folders the sleep helpers made in this run. */
const sleepDirs: string[] = []

/** Removes the temp folders the runtime helpers made. */
export function cleanupRuntimeTempDirs(): void {
  for (const dir of quotaDirs) rmSync(dir, { recursive: true, force: true })
  quotaDirs.length = 0
  for (const dir of sleepDirs) rmSync(dir, { recursive: true, force: true })
  sleepDirs.length = 0
}

export function quotaTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sessiondeck-quota-ctl-'))
  quotaDirs.push(dir)
  return dir
}

export const LIMIT_LINE = 'Claude usage limit reached. Your limit will reset at 5pm (Europe/Berlin).'

export function quotaMakeSession(overrides: Partial<Session> & { id: Id }): Session {
  return {
    name: overrides.id,
    cwd: quotaTempDir(),
    groupId: null,
    statusId: null,
    order: 0,
    createdAt: 1,
    claudeArgs: [],
    claudeSessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    ...overrides
  }
}

function quotaStoreData(sessions: Session[]): StoreData {
  return { version: 1, sessions, groups: [], statuses: [], groupOrder: [] }
}

export interface QuotaFakePty {
  pty: PtyManager
  readonly starts: StartOptions[]
  failNextStart: boolean
  fireData(id: Id, data: string): void
  fireExit(id: Id, code: number | null): void
  setRunning(id: Id): void
}

export function createQuotaPty(): QuotaFakePty {
  const running = new Set<Id>()
  const exitListeners = new Set<(id: Id, code: number | null) => void>()
  let dataListener: (id: Id, data: string, seq: number) => void = () => {}
  const fake: QuotaFakePty = {
    pty: undefined as unknown as PtyManager,
    starts: [],
    failNextStart: false,
    fireData(id: Id, data: string): void {
      dataListener(id, data, 0)
    },
    fireExit(id: Id, code: number | null): void {
      running.delete(id)
      for (const cb of exitListeners) cb(id, code)
    },
    setRunning(id: Id): void {
      running.add(id)
    }
  }
  const start = (opts: StartOptions): void => {
    if (fake.failNextStart) {
      fake.failNextStart = false
      throw new Error('spawn failed')
    }
    fake.starts.push(opts)
    running.add(opts.sessionId)
  }
  fake.pty = {
    start,
    restart: start,
    kill(id: Id): void {
      running.delete(id)
    },
    isRunning: (id: Id): boolean => running.has(id),
    replay: (): { data: string; seq: number } => ({ data: '', seq: 0 }),
    onData(cb: (id: Id, data: string, seq: number) => void): () => void {
      dataListener = cb
      return () => {}
    },
    onExit(cb: (id: Id, code: number | null) => void): () => void {
      exitListeners.add(cb)
      return () => exitListeners.delete(cb)
    }
  } as unknown as PtyManager
  return fake
}

export function createQuotaAttention(): AttentionService {
  const map = new Map<Id, AttentionReason | null>()
  return {
    async start() {},
    async stop() {},
    claudeArgs: () => ['--settings', '/fake/settings.json'],
    envFor: (id: string) => ({ SESSIONDECK_SESSION_ID: id }),
    opencodeEnv: () => ({ OPENCODE_CONFIG_CONTENT: '{}' }),
    workerEnv: () => ({ OPENCODE_CONFIG_CONTENT: '{"plugin":[]}' }),
    endpoint: () => ({ port: 1, token: 't' }),
    noteOutput: () => {},
    noteInput: () => {},
    clear: (id: string) => map.delete(id),
    markUnread: () => undefined,
    get: (id: string) => map.get(id) ?? null,
    onChange: () => () => {},
    setSoundEnabled: () => {},
    suspend: () => {},
    forget: (id: string) => map.delete(id),
    raise: (id: string, reason: AttentionReason) => map.set(id, reason)
  } as unknown as AttentionService
}

export interface QuotaHarness {
  readonly controller: SessionController
  readonly fake: QuotaFakePty
  readonly runtime: RuntimeRegistry
  readonly onUsageLimit: ReturnType<typeof vi.fn>
  readonly onAgentError: ReturnType<typeof vi.fn>
  readonly userDataDir: string
}

export function setupQuota(sessions: Session[], withHook = true): QuotaHarness {
  const store = new SessionStore(quotaStoreData(sessions), { schedule: vi.fn() }, { newId: () => 'x', now: () => 1 })
  const fake = createQuotaPty()
  const runtime = createRuntimeRegistry()
  const onUsageLimit = vi.fn()
  const onAgentError = vi.fn()
  const userDataDir = quotaTempDir()
  const controller = createSessionController({
    store,
    pty: fake.pty,
    attention: createQuotaAttention(),
    runtime,
    sendPtyData: () => {},
    userDataDir,
    ...(withHook ? { onUsageLimit, onAgentError } : {})
  })
  return { controller, fake, runtime, onUsageLimit, onAgentError, userDataDir }
}

/** The entries written by logMainError, or '' when the file does not exist. */
export function quotaErrorLog(dir: string): string {
  try {
    return readFileSync(join(dir, 'main-errors.log'), 'utf-8')
  } catch {
    return ''
  }
}

export function quotaHook(sessionId: Id, event: HookEvent['event']): HookEvent {
  return { sessionId, event }
}

export function sleepTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sessiondeck-sleep-'))
  sleepDirs.push(dir)
  return dir
}

export function sleepMakeSession(overrides: Partial<Session> & { id: Id }): Session {
  return {
    name: overrides.id,
    cwd: sleepTempDir(),
    groupId: null,
    statusId: null,
    order: 0,
    createdAt: 1,
    claudeArgs: [],
    claudeSessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    ...overrides
  }
}

function sleepMakeStoreData(sessions: Session[]): StoreData {
  return { version: 1, sessions, groups: [], statuses: [], groupOrder: [] }
}

export interface SleepFakePty extends PtyManager {
  fireExit(id: Id, code: number | null): void
  getLastStartOpts(id: Id): StartOptions | undefined
  killCount(id: Id): number
}

export function createSleepPty(): SleepFakePty {
  const starts = new Map<Id, StartOptions>()
  const running = new Set<Id>()
  const kills = new Map<Id, number>()
  const exitListeners = new Set<(id: Id, code: number | null) => void>()

  const pty = {
    start(opts: StartOptions): void {
      starts.set(opts.sessionId, opts)
      running.add(opts.sessionId)
    },
    restart(opts: StartOptions): void {
      starts.set(opts.sessionId, opts)
      running.add(opts.sessionId)
    },
    kill(id: Id): void {
      kills.set(id, (kills.get(id) ?? 0) + 1)
      running.delete(id)
    },
    forget(id: Id): void {
      running.delete(id)
    },
    isRunning: (id: Id): boolean => running.has(id),
    replay: (): { data: string; seq: number } => ({ data: '', seq: 0 }),
    onData: (): (() => void) => () => {},
    onExit(cb: (id: Id, code: number | null) => void): () => void {
      exitListeners.add(cb)
      return () => exitListeners.delete(cb)
    },
    fireExit(id: Id, code: number | null): void {
      running.delete(id)
      for (const cb of exitListeners) cb(id, code)
    },
    getLastStartOpts: (id: Id): StartOptions | undefined => starts.get(id),
    killCount: (id: Id): number => kills.get(id) ?? 0
  } as unknown as SleepFakePty

  return pty
}

export function createSleepAttention(): AttentionService {
  const map = new Map<Id, AttentionReason | null>()
  return {
    injectHook: () => undefined,
    async start() {},
    async stop() {},
    claudeArgs: () => ['--settings', '/fake/settings.json'],
    envFor: (id: string) => ({ SESSIONDECK_SESSION_ID: id }),
    opencodeEnv: () => ({ OPENCODE_CONFIG_CONTENT: '{}' }),
    workerEnv: () => ({ OPENCODE_CONFIG_CONTENT: '{"plugin":[]}' }),
    prepareCursor: () => undefined,
    endpoint: () => ({ port: 1, token: 't' }),
    noteOutput: () => {},
    noteInput: () => {},
    clear: (id: string) => map.delete(id),
    markUnread: (_id: string) => undefined,
    get: (id: string) => map.get(id) ?? null,
    onChange: () => () => {},
    setSoundEnabled: () => {},
    suspend: (_id: string) => {},
    forget: (id: string) => map.delete(id),
    raise: (id: string, reason: AttentionReason) => map.set(id, reason)
  }
}

export interface SleepSetup {
  readonly controller: SessionController
  readonly store: SessionStore
  readonly pty: SleepFakePty
  readonly attention: AttentionService
  readonly runtime: RuntimeRegistry
}

export function setupSleep(sessions: Session[] = []): SleepSetup {
  const store = new SessionStore(sleepMakeStoreData(sessions), { schedule: vi.fn() }, { newId: () => 'x', now: () => 1 })
  const pty = createSleepPty()
  const attention = createSleepAttention()
  const runtime = createRuntimeRegistry()
  const userDataDir = sleepTempDir()
  const controller = createSessionController({
    store,
    pty,
    attention,
    runtime,
    sendPtyData: vi.fn(),
    userDataDir
  })
  return { controller, store, pty, attention, runtime }
}

export function sleepStateOf(runtime: RuntimeRegistry, id: Id): RuntimeState | undefined {
  return runtime.get(id)
}