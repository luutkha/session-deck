import { describe, expect, it } from 'vitest'
import type { RuntimeState, Session, TimelineTurn } from '../../shared/types'
import { BRIEF_MAX_WINDOW_MS, briefIsEmpty, briefText, briefWindow, buildMorningBrief } from './morningBrief'

const NOW = new Date(2026, 11, 29, 9, 0).getTime()
const H = 3_600_000
const session = (id: string, extra: Partial<Session> = {}): Session => ({ id, name: id.toUpperCase(), cwd: '/w', createdAt: 0, groupId: null, statusId: null, notes: '', ...extra } as Session)
const turn = (sessionId: string, endedAgoH: number, end: TimelineTurn['end'], costUsd: number | null = null, prompt = 'p'): TimelineTurn => ({
  id: `${sessionId}${String(endedAgoH)}${String(end)}`, sessionId, prompt, startedAt: NOW - endedAgoH * H - 60_000, endedAt: NOW - endedAgoH * H, end, costUsd, neededYou: false
})
const rt = (sessionId: string, extra: Partial<RuntimeState>): RuntimeState => ({ sessionId, run: 'running', exitCode: null, attention: null, ...extra } as RuntimeState)

describe('morning brief (D151 #18)', () => {
  it('lists finished, stopped, needs-you and queued sessions inside the window', () => {
    const brief = buildMorningBrief({
      since: NOW - 12 * H,
      until: NOW,
      turns: [
        turn('a', 2, 'finished', 1, 'first'), turn('a', 1, 'finished', 0.5, 'second'), turn('a', 30, 'finished', 9),
        turn('b', 3, 'limit'), turn('gone', 1, 'finished'), turn('j', 1, 'finished')
      ],
      sessions: [session('a'), session('b'), session('c', { queue: [{ id: 'q', text: 'x' }] as never }), session('d'), session('e'), session('gone', { closedAt: 1 }), session('j', { role: 'jarvis' })],
      runtime: new Map([['d', rt('d', { attention: 'permission' })], ['e', rt('e', { run: 'exited', exitCode: 1 })], ['c', rt('c', { sleeping: true })]])
    })
    expect(brief.finished).toEqual([{ sessionId: 'a', name: 'A', count: 2, lastPrompt: 'second' }])
    expect(brief.stopped).toEqual([{ sessionId: 'e', name: 'E', why: 'exited' }, { sessionId: 'b', name: 'B', why: 'limit' }])
    expect(brief.needsYou).toEqual([{ sessionId: 'd', name: 'D', why: 'question' }])
    expect(brief.queued).toEqual([{ sessionId: 'c', name: 'C', count: 1 }])
    expect(brief.sleeping).toBe(1)
    expect(brief.costUsd).toBe(1.5)
    expect(briefIsEmpty(brief)).toBe(false)
    const text = briefText(brief)
    expect(text).toContain('Morning brief, the last 12 hours:')
    expect(text).toContain('Needs the user now (1): "D"')
    expect(text).toContain('"B" (hit the usage limit)')
    expect(text).toContain('"A" 2 turn(s), last "second"')
  })

  it('an empty brief says nothing happened', () => {
    const brief = buildMorningBrief({ since: NOW - H, until: NOW, turns: [], sessions: [session('a')], runtime: new Map() })
    expect(briefIsEmpty(brief)).toBe(true)
    expect(briefText(brief)).toMatch(/^Nothing to report for the last hour/)
  })

  it('the start window begins at the last brief seen, never more than 24 hours back', () => {
    expect(briefWindow(null, NOW)).toBe(NOW - BRIEF_MAX_WINDOW_MS)
    expect(briefWindow(NOW - 2 * H, NOW)).toBe(NOW - 2 * H)
    expect(briefWindow(NOW - 48 * H, NOW)).toBe(NOW - BRIEF_MAX_WINDOW_MS)
    expect(briefWindow(NOW + H, NOW)).toBe(NOW - BRIEF_MAX_WINDOW_MS)
  })
})
