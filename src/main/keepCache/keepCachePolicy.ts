// D137: when to send a no-op "keep cache" prompt so the agent's prompt cache does not expire.
import type { AgentKind, Id, RuntimeState } from '../../shared/types'
import { canKeepCache, keepCacheIdleMinutes } from '../../shared/keepCache'

export {
  KEEP_CACHE_PROMPT,
  KEEP_CACHE_IDLE_CLAUDE_MIN,
  KEEP_CACHE_IDLE_OPENCODE_MIN,
  KEEP_CACHE_IDLE_CURSOR_MIN,
  KEEP_CACHE_IDLE_CODEX_MIN,
  KEEP_CACHE_IDLE_CLI_MIN,
  canKeepCache,
  keepCacheIdleMinutes
} from '../../shared/keepCache'

export interface KeepCacheSession {
  readonly id: Id
  readonly closed: boolean
  readonly keepCache: boolean
  readonly agent?: AgentKind
  readonly cliAgent?: string
  readonly role?: string
}

export interface KeepCachePickInput {
  readonly nowMs: number
  readonly sessions: readonly KeepCacheSession[]
  readonly runtime: ReadonlyMap<Id, RuntimeState>
  /** Last user/pty activity (same clock the sleep scheduler uses). */
  readonly lastTouchAt: ReadonlyMap<Id, number>
  /** Last keep-cache ping send time; absent = never pinged this run. */
  readonly lastPingAt: ReadonlyMap<Id, number>
}

/**
 * Sessions that should get a keep-cache prompt now: flagged, running, awake, not working /
 * needs-input, idle long enough for their agent, and not mid-attention.
 */
export function pickSessionsToKeepCache(input: KeepCachePickInput): Id[] {
  const { nowMs, sessions, runtime, lastTouchAt, lastPingAt } = input
  const picked: Id[] = []

  for (const session of sessions) {
    if (!session.keepCache || session.closed) continue
    if (session.role === 'jarvis') continue
    if (!canKeepCache(session)) continue
    const idleMin = keepCacheIdleMinutes(session)
    if (idleMin === null) continue

    const state = runtime.get(session.id)
    if (!state || state.run !== 'running' || state.sleeping) continue
    if (state.attention !== null) continue
    const activity = state.activity ?? null
    if (activity === 'working' || activity === 'needs-input') continue

    const touched = lastTouchAt.get(session.id)
    if (touched === undefined) continue
    const lastActivityAt = state.activityAt ?? 0
    const lastPing = lastPingAt.get(session.id)
    // lastPing absent = never pinged this run; do not treat epoch 0 as activity.
    const idleSince =
      lastPing === undefined
        ? Math.max(touched, lastActivityAt)
        : Math.max(touched, lastActivityAt, lastPing)
    if (nowMs - idleSince >= idleMin * 60_000) {
      picked.push(session.id)
    }
  }

  return picked
}
