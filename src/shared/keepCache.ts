// D137: which sessions can use Keep cache, and the idle minutes before a warm-up ping.
import type { AgentKind } from './types'

/** Exact prompt typed into the session. */
export const KEEP_CACHE_PROMPT = 'keep cache prompt only, please do nothing'

export const KEEP_CACHE_IDLE_CLAUDE_MIN = 55
export const KEEP_CACHE_IDLE_OPENCODE_MIN = 4
export const KEEP_CACHE_IDLE_CURSOR_MIN = 55
export const KEEP_CACHE_IDLE_CODEX_MIN = 25
export const KEEP_CACHE_IDLE_CLI_MIN = 25

/**
 * Idle minutes before a keep-cache ping, or null when this session kind has no prompt cache
 * (plain shell without a CLI agent).
 */
export function keepCacheIdleMinutes(session: {
  readonly agent?: AgentKind
  readonly cliAgent?: string
}): number | null {
  const agent = session.agent ?? 'claude'
  if (agent === 'claude') return KEEP_CACHE_IDLE_CLAUDE_MIN
  if (agent === 'opencode') return KEEP_CACHE_IDLE_OPENCODE_MIN
  if (agent === 'cursor') return KEEP_CACHE_IDLE_CURSOR_MIN
  if (agent === 'shell') {
    const cli = session.cliAgent?.trim()
    if (cli === undefined || cli.length === 0) return null
    if (cli === 'codex') return KEEP_CACHE_IDLE_CODEX_MIN
    return KEEP_CACHE_IDLE_CLI_MIN
  }
  return null
}

/** True when Keep cache is meaningful for this session kind. */
export function canKeepCache(session: {
  readonly agent?: AgentKind
  readonly cliAgent?: string
}): boolean {
  return keepCacheIdleMinutes(session) !== null
}
