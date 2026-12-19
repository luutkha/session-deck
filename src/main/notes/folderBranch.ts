// D148: reads the checked-out branch of a session's folder for the Notes panel (Branch row).
// `git rev-parse --abbrev-ref HEAD` in the folder; any failure (no git, not a repo, timeout) is null, never an error.
import { execFile } from 'node:child_process'

const GIT_TIMEOUT_MS = 2000
const CACHE_MAX = 200

export interface FolderBranchDeps {
  /** Runs the lookup for one folder; resolves null when it has no branch. */
  readonly run: (cwd: string) => Promise<string | null>
  readonly now: () => number
  /** How long a folder's answer is reused (default 5 s). */
  readonly ttlMs?: number
}

export interface FolderBranchReader {
  read(cwd: string): Promise<string | null>
}

/** The real lookup: `git -C <cwd> rev-parse --abbrev-ref HEAD`; detached HEAD or errors yield null. */
export function runGitBranch(cwd: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-C', cwd, 'rev-parse', '--abbrev-ref', 'HEAD'],
      { timeout: GIT_TIMEOUT_MS, windowsHide: true },
      (error, stdout) => {
        if (error) {
          resolve(null)
          return
        }
        const value = String(stdout).trim()
        resolve(value.length === 0 || value === 'HEAD' ? null : value)
      }
    )
  })
}

/** Short-lived cache per folder so opening/re-rendering the Notes panel does not spawn git each time. */
export function createFolderBranchReader(deps: FolderBranchDeps): FolderBranchReader {
  const ttl = deps.ttlMs ?? 5000
  const cache = new Map<string, { readonly value: string | null; readonly at: number }>()
  return {
    async read(cwd: string): Promise<string | null> {
      const hit = cache.get(cwd)
      if (hit !== undefined && deps.now() - hit.at < ttl) return hit.value
      let value: string | null
      try {
        value = await deps.run(cwd)
      } catch {
        value = null
      }
      cache.set(cwd, { value, at: deps.now() })
      if (cache.size > CACHE_MAX) {
        const oldest = cache.keys().next().value
        if (oldest !== undefined) cache.delete(oldest)
      }
      return value
    }
  }
}
