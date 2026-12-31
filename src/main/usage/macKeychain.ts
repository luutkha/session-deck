// macOS Keychain reads for agent logins (D136). Claude Code and cursor-agent store tokens here on
// darwin instead of (or in addition to) plain JSON under ~/.claude / ~/.cursor. Read-only: never
// writes, never logs the secret. Injected through deps so unit tests never call `security`.
import { execFile } from 'node:child_process'
import { userInfo } from 'node:os'

/** Claude Code's Keychain item (service). Account is the macOS username. */
export const CLAUDE_KEYCHAIN_SERVICE = 'Claude Code-credentials'
/** cursor-agent's Keychain item (service / account). */
export const CURSOR_KEYCHAIN_SERVICE = 'cursor-access-token'
export const CURSOR_KEYCHAIN_ACCOUNT = 'cursor-user'

const KEYCHAIN_TIMEOUT_MS = 3_000
const SAFE_ACCOUNT = /^[a-zA-Z0-9._-]+$/
const FALLBACK_CLAUDE_ACCOUNT = 'claude-code-user'

export interface MacKeychainDeps {
  readonly platform: NodeJS.Platform
  /** Runs `security` with the given argv; resolves stdout or rejects. */
  readonly execSecurity: (args: readonly string[]) => Promise<string>
  readonly env: Readonly<Record<string, string | undefined>>
  readonly username: () => string
}

function isNotFound(error: unknown): boolean {
  const code =
    error !== null && typeof error === 'object' && 'code' in error ? (error as { code?: unknown }).code : undefined
  const text =
    error !== null && typeof error === 'object'
      ? `${String((error as { stderr?: unknown }).stderr ?? '')} ${String((error as { message?: unknown }).message ?? '')}`.toLowerCase()
      : String(error).toLowerCase()
  return code === 44 || text.includes('could not be found') || text.includes('not be found')
}

/** Account Claude Code uses for the Keychain item (the login username, or a safe fallback). */
export function claudeKeychainAccount(
  env: Readonly<Record<string, string | undefined>>,
  username: () => string
): string {
  const fromEnv = env.USER?.trim() || env.USERNAME?.trim()
  if (fromEnv !== undefined && fromEnv.length > 0 && SAFE_ACCOUNT.test(fromEnv)) return fromEnv
  try {
    const name = username().trim()
    return name.length > 0 && SAFE_ACCOUNT.test(name) ? name : FALLBACK_CLAUDE_ACCOUNT
  } catch {
    return FALLBACK_CLAUDE_ACCOUNT
  }
}

/**
 * Password field of a generic Keychain item, or null when missing / not darwin / any failure.
 * Never throws. The secret itself is only returned to the caller (never logged here).
 */
export async function readMacKeychainPassword(
  service: string,
  account: string,
  deps: MacKeychainDeps
): Promise<string | null> {
  if (deps.platform !== 'darwin') return null
  if (service.trim().length === 0 || account.trim().length === 0) return null
  try {
    const stdout = await deps.execSecurity(['find-generic-password', '-s', service, '-a', account, '-w'])
    const text = stdout.trim()
    return text.length > 0 ? text : null
  } catch (error) {
    if (isNotFound(error)) return null
    return null
  }
}

/** Production `security` runner (darwin only). */
export function createMacKeychainExec(): MacKeychainDeps['execSecurity'] {
  return (args) =>
    new Promise((resolve, reject) => {
      execFile(
        'security',
        [...args],
        { timeout: KEYCHAIN_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
        (error, stdout, stderr) => {
          if (error) {
            reject(Object.assign(error, { stdout: String(stdout), stderr: String(stderr) }))
            return
          }
          resolve(String(stdout))
        }
      )
    })
}

/** Production Keychain deps for the current process. */
export function createMacKeychainDeps(): MacKeychainDeps {
  return {
    platform: process.platform,
    execSecurity: createMacKeychainExec(),
    env: process.env,
    username: (): string => {
      try {
        return userInfo().username
      } catch {
        return ''
      }
    }
  }
}
