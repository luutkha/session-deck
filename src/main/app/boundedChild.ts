// A short-lived CLI call that can never outlive its timeout or the app. On Windows `opencode` is a `.cmd`
// shim, so it runs through cmd.exe; execFile's timeout kills only cmd.exe and the real child lives on, keeping the
// app's inherited handles (its CDP listen socket among them). Here a timeout, an oversized output and app quit all
// kill the whole process tree (`taskkill /T /F`); elsewhere the child gets SIGTERM, as execFile did.
import { spawn as nodeSpawn, spawnSync, type ChildProcess, type SpawnOptions } from 'node:child_process'

export interface BoundedRunOptions {
  readonly cwd?: string
  readonly env?: NodeJS.ProcessEnv
  /** On win32 the file is a whole command line run by cmd.exe (for `.cmd` shims); never pass user text. */
  readonly shell?: boolean
  readonly timeoutMs: number
  readonly maxBuffer: number
}

export interface BoundedRunResult {
  readonly stdout: string
  readonly stderr: string
  /** null when the process exited with code 0. */
  readonly error: Error | null
  readonly timedOut: boolean
}

export interface BoundedChildDeps {
  readonly platform: NodeJS.Platform
  readonly spawn: (file: string, args: readonly string[], options: SpawnOptions) => ChildProcess
  /** Kills the process and everything it started. `sync` is used at app quit, so the kill lands before exit. */
  readonly killTree: (child: ChildProcess, sync: boolean) => void
}

/** `taskkill /T /F` on Windows (the tree), the signal execFile used elsewhere. Never throws. */
export function defaultKillTree(platform: NodeJS.Platform, child: ChildProcess, sync: boolean): void {
  try {
    if (platform === 'win32' && child.pid !== undefined) {
      const args = ['/T', '/F', '/PID', String(child.pid)]
      if (sync) spawnSync('taskkill', args, { windowsHide: true, stdio: 'ignore', timeout: 5000 })
      else nodeSpawn('taskkill', args, { windowsHide: true, stdio: 'ignore' }).on('error', () => undefined)
      return
    }
    child.kill('SIGTERM')
  } catch {
    // already gone
  }
}

const defaultDeps: BoundedChildDeps = {
  platform: process.platform,
  spawn: (file, args, options) => nodeSpawn(file, [...args], options),
  killTree: (child, sync) => defaultKillTree(process.platform, child, sync)
}

/** Children still running, killed by `killAllBoundedChildren` at app quit. */
const live = new Map<ChildProcess, BoundedChildDeps>()

