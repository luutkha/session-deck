import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createWorktreeWatcher, isRelevantChange, recursiveWatch } from './worktreeWatcher'

const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

describe('worktree watcher (D151 Wave 5 #28)', () => {
  it('ignores git objects, logs, dependency folders and locks', () => {
    expect(isRelevantChange('src/app.ts')).toBe(true)
    expect(isRelevantChange('index')).toBe(true)
    expect(isRelevantChange('HEAD')).toBe(true)
    expect(isRelevantChange(null)).toBe(true)
    for (const p of ['node_modules/x/index.js', '.git/objects/ab/cd', 'objects/ab/cdef', '.git/logs/HEAD', 'index.lock', 'sub/.DS_Store', 'dist/a.js']) expect(isRelevantChange(p)).toBe(false)
  })

  it('debounces a burst into one change, shares a watch by reference count and stops at zero', () => {
    const watches: { path: string; emit: (f: string | null) => void; closed: boolean }[] = []
    const timers: { cb: () => void; at: number }[] = []
    const changes: string[] = []
    const w = createWorktreeWatcher({
      watch: (p, onEvent) => { const entry = { path: p, emit: onEvent, closed: false }; watches.push(entry); return () => { entry.closed = true } },
      onChange: (id) => changes.push(id),
      setTimer: (cb) => { const t = { cb, at: 0 }; timers.push(t); return t },
      clearTimer: (h) => { const i = timers.indexOf(h as never); if (i >= 0) timers.splice(i, 1) }
    })
    expect(w.acquire('w1', ['/wt', '/gitdir'])).toBe(true)
    expect(w.acquire('w1', ['/wt', '/gitdir'])).toBe(true)
    expect(watches.map((x) => x.path)).toEqual(['/wt', '/gitdir'])
    watches[0]?.emit('a.ts')
    watches[0]?.emit('b.ts')
    watches[1]?.emit('.git/objects/aa/bb')
    expect(timers).toHaveLength(1)
    timers[0]?.cb()
    expect(changes).toEqual(['w1'])
    w.release('w1')
    expect(watches.every((x) => !x.closed)).toBe(true)
    w.release('w1')
    expect(watches.every((x) => x.closed)).toBe(true)
    expect(w.size()).toBe(0)
  })

  it('a watch that cannot start reports false and leaves nothing open', () => {
    let opened = 0
    const w = createWorktreeWatcher({
      watch: (p) => { if (p === '/bad') throw new Error('ENOSPC'); opened += 1; return () => { opened -= 1 } },
      onChange: () => undefined
    })
    expect(w.acquire('w1', ['/ok', '/bad'])).toBe(false)
    expect(opened).toBe(0)
    expect(w.size()).toBe(0)
  })

  it('the real recursive watch sees a file written in a subfolder', async () => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sd-watch-')))
    dirs.push(dir)
    const seen: (string | null)[] = []
    const stop = recursiveWatch(dir, (f) => seen.push(f))
    await new Promise((r) => setTimeout(r, 150))
    writeFileSync(path.join(dir, 'x.txt'), 'hi')
    await new Promise((r) => setTimeout(r, 600))
    stop()
    expect(seen.some((f) => f === null || f.endsWith('x.txt'))).toBe(true)
  })
})
