import { describe, expect, it, vi } from 'vitest'
import { createTreeKiller, descendantsOf, parsePsTable, NOOP_TREE_KILLER, taskkillArgs } from './treeKiller'

describe('taskkillArgs', () => {
  it('kills the whole tree and forces it, for one or many pids', () => {
    expect(taskkillArgs([123])).toEqual(['/PID', '123', '/T', '/F'])
    expect(taskkillArgs([1, 2, 3])).toEqual(['/PID', '1', '/PID', '2', '/PID', '3', '/T', '/F'])
  })
})

describe('createTreeKiller (win32)', () => {
  it('runs taskkill /T /F and reports completion even when taskkill fails (process already gone)', () => {
    const execFileFake = vi.fn((_file: string, _args: string[], _opts: unknown, cb: (e: Error | null) => void) => cb(new Error('not found')))
    const killer = createTreeKiller('win32', { execFile: execFileFake as never })
    const done = vi.fn()
    killer.killAsync([4242], done)
    expect(execFileFake).toHaveBeenCalledWith('taskkill', ['/PID', '4242', '/T', '/F'], { windowsHide: true }, expect.any(Function))
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('does not spawn anything for an empty pid list but still completes', () => {
    const execFileFake = vi.fn()
    const done = vi.fn()
    createTreeKiller('win32', { execFile: execFileFake as never }).killAsync([], done)
    expect(execFileFake).not.toHaveBeenCalled()
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('kills many sessions with ONE blocking taskkill call and tolerates a non-zero exit', () => {
    const execFileSyncFake = vi.fn(() => { throw new Error('exit 128') })
    const killer = createTreeKiller('win32', { execFileSync: execFileSyncFake as never })
    expect(() => killer.killSync([10, 20])).not.toThrow()
    expect(execFileSyncFake).toHaveBeenCalledTimes(1)
    expect(execFileSyncFake).toHaveBeenCalledWith('taskkill', ['/PID', '10', '/PID', '20', '/T', '/F'], expect.objectContaining({ windowsHide: true }))
  })
})

describe('createTreeKiller (posix, D123)', () => {
  // 77 = the pty shell; 78 its foreground job (same group); 90 a background job in its OWN group with a child 91;
  // 5 is unrelated.
  const table = [[77, 1], [78, 77], [90, 77], [91, 90], [5, 1]] as const

  function harness(opts: { readonly dies?: 'term' | 'never' } = {}) {
    const alive = new Set([77, 78, 90, 91, 5])
    const calls: Array<[number, NodeJS.Signals | 0]> = []
    const kill = vi.fn((pid: number, sig: NodeJS.Signals | 0) => {
      calls.push([pid, sig])
      if (sig === 0) {
        if (!alive.has(pid)) throw new Error('ESRCH')
        return
      }
      if (pid < 0) return
      if (!alive.has(pid)) throw new Error('ESRCH')
      if (sig === 'SIGKILL' || (sig === 'SIGTERM' && opts.dies !== 'never')) alive.delete(pid)
    })
    const timers: Array<() => void> = []
    const killer = createTreeKiller('linux', {
      kill,
      listProcesses: () => table,
      setTimeout: (fn) => { timers.push(fn) },
      graceMs: 300
    })
    const runTimers = (): void => { while (timers.length > 0) timers.shift()!() }
    return { killer, calls, alive, runTimers }
  }

  it('SIGTERMs the group and every process of the tree, including a job in its own group, never others', () => {
    const h = harness()
    const done = vi.fn()
    h.killer.killAsync([77], done)
    expect(h.calls.filter(([, s]) => s === 'SIGTERM').map(([p]) => p)).toEqual([-77, 77, 78, 90, 91])
    h.runTimers()
    expect(done).toHaveBeenCalledTimes(1)
    expect([...h.alive]).toEqual([5])
  })

  it('SIGKILLs what is still alive after the grace time, then completes', () => {
    const h = harness({ dies: 'never' })
    const done = vi.fn()
    h.killer.killAsync([77], done)
    expect(done).not.toHaveBeenCalled()
    h.runTimers()
    expect(h.calls.filter(([, s]) => s === 'SIGKILL').map(([p]) => p)).toEqual([-77, 77, 78, 90, 91])
    expect(done).toHaveBeenCalledTimes(1)
    expect([...h.alive]).toEqual([5])
  })

  it('killSync SIGKILLs the whole tree at once', () => {
    const h = harness()
    h.killer.killSync([77])
    expect(h.calls.map(([p, s]) => `${p}:${s}`)).toEqual(['-77:SIGKILL', '77:SIGKILL', '78:SIGKILL', '90:SIGKILL', '91:SIGKILL'])
  })

  it('still signals the group when ps fails, and completes at once for no pids', () => {
    const kill = vi.fn()
    const killer = createTreeKiller('darwin', { kill, listProcesses: () => [], setTimeout: (fn) => fn(), graceMs: 0 })
    killer.killSync([42])
    expect(kill).toHaveBeenCalledWith(-42, 'SIGKILL')
    const done = vi.fn()
    killer.killAsync([], done)
    expect(done).toHaveBeenCalledTimes(1)
  })
})

describe('parsePsTable / descendantsOf', () => {
  it('parses ps lines and skips junk', () => {
    expect(parsePsTable('  1     0\n 77   1\nPID PPID\n\n')).toEqual([[1, 0], [77, 1]])
  })

  it('walks parent links breadth first and survives a cycle', () => {
    expect(descendantsOf([1], [[2, 1], [3, 2], [4, 1], [1, 3], [9, 9]])).toEqual([1, 2, 4, 3])
  })
})

describe('NOOP_TREE_KILLER', () => {
  it('only completes; it never touches processes (used with fake PTYs in tests)', () => {
    const done = vi.fn()
    NOOP_TREE_KILLER.killAsync([1], done)
    NOOP_TREE_KILLER.killSync([1])
    expect(done).toHaveBeenCalledTimes(1)
  })
})
