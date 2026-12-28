import { describe, expect, it } from 'vitest'
import type { MorningBrief } from '../../shared/types'
import { briefHasNews, briefHeadline, briefWorthShowingAtStart, requestMorningBrief, subscribeMorningBrief } from './briefLogic'

const H = 3_600_000
const empty: MorningBrief = { since: 0, until: 12 * H, finished: [], stopped: [], needsYou: [], queued: [], sleeping: 0, costUsd: 0, costTodayUsd: 0 }

describe('morning brief dialog (D123 #18)', () => {
  it('says nothing happened, or counts each kind', () => {
    expect(briefHasNews(empty)).toBe(false)
    expect(briefHeadline(empty)).toBe('Nothing happened in the last 12 hours.')
    const full = { ...empty, needsYou: [{ sessionId: 'a', name: 'A', why: 'question' as const }], stopped: [{ sessionId: 'b', name: 'B', why: 'limit' as const }, { sessionId: 'c', name: 'C', why: 'exited' as const }], finished: [{ sessionId: 'd', name: 'D', count: 3, lastPrompt: '' }] }
    expect(briefHasNews(full)).toBe(true)
    expect(briefHeadline(full)).toBe('In the last 12 hours: 1 needs you, 2 stopped, 1 finished work.')
  })

  it('a queue alone is not news at start', () => {
    const queued = { ...empty, queued: [{ sessionId: 'q', name: 'Q', count: 1 }] }
    expect(briefHasNews(queued)).toBe(true)
    expect(briefWorthShowingAtStart(queued)).toBe(false)
    expect(briefWorthShowingAtStart({ ...queued, needsYou: [{ sessionId: 'a', name: 'A', why: 'question' as const }] })).toBe(true)
  })

  it('the palette request reaches the dialog', () => {
    let calls = 0
    const stop = subscribeMorningBrief(() => { calls += 1 })
    requestMorningBrief()
    stop()
    requestMorningBrief()
    expect(calls).toBe(1)
  })
})
