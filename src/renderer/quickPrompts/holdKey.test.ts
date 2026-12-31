import { describe, expect, it } from 'vitest'
import { createHoldKey, isHoldStart, type HoldCallbacks, type HoldKeyEvent } from './holdKey'

function fakeTimers(): { set: (fn: () => void, ms: number) => unknown; clear: (h: unknown) => void; fire: () => void; pending: () => number } {
  const timers = new Map<number, () => void>()
  let next = 1
  return {
    set: (fn): unknown => { const id = next++; timers.set(id, fn); return id },
    clear: (h): void => { timers.delete(h as number) },
    fire: (): void => { const all = [...timers.values()]; timers.clear(); for (const fn of all) fn() },
    pending: (): number => timers.size
  }
}

function recorder(): { calls: string[]; callbacks: HoldCallbacks } {
  const calls: string[] = []
  return {
    calls,
    callbacks: {
      tap: (): void => { calls.push('tap') },
      open: (): void => { calls.push('open') },
      release: (): void => { calls.push('release') },
      cancel: (): void => { calls.push('cancel') },
      pick: (i): void => { calls.push(`pick:${i}`) }
    }
  }
}

const key = (type: string, k: string, extra: Partial<HoldKeyEvent> = {}): HoldKeyEvent => ({
  type, key: k, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...extra
})

describe('hold G (D156)', () => {
  it('only a plain g press starts a hold (not Shift+G, Ctrl+G, a composing key or another key)', () => {
    expect(isHoldStart(key('keydown', 'g'))).toBe(true)
    expect(isHoldStart(key('keydown', 'G', { shiftKey: true }))).toBe(false)
    expect(isHoldStart(key('keydown', 'g', { ctrlKey: true }))).toBe(false)
    expect(isHoldStart(key('keydown', 'g', { altKey: true }))).toBe(false)
    expect(isHoldStart(key('keydown', 'g', { isComposing: true }))).toBe(false)
    expect(isHoldStart(key('keydown', 'g', { keyCode: 229 }))).toBe(false)
    expect(isHoldStart(key('keyup', 'g'))).toBe(false)
    expect(isHoldStart(key('keydown', 'h'))).toBe(false)
  })

  it('a tap types the g when the key goes up and never opens the wheel', () => {
    const timers = fakeTimers()
    const hold = createHoldKey(timers)
    const r = recorder()
    expect(hold.handle(key('keydown', 'g'), true, r.callbacks)).toBe('swallow')
    expect(hold.state()).toBe('pending')
    expect(hold.handle(key('keypress', 'g'), true, r.callbacks)).toBe('swallow')
    expect(hold.handle(key('keyup', 'g'), true, r.callbacks)).toBe('swallow')
    expect(r.calls).toEqual(['tap'])
    expect(timers.pending()).toBe(0)
    expect(hold.state()).toBe('idle')
  })

  it('fast typing keeps the order: the held g is typed before the next key goes through', () => {
    const hold = createHoldKey(fakeTimers())
    const r = recorder()
    hold.handle(key('keydown', 'g'), true, r.callbacks)
    expect(hold.handle(key('keydown', 'i'), true, r.callbacks)).toBe('pass')
    expect(r.calls).toEqual(['tap'])
    // The late g key-up is the terminal's business again (nothing held).
    expect(hold.handle(key('keyup', 'g'), true, r.callbacks)).toBe('pass')
    expect(r.calls).toEqual(['tap'])
  })

  it('holding past the threshold opens the wheel, drops the g, swallows repeats; G up picks', () => {
    const timers = fakeTimers()
    const hold = createHoldKey(timers)
    const r = recorder()
    hold.handle(key('keydown', 'g'), true, r.callbacks)
    expect(hold.handle(key('keydown', 'g', { repeat: true }), true, r.callbacks)).toBe('swallow')
    timers.fire()
    expect(r.calls).toEqual(['open'])
    expect(hold.state()).toBe('open')
    expect(hold.handle(key('keydown', 'g', { repeat: true }), true, r.callbacks)).toBe('swallow')
    expect(hold.handle(key('keydown', 'x'), true, r.callbacks)).toBe('swallow')
    expect(hold.handle(key('keyup', 'g'), true, r.callbacks)).toBe('swallow')
    expect(r.calls).toEqual(['open', 'release'])
    expect(hold.state()).toBe('idle')
  })

  it('while open, Esc cancels and 1..8 pick a slot; the G key-up after that is swallowed', () => {
    const timers = fakeTimers()
    const hold = createHoldKey(timers)
    const r = recorder()
    hold.handle(key('keydown', 'g'), true, r.callbacks)
    timers.fire()
    expect(hold.handle(key('keydown', '3'), true, r.callbacks)).toBe('swallow')
    expect(hold.state()).toBe('done')
    expect(hold.handle(key('keyup', 'g'), true, r.callbacks)).toBe('swallow')
    expect(hold.state()).toBe('idle')

    hold.handle(key('keydown', 'g'), true, r.callbacks)
    timers.fire()
    expect(hold.handle(key('keydown', 'Escape'), true, r.callbacks)).toBe('swallow')
    expect(hold.handle(key('keyup', 'g'), true, r.callbacks)).toBe('swallow')
    expect(r.calls).toEqual(['open', 'pick:2', 'open', 'cancel'])
  })

  it('switched off: g is a plain key', () => {
    const hold = createHoldKey(fakeTimers())
    const r = recorder()
    expect(hold.handle(key('keydown', 'g'), false, r.callbacks)).toBe('pass')
    expect(hold.state()).toBe('idle')
  })

  it('focus loss types a held g back and cancels an open wheel', () => {
    const timers = fakeTimers()
    const hold = createHoldKey(timers)
    const r = recorder()
    hold.handle(key('keydown', 'g'), true, r.callbacks)
    hold.blur()
    expect(r.calls).toEqual(['tap'])
    expect(timers.pending()).toBe(0)
    hold.handle(key('keydown', 'g'), true, r.callbacks)
    timers.fire()
    hold.blur()
    expect(r.calls).toEqual(['tap', 'open', 'cancel'])
    expect(hold.state()).toBe('idle')
  })

  it('a lost key-up (a second g press without a repeat flag) types the first g and starts again', () => {
    const timers = fakeTimers()
    const hold = createHoldKey(timers)
    const r = recorder()
    hold.handle(key('keydown', 'g'), true, r.callbacks)
    expect(hold.handle(key('keydown', 'g'), true, r.callbacks)).toBe('swallow')
    expect(r.calls).toEqual(['tap'])
    expect(hold.state()).toBe('pending')
    expect(timers.pending()).toBe(1)
  })

  it('Shift pressed during a hold counts as the next key (the g is typed, Shift goes on)', () => {
    const hold = createHoldKey(fakeTimers())
    const r = recorder()
    hold.handle(key('keydown', 'g'), true, r.callbacks)
    expect(hold.handle(key('keydown', 'Shift', { shiftKey: true }), true, r.callbacks)).toBe('pass')
    expect(r.calls).toEqual(['tap'])
  })
})
