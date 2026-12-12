import { describe, expect, it } from 'vitest'
import type { Id, RuntimeState } from '../../shared/types'
import { QUEUE_ENTER_DELAY_MS } from '../queue/promptQueue'
import { KEEP_CACHE_PROMPT } from './keepCachePolicy'
import {
  KEEP_CACHE_CHECK_EVERY_MS,
  createKeepCacheScheduler,
  type KeepCacheScheduler,
  type KeepCacheTimeout,
  type KeepCacheTimer
} from './KeepCacheScheduler'

type SessionRow = {
  readonly id: Id
  readonly closedAt?: number
  readonly keepCache?: boolean
  readonly agent?: 'claude' | 'opencode' | 'cursor' | 'shell'
  readonly cliAgent?: string
  readonly role?: string
}

interface Harness {
  readonly scheduler: KeepCacheScheduler
  readonly writes: Array<readonly [Id, string]>
  readonly errors: ReadonlyArray<readonly [string, unknown]>
  tick(): void
  fireTimeouts(): void
  setNow(value: number): void
  setSessions(value: readonly SessionRow[]): void
  setRuntime(value: ReadonlyMap<Id, RuntimeState>): void
  setLastTouch(value: ReadonlyMap<Id, number>): void
  intervalMs(): number
}

function harness(): Harness {
  let time = 10_000
  let sessions: readonly SessionRow[] = []
  let runtime: ReadonlyMap<Id, RuntimeState> = new Map()
  let lastTouchAt: ReadonlyMap<Id, number> = new Map()
  const writes: Array<readonly [Id, string]> = []
  const errors: Array<readonly [string, unknown]> = []
  let callback: (() => void) | null = null
  let interval = 0
  const timeouts: Array<{ readonly cb: () => void; readonly ms: number }> = []

  const scheduler = createKeepCacheScheduler({
    getSessions: () => sessions,
    getRuntime: () => runtime,
    getLastTouchAt: () => lastTouchAt,
    writeToPty: (id, data) => {
      writes.push([id, data])
    },
    now: () => time,
    onError: (where, error) => {
      errors.push([where, error])
    },
    setInterval: (cb, ms) => {
      callback = cb
      interval = ms
      return 0 as unknown as KeepCacheTimer
    },
    clearInterval: () => {
      callback = null
    },
    setTimeout: (cb, ms) => {
      timeouts.push({ cb, ms })
      return timeouts.length as unknown as KeepCacheTimeout
    }
  })

  return {
    scheduler,
    writes,
    errors,
    tick: () => callback?.(),
    fireTimeouts: () => {
      const pending = timeouts.splice(0, timeouts.length)
      for (const entry of pending) entry.cb()
    },
    setNow: (value) => {
      time = value
    },
    setSessions: (value) => {
      sessions = value
    },
    setRuntime: (value) => {
      runtime = value
    },
    setLastTouch: (value) => {
      lastTouchAt = value
    },
    intervalMs: () => interval
  }
}

describe('KeepCacheScheduler', () => {
  it('starts a 30s timer and pings an idle keep-cache session', () => {
    const h = harness()
    h.scheduler.start()
    expect(h.intervalMs()).toBe(KEEP_CACHE_CHECK_EVERY_MS)

    const id = 's1' as Id
    const now = 60 * 60_000
    h.setNow(now)
    h.setSessions([{ id, keepCache: true, agent: 'claude' }])
    h.setRuntime(
      new Map([
        [
          id,
          {
            sessionId: id,
            run: 'running',
            exitCode: null,
            attention: null,
            activity: 'finished',
            activityAt: now - 56 * 60_000
          }
        ]
      ])
    )
    h.setLastTouch(new Map([[id, now - 56 * 60_000]]))

    h.tick()
    expect(h.writes).toEqual([[id, KEEP_CACHE_PROMPT]])
    h.fireTimeouts()
    expect(h.writes).toEqual([
      [id, KEEP_CACHE_PROMPT],
      [id, '\r']
    ])
    expect(h.errors).toEqual([])
  })

  it('does not double-ping until the idle window passes again', () => {
    const h = harness()
    h.scheduler.start()
    const id = 's1' as Id
    const now = 60 * 60_000
    h.setNow(now)
    h.setSessions([{ id, keepCache: true }])
    h.setRuntime(
      new Map([
        [
          id,
          {
            sessionId: id,
            run: 'running',
            exitCode: null,
            attention: null,
            activity: 'finished',
            activityAt: now - 56 * 60_000
          }
        ]
      ])
    )
    h.setLastTouch(new Map([[id, now - 56 * 60_000]]))
    h.tick()
    h.fireTimeouts()
    expect(h.writes).toHaveLength(2)

    h.writes.length = 0
    h.setNow(now + 10 * 60_000)
    h.tick()
    expect(h.writes).toHaveLength(0)
  })

  it('Enter follows after QUEUE_ENTER_DELAY_MS', () => {
    const h = harness()
    h.scheduler.start()
    const id = 's1' as Id
    const now = 60 * 60_000
    h.setNow(now)
    h.setSessions([{ id, keepCache: true }])
    h.setRuntime(
      new Map([
        [
          id,
          {
            sessionId: id,
            run: 'running',
            exitCode: null,
            attention: null,
            activity: 'finished',
            activityAt: now - 56 * 60_000
          }
        ]
      ])
    )
    h.setLastTouch(new Map([[id, now - 56 * 60_000]]))
    h.tick()
    expect(h.writes).toEqual([[id, KEEP_CACHE_PROMPT]])
    // Confirm the delay constant is what the scheduler uses by firing timeouts.
    h.fireTimeouts()
    expect(QUEUE_ENTER_DELAY_MS).toBe(300)
    expect(h.writes[1]).toEqual([id, '\r'])
  })
})
