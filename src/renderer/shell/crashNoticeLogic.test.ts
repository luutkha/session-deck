import { describe, expect, it } from 'vitest'
import { crashNoticeText } from './crashNoticeLogic'

const sessions = (n: number) => Array.from({ length: n }, (_, i) => ({ id: String(i), name: `s${i}` }))

describe('crashNoticeText (D123 #22)', () => {
  it('offers Restore when the sessions were not started again', () => {
    const text = crashNoticeText({ startedAt: 1, sessions: sessions(1), restarted: false })
    expect(text.offerRestore).toBe(true)
    expect(text.detail).toBe('1 session was running. Restore starts it again with its conversation.')
  })

  it('only says so when Resume on launch restarted them', () => {
    const text = crashNoticeText({ startedAt: 1, sessions: sessions(3), restarted: true })
    expect(text.offerRestore).toBe(false)
    expect(text.detail).toBe('3 sessions were running. They were started again and resume their conversations.')
  })

  it('lists five names, then "and N more"', () => {
    const text = crashNoticeText({ startedAt: 1, sessions: sessions(8), restarted: false })
    expect(text.names).toEqual(['s0', 's1', 's2', 's3', 's4'])
    expect(text.more).toBe(3)
  })
})
