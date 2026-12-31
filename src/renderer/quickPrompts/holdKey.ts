// D156: hold G in a terminal to open the quick-prompt wheel; a tap still types g. No DOM, no React: the terminal's
// key handler feeds it every key event and does what it answers.
//
// G down (no Ctrl/Alt/Cmd/Shift, not composing) holds the "g" back and starts a timer:
//   - G up before the timer = a tap: the g is typed then.
//   - another key down first (fast typing, "gi") = the g is typed first, then that key goes through: order is kept.
//   - the timer fires = the wheel opens and the g is dropped; G up picks the slice under the pointer.
// While the wheel is open, Esc cancels and 1..8 pick a slot; other keys are swallowed. Losing focus types a held g
// back, or cancels an open wheel.

export const HOLD_OPEN_MS = 250

export interface HoldKeyEvent {
  readonly type: string
  readonly key: string
  readonly ctrlKey: boolean
  readonly altKey: boolean
  readonly metaKey: boolean
  readonly shiftKey: boolean
  readonly repeat?: boolean
  readonly isComposing?: boolean
  readonly keyCode?: number
}

export interface HoldCallbacks {
  /** Type the held-back g. */
  readonly tap: () => void
  /** The hold passed the threshold: open the wheel. */
  readonly open: () => void
  /** G went up while the wheel was open: pick what is under the pointer (or nothing). */
  readonly release: () => void
  /** Esc or focus loss while open. */
  readonly cancel: () => void
  /** 1..8 while open: pick that slot (0-based). */
  readonly pick: (index: number) => void
}

export interface HoldTimers {
  readonly set: (fn: () => void, ms: number) => unknown
  readonly clear: (handle: unknown) => void
}

/** pass = let the terminal handle the key; swallow = the key is ours (the caller prevents its default). */
export type HoldResult = 'pass' | 'swallow'

export type HoldState = 'idle' | 'pending' | 'open' | 'done'

export interface HoldKey {
  readonly handle: (event: HoldKeyEvent, enabled: boolean, callbacks: HoldCallbacks) => HoldResult
  readonly blur: () => void
  readonly state: () => HoldState
}

function isGKey(event: HoldKeyEvent): boolean {
  return event.key === 'g' || event.key === 'G'
}

/** G pressed on its own: the only press that starts a hold. */
export function isHoldStart(event: HoldKeyEvent): boolean {
  if (event.type !== 'keydown' || event.key !== 'g') return false
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return false
  return event.isComposing !== true && event.keyCode !== 229
}

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8']

export function createHoldKey(timers: HoldTimers, holdMs: number = HOLD_OPEN_MS): HoldKey {
  let state: HoldState = 'idle'
  let timer: unknown = null
  let active: HoldCallbacks | null = null

  const stopTimer = (): void => {
    if (timer !== null) timers.clear(timer)
    timer = null
  }

  const flushTap = (): void => {
    stopTimer()
    const callbacks = active
    state = 'idle'
    active = null
    callbacks?.tap()
  }

  const start = (callbacks: HoldCallbacks): void => {
    state = 'pending'
    active = callbacks
    timer = timers.set((): void => {
      timer = null
      if (state !== 'pending') return
      state = 'open'
      active?.open()
    }, holdMs)
  }

  const handle = (event: HoldKeyEvent, enabled: boolean, callbacks: HoldCallbacks): HoldResult => {
    switch (state) {
      case 'idle':
        if (enabled && isHoldStart(event) && event.repeat !== true) {
          start(callbacks)
          return 'swallow'
        }
        return 'pass'
      case 'pending':
        if (isGKey(event)) {
          if (event.type === 'keyup') {
            flushTap()
            return 'swallow'
          }
          if (event.type === 'keydown' && event.repeat !== true) {
            // The key-up was lost (focus moved and back): the first g was a tap; this press starts again.
            flushTap()
            if (enabled && isHoldStart(event)) start(callbacks)
            else return 'pass'
          }
          return 'swallow'
        }
        if (event.type === 'keydown') {
          flushTap()
          return 'pass'
        }
        return 'pass'
      case 'open': {
        if (isGKey(event) && event.type === 'keyup') {
          const callbacks = active
          state = 'idle'
          active = null
          callbacks?.release()
          return 'swallow'
        }
        if (event.type === 'keydown' && event.key === 'Escape') {
          active?.cancel()
          state = 'done'
          return 'swallow'
        }
        const digit = DIGITS.indexOf(event.key)
        if (event.type === 'keydown' && digit >= 0 && !event.ctrlKey && !event.altKey && !event.metaKey) {
          active?.pick(digit)
          state = 'done'
          return 'swallow'
        }
        return 'swallow'
      }
      case 'done':
        if (isGKey(event)) {
          if (event.type === 'keyup') {
            state = 'idle'
            active = null
          }
          return 'swallow'
        }
        if (event.type === 'keydown') {
          state = 'idle'
          active = null
          return handle(event, enabled, callbacks)
        }
        return 'pass'
    }
  }

  const blur = (): void => {
    if (state === 'pending') flushTap()
    else if (state === 'open') {
      const callbacks = active
      state = 'idle'
      active = null
      callbacks?.cancel()
    } else if (state === 'done') {
      state = 'idle'
      active = null
    }
  }

  return { handle, blur, state: (): HoldState => state }
}
