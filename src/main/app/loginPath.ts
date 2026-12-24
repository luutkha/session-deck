// D123: an app opened from the macOS Dock/Finder (or a Linux desktop launcher) does not inherit the terminal's PATH:
// it gets /usr/bin:/bin:/usr/sbin:/sbin, so `claude`, `opencode`, `gh`, nvm's node or Homebrew tools are "not found".
// At startup (macOS/Linux only) the login shell is asked for its PATH once, and that PATH is put in front of the
// current one. Windows apps inherit the user's PATH from the registry, so nothing is done there.
import { execFileSync } from 'node:child_process'

const MARK = '__SESSIONDECK_PATH__'
export const LOGIN_PATH_TIMEOUT_MS = 4000

export type RunShell = (file: string, args: readonly string[], timeoutMs: number) => string

const realRun: RunShell = (file, args, timeoutMs) =>
  execFileSync(file, [...args], {
    encoding: 'utf8',
    timeout: timeoutMs,
    stdio: ['ignore', 'pipe', 'ignore'],
    // A profile that checks for these must not start tmux/screen or a prompt theme's background job.
    env: { ...process.env, SESSIONDECK_LOGIN_PATH_PROBE: '1' }
  })

/** The PATH between the markers (a profile may print banners around it); null when it is missing or empty. */
export function parseLoginPath(stdout: string): string | null {
  const start = stdout.indexOf(MARK)
  if (start < 0) return null
  const end = stdout.indexOf(MARK, start + MARK.length)
  if (end < 0) return null
  const value = stdout.slice(start + MARK.length, end).trim()
  return value.length > 0 ? value : null
}

/** The login shell's entries first, then the current ones it lacks; empty and repeated entries are dropped. */
export function mergePath(loginPath: string, currentPath: string | undefined): string {
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of [...loginPath.split(':'), ...(currentPath ?? '').split(':')]) {
    if (entry.length === 0 || seen.has(entry)) continue
    seen.add(entry)
    out.push(entry)
  }
  return out.join(':')
}

/** Asks the login shell for its PATH (interactive + login, so .zshrc/.bashrc additions count). Null on any failure. */
export function readLoginPath(shell: string, run: RunShell = realRun): string | null {
  try {
    const script = `printf '%s%s%s' '${MARK}' "$PATH" '${MARK}'`
    return parseLoginPath(run(shell, ['-ilc', script], LOGIN_PATH_TIMEOUT_MS))
  } catch {
    return null
  }
}

export interface LoginPathResult {
  readonly changed: boolean
  readonly path: string | undefined
}

/**
 * Puts the login shell's PATH in front of `env.PATH` (macOS/Linux). Skipped on Windows, when
 * SESSIONDECK_SKIP_LOGIN_PATH is set, or when the shell gives nothing; then PATH is left as it was.
 */
export function applyLoginPath(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  run: RunShell = realRun
): LoginPathResult {
  if (platform === 'win32' || env.SESSIONDECK_SKIP_LOGIN_PATH !== undefined) return { changed: false, path: env.PATH }
  const shell = env.SHELL !== undefined && env.SHELL.startsWith('/') ? env.SHELL : platform === 'darwin' ? '/bin/zsh' : '/bin/bash'
  const login = readLoginPath(shell, run)
  if (login === null) return { changed: false, path: env.PATH }
  const merged = mergePath(login, env.PATH)
  const changed = merged !== env.PATH
  env.PATH = merged
  return { changed, path: merged }
}
