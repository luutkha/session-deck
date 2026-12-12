import type { AgentKind, Id, RuntimeState } from '../../shared/types'
import { QUEUE_ENTER_DELAY_MS, queuedText } from '../queue/promptQueue'
import {
  KEEP_CACHE_PROMPT,
  pickSessionsToKeepCache,
  type KeepCacheSession
} from './keepCachePolicy'

export type KeepCacheTimer = ReturnType<typeof setInterval>
export type KeepCacheTimeout = ReturnType<typeof setTimeout>

export interface KeepCacheSchedulerSession {
  readonly id: Id
  readonly closedAt?: number
  readonly keepCache?: boolean
  readonly agent?: AgentKind
  readonly cliAgent?: string
  readonly role?: string
}

export interface KeepCacheSchedulerDeps {
  readonly getSessions: () => readonly KeepCacheSchedulerSession[]
  readonly getRuntime: () => ReadonlyMap<Id, RuntimeState>
  /** Shared with the sleep scheduler: last pty/activity touch. */
  readonly getLastTouchAt: () => ReadonlyMap<Id, number>
  readonly writeToPty: (id: Id, data: string) => void
  readonly now: () => number
  readonly onError: (where: string, error: unknown) => void
  readonly checkEveryMs?: number
  readonly setInterval?: (callback: () => void, ms: number) => KeepCacheTimer
  readonly clearInterval?: (handle: KeepCacheTimer) => void
  readonly setTimeout?: (callback: () => void, ms: number) => KeepCacheTimeout
}

export interface KeepCacheScheduler {
  start(): void
  stop(): void
  /** Drop per-session ping memory (session removed). */
  forget(id: Id): void
}

export const KEEP_CACHE_CHECK_EVERY_MS = 30_000

/**
 * Periodically pings Keep-cache sessions that have been idle past their agent TTL margin.
 * Types KEEP_CACHE_PROMPT then Enter (same cadence as the prompt queue).
 */
export function createKeepCacheScheduler(deps: KeepCacheSchedulerDeps): KeepCacheScheduler {
  const {
    getSessions,
    getRuntime,
    getLastTouchAt,
    writeToPty,
    now,
    onError,
    checkEveryMs = KEEP_CACHE_CHECK_EVERY_MS,
    setInterval: setIntervalFn = (callback, ms) => globalThis.setInterval(callback, ms),
    clearInterval: clearIntervalFn = (handle) => globalThis.clearInterval(handle),
    setTimeout: setTimeoutFn = (callback, ms) => globalThis.setTimeout(callback, ms)
  } = deps

  const lastPingAt = new Map<Id, number>()
  let timer: KeepCacheTimer | null = null
  let started = false

  function sendPing(id: Id): void {
    const at = now()
    lastPingAt.set(id, at)
    try {
      writeToPty(id, queuedText(KEEP_CACHE_PROMPT))
    } catch (error) {
      onError('keep-cache write', error)
      return
    }
    setTimeoutFn(() => {
      try {
        writeToPty(id, '\r')
      } catch (error) {
        onError('keep-cache enter', error)
      }
    }, QUEUE_ENTER_DELAY_MS)
  }

  function check(): void {
    let ids: readonly Id[] = []
    try {
      const sessions: KeepCacheSession[] = getSessions().map((s) => ({
        id: s.id,
        closed: s.closedAt !== undefined,
        keepCache: s.keepCache === true,
        agent: s.agent,
        cliAgent: s.cliAgent,
        role: s.role
      }))
      ids = pickSessionsToKeepCache({
        nowMs: now(),
        sessions,
        runtime: getRuntime(),
        lastTouchAt: getLastTouchAt(),
        lastPingAt
      })
    } catch (error) {
      onError('keep-cache check', error)
      return
    }
    for (const id of ids) {
      try {
        sendPing(id)
      } catch (error) {
        onError('keep-cache ping', error)
      }
    }
  }

  return {
    start(): void {
      if (started) return
      started = true
      timer = setIntervalFn(() => {
        try {
          check()
        } catch (error) {
          onError('keep-cache tick', error)
        }
      }, checkEveryMs)
    },
    stop(): void {
      started = false
      if (timer !== null) {
        clearIntervalFn(timer)
        timer = null
      }
    },
    forget(id: Id): void {
      lastPingAt.delete(id)
    }
  }
}
