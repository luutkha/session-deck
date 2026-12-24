import { execFile, execFileSync } from 'node:child_process'

/**
 * Stops a process AND everything it started. node-pty's `kill()` only ends the top process: on Windows the
 * children (for example the shell command Claude is running: powershell.exe -> PING.EXE, a dev server, a test
 * run) are orphaned and keep running after a session is closed.
 */
export interface TreeKiller {
  /** Kills the processes and all their descendants, then calls `done` (also when they were already gone). */
  killAsync(pids: readonly number[], done: () => void): void
  /** Same, blocking. Used while the app is quitting, when an async kill might not finish before exit. */
  killSync(pids: readonly number[]): void
}

/** For unit tests that inject fake PTYs: never touches real processes. */
export const NOOP_TREE_KILLER: TreeKiller = {
  killAsync: (_pids, done): void => done(),
  killSync: (): void => undefined
}

export interface TreeKillerDeps {
  readonly execFile?: typeof execFile
  readonly execFileSync?: typeof execFileSync
  /** POSIX: signal a pid (0 = only check it exists). */
  readonly kill?: (pid: number, signal: NodeJS.Signals | 0) => void
  /** POSIX: [pid, parent pid] of every running process. */
  readonly listProcesses?: () => ReadonlyArray<readonly [number, number]>
  readonly setTimeout?: (fn: () => void, ms: number) => void
  readonly graceMs?: number
}

const TASKKILL = 'taskkill'
const SYNC_TIMEOUT_MS = 5000

/** `taskkill /PID a /PID b /T /F`: /T = the whole tree, /F = force. Must run while the parents are still alive. */
export function taskkillArgs(pids: readonly number[]): readonly string[] {
  return [...pids.flatMap((pid) => ['/PID', String(pid)]), '/T', '/F']
}

export function createTreeKiller(platform: NodeJS.Platform, deps: TreeKillerDeps = {}): TreeKiller {
  if (platform === 'win32') {
    const run = deps.execFile ?? execFile
    const runSync = deps.execFileSync ?? execFileSync
    return {
      killAsync(pids, done): void {
        if (pids.length === 0) {
          done()
          return
        }
        // taskkill exits non-zero when a process is already gone; that is the goal, so the result is not an error.
        run(TASKKILL, [...taskkillArgs(pids)], { windowsHide: true }, () => done())
      },
      killSync(pids): void {
        if (pids.length === 0) return
        try {
          runSync(TASKKILL, [...taskkillArgs(pids)], { windowsHide: true, stdio: 'ignore', timeout: SYNC_TIMEOUT_MS })
        } catch {
          // Non-zero exit = some processes were already gone. Nothing left to do either way.
        }
      }
    }
  }

  // POSIX (D123). node-pty starts every pty as its own session, so the negative pid reaches the shell's group; but an
  // interactive shell puts each job in its OWN group (`npm run dev &`, a `setsid` child), and those survived a close.
  // So the whole tree is found first through the parent links (`ps`), while the parents are still alive. Async: the
  // tree and the groups get SIGTERM (a dev server may clean up), then whatever is left SIGKILL after a short grace.
  // Sync (app quit): SIGKILL at once.
  const kill = deps.kill ?? ((pid: number, signal: NodeJS.Signals | 0): void => { process.kill(pid, signal) })
  const listProcesses = deps.listProcesses ?? defaultListProcesses(deps.execFileSync ?? execFileSync)
  const setTimer = deps.setTimeout ?? ((fn: () => void, ms: number): void => { setTimeout(fn, ms).unref?.() })
  const graceMs = deps.graceMs ?? POSIX_GRACE_MS
  const signal = (targets: readonly number[], sig: NodeJS.Signals): void => {
    for (const target of targets) {
      try {
        kill(target, sig)
      } catch {
        // ESRCH: already gone.
      }
    }
  }
  const alive = (pid: number): boolean => {
    try {
      kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  /** The roots' groups first (they reach group members whose parent already died), then every process of the tree. */
  const targetsOf = (pids: readonly number[]): { readonly groups: number[]; readonly tree: number[] } => ({
    groups: pids.map((pid) => -pid),
    tree: descendantsOf(pids, listProcesses())
  })
  return {
    killAsync(pids, done): void {
      if (pids.length === 0) {
        done()
        return
      }
      const { groups, tree } = targetsOf(pids)
      signal([...groups, ...tree], 'SIGTERM')
      let waited = 0
      const step = Math.max(1, Math.min(POSIX_POLL_MS, graceMs))
      const check = (): void => {
        const left = tree.filter(alive)
        if (left.length === 0 || waited >= graceMs) {
          signal([...groups, ...left], 'SIGKILL')
          done()
          return
        }
        waited += step
        setTimer(check, step)
      }
      setTimer(check, step)
    },
    killSync(pids): void {
      if (pids.length === 0) return
      const { groups, tree } = targetsOf(pids)
      signal([...groups, ...tree], 'SIGKILL')
    }
  }
}

/** How long a POSIX tree gets after SIGTERM before SIGKILL, and how often it is checked meanwhile. */
export const POSIX_GRACE_MS = 1500
const POSIX_POLL_MS = 100

/** [pid, parent pid] of every process, from `ps -A -o pid=,ppid=`. Empty when ps fails (then only the groups are signalled). */
function defaultListProcesses(runSync: typeof execFileSync): () => ReadonlyArray<readonly [number, number]> {
  return () => {
    try {
      return parsePsTable(String(runSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: SYNC_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'] })))
    } catch {
      return []
    }
  }
}

/** Parses `ps -o pid=,ppid=` lines ("  123   1"). Lines that are not two numbers are skipped. */
export function parsePsTable(text: string): Array<readonly [number, number]> {
  const rows: Array<readonly [number, number]> = []
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line)
    if (match) rows.push([Number(match[1]), Number(match[2])])
  }
  return rows
}

/** The roots and every process below them, children after their parents. */
export function descendantsOf(roots: readonly number[], table: ReadonlyArray<readonly [number, number]>): number[] {
  const children = new Map<number, number[]>()
  for (const [pid, ppid] of table) {
    if (pid === ppid) continue
    const list = children.get(ppid) ?? []
    list.push(pid)
    children.set(ppid, list)
  }
  const out: number[] = []
  const seen = new Set<number>()
  const queue = [...roots]
  while (queue.length > 0) {
    const pid = queue.shift()!
    if (seen.has(pid)) continue
    seen.add(pid)
    out.push(pid)
    queue.push(...(children.get(pid) ?? []))
  }
  return out
}
