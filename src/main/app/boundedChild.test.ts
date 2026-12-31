import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  defaultKillTree,
  killAllBoundedChildren,
  liveBoundedChildCount,
  runBounded,
  runShellSyncBounded,
  SYNC_TREE_HELPER,
  type BoundedChildDeps,
  type BoundedSyncDeps
} from './boundedChild'

const spawnSync = vi.hoisted(() => vi.fn())
const spawn = vi.hoisted(() => vi.fn(() => ({ on: vi.fn() })))
vi.mock('node:child_process', () => ({ spawnSync, spawn }))

interface FakeChild extends EventEmitter {
  pid: number
  stdout: PassThrough
  stderr: PassThrough
  kill: ReturnType<typeof vi.fn>
}

function fakeChild(pid = 4242): FakeChild {
  const child = new EventEmitter() as FakeChild
  child.pid = pid
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.kill = vi.fn()
  return child
}

function deps(platform: NodeJS.Platform, child: FakeChild): BoundedChildDeps & {
  spawn: ReturnType<typeof vi.fn>
  killTree: ReturnType<typeof vi.fn>
} {
  return {
    platform,
    spawn: vi.fn(() => child as unknown as ChildProcess),
    killTree: vi.fn()
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  spawnSync.mockClear()
  spawn.mockClear()
})
afterEach(() => {
  killAllBoundedChildren()
  vi.useRealTimers()
})

