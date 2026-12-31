// The shared scaffolding of the Code-mode suites (worktrees, shell sessions): their fake pty and their store
// harness. Not a test file: vitest only collects *.test.ts.

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { AttentionReason, Id, StoreData } from '../../../shared/types'
import { SessionStore } from '../../store'
import { emptyStore } from '../../store/reducers'
import type { PtyManager, StartOptions } from '../../pty/PtyManager'
import type { AttentionService } from '../../attention'
import { createRuntimeRegistry } from '../runtimeRegistry'
import { createSessionController, type SessionController } from '../sessionController'

/** The temp folders the Code-mode helpers made in this run. */
const codeTmpDirs: string[] = []

/** Removes the temp folders the Code-mode helpers made. */
export async function cleanupCodeTempDirs(): Promise<void> {
  await Promise.all(codeTmpDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
}

export const SHA = 'd'.repeat(40)

export async function codeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sd-controller-code-'))
  codeTmpDirs.push(dir)
  return dir
}

/** A PTY stand-in: records starts and kills, and lets a test fire an exit. */
export function fakePty() {
  const starts: StartOptions[] = []
  const killed: Id[] = []
  const forgetCalls: Id[] = []
  const running = new Map<Id, boolean>()
  const exitListeners = new Set<(id: Id, code: number | null) => void>()
  const pty = {
    starts,
    killed,
    forgetCalls,
    start(opts: StartOptions): void {
      if (running.get(opts.sessionId)) throw new Error(`Session already running: ${opts.sessionId}`)
      running.set(opts.sessionId, true)
      starts.push(opts)
    },
    restart(opts: StartOptions): void {
      running.set(opts.sessionId, true)
      starts.push(opts)
    },
    kill(id: Id): void {
      running.set(id, false)
      killed.push(id)
    },
    forget(id: Id): void {
      forgetCalls.push(id)
      running.delete(id)
    },
    isRunning(id: Id): boolean {
      return running.get(id) === true
    },
    replay(): { data: string; seq: number } {
      return { data: '', seq: 0 }
    },
    write(): void {},
    resize(): void {},
    onData(): () => void {
      return () => {}
    },
    onExit(cb: (id: Id, code: number | null) => void): () => void {
      exitListeners.add(cb)
      return () => exitListeners.delete(cb)
    },
    fireExit(id: Id, code: number | null): void {
      running.set(id, false)
      for (const cb of exitListeners) cb(id, code)
    }
  }
  return pty
}

export function fakeAttention(): AttentionService {
  const reasons = new Map<Id, AttentionReason>()
  return {
    claudeArgs: () => ['--settings', 'x.json'],
    envFor: (id: string) => ({ SESSIONDECK_SESSION_ID: id }),
    opencodeEnv: () => ({ OPENCODE_CONFIG_CONTENT: '{}' }),
    workerEnv: () => ({ OPENCODE_CONFIG_CONTENT: '{"plugin":[]}' }),
    noteOutput(): void {},
    noteInput(): void {},
    clear: (id: Id) => reasons.delete(id),
    suspend(): void {},
    forget: (id: Id) => reasons.delete(id),
    onChange: () => () => {}
  } as unknown as AttentionService
}

export interface CodeHarness {
  readonly controller: SessionController
  readonly store: SessionStore
  readonly pty: ReturnType<typeof fakePty>
  readonly runtime: ReturnType<typeof createRuntimeRegistry>
}

export function codeHarness(initial: StoreData = emptyStore()): CodeHarness {
  let counter = 0
  const store = new SessionStore(initial, { schedule: () => {} }, {
    newId: () => `id-${++counter}`,
    now: () => 1_000 + counter
  })
  const pty = fakePty()
  const runtime = createRuntimeRegistry(() => 1)
  const controller = createSessionController({
    store,
    pty: pty as unknown as PtyManager,
    attention: fakeAttention(),
    runtime,
    sendPtyData: () => {},
    userDataDir: tmpdir()
  })
  return { controller, store, pty, runtime }
}

/** Adds a repo and a worktree whose folder really exists (session start checks it). */
export async function addWorktree(store: SessionStore, name: string): Promise<{ repoId: Id; worktreeId: Id; path: string }> {
  const repoPath = await codeTempDir()
  const repo = store.addRepo({ name: `repo-${name}`, path: repoPath })
  const path = await codeTempDir()
  const worktree = store.addWorktree({
    repoId: repo.id,
    branch: `sd/${name}`,
    name,
    path,
    baseBranch: 'main',
    baseCommit: SHA
  })
  return { repoId: repo.id, worktreeId: worktree.id, path: resolve(path) }
}