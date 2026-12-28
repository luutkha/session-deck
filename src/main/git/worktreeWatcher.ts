// D123 Wave 5 (#28): watch a worktree's files (and its own git dir: commits, staging, merges) while a Changes view of
// it is open, instead of re-running git every 10 seconds. A burst of file events becomes one refresh after a short
// quiet time. Reference counted per worktree; a watch that cannot start (no recursive watching on this system, too
// many folders) reports false and the view keeps polling.
import { watch as fsWatch, type FSWatcher } from 'node:fs'
import type { Id } from '../../shared/types'

export const WATCH_DEBOUNCE_MS = 700

/** Paths whose churn says nothing about the Changes list (git's object store and logs, dependency folders, locks). */
const IGNORED = /(^|[\\/])(node_modules|\.next|dist|out|build)([\\/]|$)|(^|[\\/])\.git[\\/](objects|logs|lfs)([\\/]|$)|(^|[\\/])objects[\\/][0-9a-f]{2}([\\/]|$)|\.lock$|(^|[\\/])\.DS_Store$/

export function isRelevantChange(filename: string | null): boolean {
  if (filename === null || filename.length === 0) return true
  return !IGNORED.test(filename)
}

export type WatchFn = (path: string, onEvent: (filename: string | null) => void) => (() => void)

/** fs.watch, recursive (macOS, Windows, and Linux on Node 20+); throws when the system cannot watch the folder. */
export const recursiveWatch: WatchFn = (path, onEvent) => {
  const watcher: FSWatcher = fsWatch(path, { recursive: true, persistent: false }, (_event, filename) => onEvent(typeof filename === 'string' ? filename : null))
  watcher.on('error', () => undefined)
  return () => watcher.close()
}

export interface WorktreeWatcherDeps {
  readonly watch?: WatchFn
  /** A file of the worktree changed (debounced): recompute its changes. */
  readonly onChange: (worktreeId: Id) => void
  readonly setTimer?: (callback: () => void, ms: number) => unknown
  readonly clearTimer?: (handle: unknown) => void
  readonly debounceMs?: number
}

export interface WorktreeWatcher {
  /** Starts (or shares) the watch of these folders; false when it could not start. */
  acquire(worktreeId: Id, paths: readonly string[]): boolean
  release(worktreeId: Id): void
  /** Number of worktrees watched now (tests, diagnostics). */
  size(): number
  closeAll(): void
}

export function createWorktreeWatcher(deps: WorktreeWatcherDeps): WorktreeWatcher {
  const watch = deps.watch ?? recursiveWatch
  const setTimer = deps.setTimer ?? ((cb: () => void, ms: number): unknown => setTimeout(cb, ms))
  const clearTimer = deps.clearTimer ?? ((h: unknown): void => clearTimeout(h as ReturnType<typeof setTimeout>))
  const debounceMs = deps.debounceMs ?? WATCH_DEBOUNCE_MS
  const entries = new Map<Id, { refs: number; stops: (() => void)[]; timer: unknown }>()

  function stop(id: Id): void {
    const entry = entries.get(id)
    if (entry === undefined) return
    for (const s of entry.stops) {
      try { s() } catch { /* already closed */ }
    }
    if (entry.timer !== null) clearTimer(entry.timer)
    entries.delete(id)
  }

  return {
    acquire(worktreeId, paths) {
      const existing = entries.get(worktreeId)
      if (existing !== undefined) {
        existing.refs += 1
        return true
      }
      const entry = { refs: 1, stops: [] as (() => void)[], timer: null as unknown }
      const onEvent = (filename: string | null): void => {
        if (!isRelevantChange(filename)) return
        if (entry.timer !== null) clearTimer(entry.timer)
        entry.timer = setTimer(() => {
          entry.timer = null
          deps.onChange(worktreeId)
        }, debounceMs)
      }
      try {
        for (const path of paths) entry.stops.push(watch(path, onEvent))
      } catch {
        for (const s of entry.stops) {
          try { s() } catch { /* ignore */ }
        }
        return false
      }
      entries.set(worktreeId, entry)
      return true
    },
    release(worktreeId) {
      const entry = entries.get(worktreeId)
      if (entry === undefined) return
      entry.refs -= 1
      if (entry.refs <= 0) stop(worktreeId)
    },
    size: () => entries.size,
    closeAll() {
      for (const id of [...entries.keys()]) stop(id)
    }
  }
}