describe('runBounded', () => {
  it('returns stdout on exit code 0 and forgets the child', async () => {
    const child = fakeChild()
    const d = deps('win32', child)
    const run = runBounded('opencode db "select 1" --format json', [], { shell: true, timeoutMs: 1000, maxBuffer: 1024 }, d)
    expect(liveBoundedChildCount()).toBe(1)
    child.stdout.emit('data', Buffer.from('[{"a":1}]'))
    child.emit('close', 0, null)
    const result = await run
    expect(result).toEqual({ stdout: '[{"a":1}]', stderr: '', error: null, timedOut: false })
    expect(liveBoundedChildCount()).toBe(0)
    expect(d.killTree).not.toHaveBeenCalled()
  })

  it('spawns hidden, without stdin, with the shell only on win32', () => {
    const child = fakeChild()
    const win = deps('win32', child)
    void runBounded('opencode --help', [], { shell: true, timeoutMs: 1000, maxBuffer: 1024 }, win)
    expect(win.spawn.mock.calls[0][2]).toMatchObject({ shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const mac = deps('darwin', fakeChild())
    void runBounded('opencode', ['--help'], { shell: true, timeoutMs: 1000, maxBuffer: 1024 }, mac)
    expect(mac.spawn.mock.calls[0]).toEqual(['opencode', ['--help'], expect.objectContaining({ shell: false })])
  })

  it('kills the whole tree on timeout and resolves without waiting for close', async () => {
    const child = fakeChild()
    const d = deps('win32', child)
    const run = runBounded('opencode db "x"', [], { shell: true, timeoutMs: 10_000, maxBuffer: 1024 }, d)
    vi.advanceTimersByTime(9_999)
    expect(d.killTree).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(d.killTree).toHaveBeenCalledWith(child, false)
    const result = await run
    expect(result.timedOut).toBe(true)
    expect(result.error?.message).toMatch(/timed out/)
    expect(liveBoundedChildCount()).toBe(0)
  })

  it('kills the tree when the output passes maxBuffer', async () => {
    const child = fakeChild()
    const d = deps('linux', child)
    const run = runBounded('opencode', ['db'], { timeoutMs: 1000, maxBuffer: 4 }, d)
    child.stdout.emit('data', Buffer.from('12345'))
    const result = await run
    expect(d.killTree).toHaveBeenCalledTimes(1)
    expect(result.error?.message).toMatch(/maxBuffer/)
    expect(result.timedOut).toBe(false)
  })

  it('reports a non-zero exit and a spawn error without throwing', async () => {
    const a = fakeChild()
    const runA = runBounded('x', [], { timeoutMs: 1000, maxBuffer: 1024 }, deps('win32', a))
    a.emit('close', 1, null)
    expect((await runA).error?.message).toMatch(/code 1/)
    const b = fakeChild()
    const runB = runBounded('x', [], { timeoutMs: 1000, maxBuffer: 1024 }, deps('win32', b))
    b.emit('error', new Error('ENOENT'))
    expect((await runB).error?.message).toBe('ENOENT')
    const throwing: BoundedChildDeps = {
      platform: 'win32',
      spawn: () => {
        throw new Error('EINVAL')
      },
      killTree: vi.fn()
    }
    expect((await runBounded('x', [], { timeoutMs: 1000, maxBuffer: 1024 }, throwing)).error?.message).toBe('EINVAL')
  })

  it('app quit kills every running call synchronously, and only those', async () => {
    const running = fakeChild(1)
    const done = fakeChild(2)
    const d1 = deps('win32', running)
    const d2 = deps('win32', done)
    void runBounded('opencode db "x"', [], { shell: true, timeoutMs: 10_000, maxBuffer: 1024 }, d1)
    const finished = runBounded('opencode --version', [], { shell: true, timeoutMs: 10_000, maxBuffer: 1024 }, d2)
    done.emit('close', 0, null)
    await finished
    killAllBoundedChildren()
    expect(d1.killTree).toHaveBeenCalledWith(running, true)
    expect(d2.killTree).not.toHaveBeenCalled()
    expect(liveBoundedChildCount()).toBe(0)
  })
})

describe('defaultKillTree', () => {
  it('runs taskkill /T /F on win32 (sync at quit, async on timeout)', () => {
    const child = fakeChild(777) as unknown as ChildProcess
    defaultKillTree('win32', child, true)
    expect(spawnSync).toHaveBeenCalledWith('taskkill', ['/T', '/F', '/PID', '777'], expect.objectContaining({ windowsHide: true }))
    defaultKillTree('win32', child, false)
    expect(spawn).toHaveBeenCalledWith('taskkill', ['/T', '/F', '/PID', '777'], expect.objectContaining({ windowsHide: true }))
    expect((child as unknown as FakeChild).kill).not.toHaveBeenCalled()
  })

  it('sends SIGTERM elsewhere, like execFile did', () => {
    const child = fakeChild(5)
    defaultKillTree('darwin', child as unknown as ChildProcess, false)
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
    expect(spawnSync).not.toHaveBeenCalled()
  })
})

describe('runShellSyncBounded', () => {
  const syncDeps = (result: object): BoundedSyncDeps & { spawnSync: ReturnType<typeof vi.fn> } => ({
    spawnSync: vi.fn(() => result) as unknown as BoundedSyncDeps['spawnSync'] & ReturnType<typeof vi.fn>,
    execPath: 'electron.exe'
  })

  it('runs the tree-kill helper as Node with the command, timeout and cap', () => {
    const d = syncDeps({ status: 0, stdout: 'help --standalone' })
    expect(runShellSyncBounded('opencode --help', 3000, 1024, d)).toEqual({ output: 'help --standalone', error: null })
    const [file, args, options] = d.spawnSync.mock.calls[0]
    expect(file).toBe('electron.exe')
    expect(args).toEqual(['-e', SYNC_TREE_HELPER, 'opencode --help', '3000', '1024'])
    expect(options).toMatchObject({ timeout: 5000, windowsHide: true, env: expect.objectContaining({ ELECTRON_RUN_AS_NODE: '1' }) })
    expect(SYNC_TREE_HELPER).toContain("'taskkill', ['/T', '/F', '/PID'")
  })

  it('a timeout (helper exit 2), a start failure (3) or a spawn error is an error, never output', () => {
    expect(runShellSyncBounded('x', 3000, 1024, syncDeps({ status: 2, stdout: 'partial' })).error?.message).toMatch(/timed out/)
    expect(runShellSyncBounded('x', 3000, 1024, syncDeps({ status: 3, stdout: '' })).error?.message).toMatch(/could not start/)
    const spawnError = syncDeps({ error: new Error('ETIMEDOUT'), status: null, stdout: '' })
    expect(runShellSyncBounded('x', 3000, 1024, spawnError)).toEqual({ output: '', error: spawnError.spawnSync.mock.results[0]?.value?.error ?? expect.any(Error) })
  })
})
