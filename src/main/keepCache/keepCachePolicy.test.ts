import { describe, expect, it } from 'vitest'
import type { Id, RuntimeState } from '../../shared/types'
import { pickSessionsToKeepCache, type KeepCacheSession } from './keepCachePolicy'

function session(overrides: Partial<KeepCacheSession> & { readonly id: Id }): KeepCacheSession {
  return {
    closed: false,
    keepCache: true,
    agent: 'claude',
    ...overrides
  }
}

function running(overrides: Partial<RuntimeState> & { readonly sessionId: Id }): RuntimeState {
  const { sessionId, ...rest } = overrides
  return {
    sessionId,
    run: 'running',
    exitCode: null,
    attention: null,
    activity: 'finished',
    sleeping: false,
    ...rest
  }
}

describe('pickSessionsToKeepCache', () => {
  const nowMs = 1_000_000

  it('picks a Claude session idle past 55 minutes', () => {
    const id = 's1' as Id
    const ids = pickSessionsToKeepCache({
      nowMs,
      sessions: [session({ id })],
      runtime: new Map([[id, running({ sessionId: id, activityAt: nowMs - 56 * 60_000 })]]),
      lastTouchAt: new Map([[id, nowMs - 56 * 60_000]]),
      lastPingAt: new Map()
    })
    expect(ids).toEqual([id])
  })

  it('skips a session still inside its idle window', () => {
    const id = 's1' as Id
    const ids = pickSessionsToKeepCache({
      nowMs,
      sessions: [session({ id })],
      runtime: new Map([[id, running({ sessionId: id, activityAt: nowMs - 10 * 60_000 })]]),
      lastTouchAt: new Map([[id, nowMs - 10 * 60_000]]),
      lastPingAt: new Map()
    })
    expect(ids).toEqual([])
  })

  it('uses OpenCode\'s 4-minute margin', () => {
    const id = 'oc' as Id
    const ids = pickSessionsToKeepCache({
      nowMs,
      sessions: [session({ id, agent: 'opencode' })],
      runtime: new Map([[id, running({ sessionId: id, activityAt: nowMs - 5 * 60_000 })]]),
      lastTouchAt: new Map([[id, nowMs - 5 * 60_000]]),
      lastPingAt: new Map()
    })
    expect(ids).toEqual([id])
  })

  it('skips working, sleeping, flagged-off, closed, jarvis, and plain shell', () => {
    const runtime = new Map<Id, RuntimeState>([
      ['work' as Id, running({ sessionId: 'work' as Id, activity: 'working', activityAt: 0 })],
      ['sleep' as Id, running({ sessionId: 'sleep' as Id, sleeping: true, activityAt: 0 })],
      ['off' as Id, running({ sessionId: 'off' as Id, activityAt: 0 })],
      ['closed' as Id, running({ sessionId: 'closed' as Id, activityAt: 0 })],
      ['jarvis' as Id, running({ sessionId: 'jarvis' as Id, activityAt: 0 })],
      ['shell' as Id, running({ sessionId: 'shell' as Id, activityAt: 0 })]
    ])
    const lastTouchAt = new Map(
      [...runtime.keys()].map((id) => [id, nowMs - 60 * 60_000] as const)
    )
    const ids = pickSessionsToKeepCache({
      nowMs,
      sessions: [
        session({ id: 'work' as Id }),
        session({ id: 'sleep' as Id }),
        session({ id: 'off' as Id, keepCache: false }),
        session({ id: 'closed' as Id, closed: true }),
        session({ id: 'jarvis' as Id, role: 'jarvis' }),
        session({ id: 'shell' as Id, agent: 'shell' })
      ],
      runtime,
      lastTouchAt,
      lastPingAt: new Map()
    })
    expect(ids).toEqual([])
  })

  it('respects the last keep-cache ping as activity', () => {
    const id = 's1' as Id
    const ids = pickSessionsToKeepCache({
      nowMs,
      sessions: [session({ id })],
      runtime: new Map([[id, running({ sessionId: id, activityAt: nowMs - 60 * 60_000 })]]),
      lastTouchAt: new Map([[id, nowMs - 60 * 60_000]]),
      lastPingAt: new Map([[id, nowMs - 10 * 60_000]])
    })
    expect(ids).toEqual([])
  })
})
