import { describe, expect, it } from 'vitest'
import type { HookEvent } from '../../shared/types'
import { CLI_ECHO_MS, createCliActivity } from './cliActivity'

function harness(cli = true) {
  let now = 1000
  const events: HookEvent[] = []
  const timers = new Map<number, { at: number; cb: () => void }>()
  let next = 1
  const activity = createCliActivity({
    isCliSession: () => cli,
    emit: (e) => events.push(e),
    now: () => now,
    setTimer: (cb, ms) => { const id = next++; timers.set(id, { at: now + ms, cb }); return id },
    clearTimer: (h) => { timers.delete(h as number) },
    quietMs: 5000
  })
  const advance = (ms: number) => {
    now += ms
    for (const [id, t] of [...timers]) if (t.at <= now) { timers.delete(id); t.cb() }
  }
  return { activity, events, advance }
}

describe('extra CLI agent turns from the terminal (D151, D92 phase 2)', () => {
  it('a prompt, then output, then quiet = UserPromptSubmit then Stop', () => {
    const h = harness()
    h.activity.noteInput('s', 'fix the bug')
    h.activity.noteInput('s', '\r')
    h.activity.noteOutput('s') // the echo of the line
    expect(h.events).toEqual([])
    h.advance(CLI_ECHO_MS)
    h.activity.noteOutput('s')
    expect(h.events).toEqual([{ sessionId: 's', event: 'UserPromptSubmit', prompt: 'fix the bug' }])
    h.advance(3000)
    h.activity.noteOutput('s') // still working: the quiet timer restarts
    h.advance(4000)
    expect(h.events).toHaveLength(1)
    h.advance(1000)
    expect(h.events.at(-1)).toEqual({ sessionId: 's', event: 'Stop' })
  })

  it('backspace and Ctrl+U edit the prompt; escape codes are ignored; an empty Enter starts nothing', () => {
    const h = harness()
    h.activity.noteInput('s', 'helo\x7flo\x1b[D wor\x15ok')
    h.activity.noteInput('s', '\r')
    h.advance(CLI_ECHO_MS)
    h.activity.noteOutput('s')
    expect(h.events[0]).toEqual({ sessionId: 's', event: 'UserPromptSubmit', prompt: 'ok' })
    const empty = harness()
    empty.activity.noteInput('s', '\r')
    empty.advance(1000)
    empty.activity.noteOutput('s')
    expect(empty.events).toEqual([])
  })

  it('output without a prompt (the agent starting up, a redraw) is not a turn; non-CLI sessions are ignored', () => {
    const h = harness()
    h.activity.noteOutput('s')
    h.advance(10_000)
    expect(h.events).toEqual([])
    const shell = harness(false)
    shell.activity.noteInput('s', 'ls\r')
    shell.advance(1000)
    shell.activity.noteOutput('s')
    expect(shell.events).toEqual([])
  })

  it('forget drops the pending finish', () => {
    const h = harness()
    h.activity.noteInput('s', 'go\r')
    h.advance(CLI_ECHO_MS)
    h.activity.noteOutput('s')
    h.activity.forget('s')
    h.advance(10_000)
    expect(h.events.map((e) => e.event)).toEqual(['UserPromptSubmit'])
  })
})