/** Runs one CLI call to completion. Never rejects: a failure, a timeout or a spawn error comes back in `error`. */
export function runBounded(
  file: string,
  args: readonly string[],
  options: BoundedRunOptions,
  deps: BoundedChildDeps = defaultDeps
): Promise<BoundedRunResult> {
  return new Promise((resolve) => {
    let child: ChildProcess
    try {
      child = deps.spawn(file, args, {
        ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
        ...(options.env !== undefined ? { env: options.env } : {}),
        shell: options.shell === true && deps.platform === 'win32',
        windowsHide: true,
        // No stdin: an interactive CLI gets EOF instead of waiting on a pipe that nobody writes.
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (error) {
      resolve({ stdout: '', stderr: '', error: error instanceof Error ? error : new Error(String(error)), timedOut: false })
      return
    }
    live.set(child, deps)
    const out: Buffer[] = []
    const err: Buffer[] = []
    let size = 0
    let settled = false
    let timedOut = false
    let failure: Error | null = null

    const finish = (error: Error | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      live.delete(child)
      resolve({
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
        error,
        timedOut
      })
    }
    const kill = (reason: Error): void => {
      if (failure !== null) return
      failure = reason
      deps.killTree(child, false)
      // The tree kill is the whole job; do not wait for a close event a stuck grandchild might hold back.
      finish(reason)
    }
    const timer = setTimeout(() => {
      timedOut = true
      kill(new Error(`timed out after ${String(options.timeoutMs)} ms`))
    }, options.timeoutMs)

    const collect = (into: Buffer[]) => (chunk: Buffer | string): void => {
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      size += bytes.length
      if (size > options.maxBuffer) {
        kill(new Error('output exceeded maxBuffer'))
        return
      }
      into.push(bytes)
    }
    child.stdout?.on('data', collect(out))
    child.stderr?.on('data', collect(err))
    child.on('error', (error) => finish(error))
    child.on('close', (code, signal) => {
      finish(code === 0 ? null : new Error(`exited with ${code !== null ? `code ${String(code)}` : String(signal)}`))
    })
  })
}

/** App quit: kills every bounded call still running (synchronously, so nothing is left once the app exits). */
export function killAllBoundedChildren(): void {
  for (const [child, deps] of [...live]) {
    live.delete(child)
    deps.killTree(child, true)
  }
}

/** Test seam: how many bounded calls are running. */
export function liveBoundedChildCount(): number {
  return live.size
}

export interface BoundedSyncResult {
  /** stdout + stderr of the command. */
  readonly output: string
  /** null when the command ran to its end (any exit code, like spawnSync); set on a timeout or a spawn failure. */
  readonly error: Error | null
}

export interface BoundedSyncDeps {
  readonly spawnSync: typeof spawnSync
  /** The binary that runs the helper script: Electron's own (as Node, ELECTRON_RUN_AS_NODE) or node in tests. */
  readonly execPath: string
}

/**
 * The helper `runShellSyncBounded` runs. It starts the command through cmd.exe and, on timeout, kills the whole tree
 * with `taskkill /T /F` while cmd.exe is still alive (spawnSync's own timeout kills only cmd.exe, and once it is gone
 * its children can no longer be found from its PID). Exit 0 = finished, 2 = timed out, 3 = could not start.
 */
export const SYNC_TREE_HELPER = [
  "const { spawn, spawnSync } = require('child_process')",
  'const [cmd, ms, max] = [process.argv[1], Number(process.argv[2]), Number(process.argv[3])]',
  "const c = spawn(cmd, { shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })",
  'const out = []; let size = 0',
  'const add = (d) => { size += d.length; if (size <= max) out.push(d) }',
  "c.stdout.on('data', add); c.stderr.on('data', add)",
  "const t = setTimeout(() => { spawnSync('taskkill', ['/T', '/F', '/PID', String(c.pid)], { windowsHide: true, stdio: 'ignore' }); process.exit(2) }, ms)",
  "c.on('error', () => { clearTimeout(t); process.exit(3) })",
  "c.on('close', () => { clearTimeout(t); process.stdout.write(Buffer.concat(out), () => process.exit(0)) })"
].join('\n')

/**
 * Windows only: runs a cmd.exe command line synchronously, and a timeout kills its whole process tree, not only
 * cmd.exe (for the start-up `opencode --help` fallback, which must answer synchronously). Blocks for at most
 * `timeoutMs` plus the helper's start (~0.1 s) and a 2 s safety margin. Never throws; never pass user text.
 */
export function runShellSyncBounded(
  commandLine: string,
  timeoutMs: number,
  maxBuffer: number,
  deps: BoundedSyncDeps = { spawnSync, execPath: process.execPath }
): BoundedSyncResult {
  try {
    const result = deps.spawnSync(
      deps.execPath,
      ['-e', SYNC_TREE_HELPER, commandLine, String(timeoutMs), String(maxBuffer)],
      {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        timeout: timeoutMs + 2000,
        windowsHide: true,
        encoding: 'utf8',
        maxBuffer: maxBuffer + 1024,
        stdio: ['ignore', 'pipe', 'pipe']
      }
    )
    if (result.error !== undefined) return { output: '', error: result.error }
    if (typeof result.status === 'number' && result.status !== 0) {
      return { output: '', error: new Error(result.status === 2 ? `timed out after ${String(timeoutMs)} ms` : 'could not start') }
    }
    return { output: typeof result.stdout === 'string' ? result.stdout : '', error: null }
  } catch (error) {
    return { output: '', error: error instanceof Error ? error : new Error(String(error)) }
  }
}
