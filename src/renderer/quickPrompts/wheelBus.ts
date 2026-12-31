// D156: the quick-prompt wheel's live state in this window, shared by the terminals' key handlers (which open and
// close it) and the wheel overlay (which draws it and delivers the pick). Also keeps the last pointer position and
// the open terminals by session id, so a pick can go to the pane under the mouse.
import type { Id } from '../../shared/types'
import { createHoldKey, type HoldCallbacks, type HoldKey } from './holdKey'
import { clampCenter, sliceAt, WHEEL_SLOTS, type Point } from './wheelGeometry'
import { currentSelection } from '../state/selectionBus'

export interface WheelState {
  /** The wheel's centre: the pointer when it opened, moved in from the window edges. */
  readonly center: Point
  /** How many wedges it shows (always WHEEL_SLOTS; a wedge with no prompt picks nothing). */
  readonly count: number
  /**
   * The sessions the prompt goes to: the ones picked in the sidebar or the Hub when there are 2 or more (Ctrl/Shift+click),
   * else the pane under the pointer, else the pane that had the key.
   */
  readonly targets: readonly Id[]
  /** True when the targets came from a multi-selection. */
  readonly multi: boolean
  /** The terminal text selected when the wheel opened ({selection}): the pane under the pointer, else the one that had the key. */
  readonly selectionText: string
}

/** What a terminal pane offers the wheel. */
export interface WheelTerminal {
  readonly paste: (text: string) => void
  readonly input: (data: string, wasUserInput?: boolean) => void
  readonly focus: () => void
  readonly getSelection: () => string
}

type Deliver = (index: number, wheel: WheelState) => void

let wheel: WheelState | null = null
let pointer: Point = { x: 0, y: 0 }
let deliver: Deliver | null = null
const listeners = new Set<() => void>()
const terminals = new Map<Id, WheelTerminal>()

function emit(): void {
  for (const listener of listeners) listener()
}

export function currentWheel(): WheelState | null {
  return wheel
}

export function subscribeWheel(listener: () => void): () => void {
  listeners.add(listener)
  return (): void => {
    listeners.delete(listener)
  }
}

export function lastPointer(): Point {
  return pointer
}

export function setWheelDeliver(fn: Deliver | null): void {
  deliver = fn
}

/** The slot the pointer points at now, or null. */
export function hoveredSlot(): number | null {
  if (wheel === null) return null
  return sliceAt(pointer.x - wheel.center.x, pointer.y - wheel.center.y, wheel.count)
}

export function registerWheelTerminal(id: Id, terminal: WheelTerminal): () => void {
  terminals.set(id, terminal)
  return (): void => {
    if (terminals.get(id) === terminal) terminals.delete(id)
  }
}

export function wheelTerminal(id: Id): WheelTerminal | undefined {
  return terminals.get(id)
}

/** The session whose terminal is under a point (grid / split panes carry data-session-id on their viewport). */
function sessionAt(point: Point): Id | null {
  if (typeof document === 'undefined') return null
  const element = document.elementFromPoint(point.x, point.y)
  const viewport = element?.closest('.terminal-pane__viewport[data-session-id]')
  const id = viewport?.getAttribute('data-session-id')
  return id !== undefined && id !== null && id.length > 0 ? id : null
}

export function openWheel(originId: Id): void {
  const under = sessionAt(pointer)
  const picked = currentSelection()
  const multi = picked.length >= 2
  const targets = multi ? picked : [under ?? originId]
  const fromUnder = under !== null ? (terminals.get(under)?.getSelection() ?? '') : ''
  const selectionText = fromUnder.length > 0 ? fromUnder : (terminals.get(originId)?.getSelection() ?? '')
  const width = typeof window === 'undefined' ? 0 : window.innerWidth
  const height = typeof window === 'undefined' ? 0 : window.innerHeight
  wheel = { center: clampCenter(pointer, width, height), count: WHEEL_SLOTS, targets, multi, selectionText }
  emit()
}

export function closeWheel(): void {
  if (wheel === null) return
  wheel = null
  emit()
}

/** Picks slot `index` (or the hovered one), closes the wheel and hands the pick to the overlay. */
export function pickWheel(index: number | null): void {
  const open = wheel
  if (open === null) return
  closeWheel()
  if (index === null || index < 0 || index >= open.count) return
  deliver?.(index, open)
}

// ---- pointer tracking (one passive listener per window, installed with the first terminal)

let tracking = false
function trackPointer(): void {
  if (tracking || typeof window === 'undefined') return
  tracking = true
  const onMove = (event: PointerEvent | MouseEvent): void => {
    pointer = { x: event.clientX, y: event.clientY }
    if (wheel !== null) emit()
  }
  window.addEventListener('pointermove', onMove, { passive: true, capture: true })
  window.addEventListener('pointerdown', onMove, { passive: true, capture: true })
  window.addEventListener('blur', (): void => holdKey.blur())
  // Once a hold has started, every key goes through the machine here first (capture phase, before the terminal), so
  // the hold ends even if the keyboard focus left the terminal (a click on the wheel, a dialog). A key it swallows
  // never reaches the terminal; a key it passes (the next letter after a tapped g) goes on as usual.
  const onKey = (event: KeyboardEvent): void => {
    if (holdKey.state() === 'idle') return
    if (holdKey.handle(event, false, NO_CALLBACKS) === 'swallow') {
      event.preventDefault()
      event.stopPropagation()
    }
  }
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('keypress', onKey, true)
  window.addEventListener('keyup', onKey, true)
}

/** Callbacks for a key that cannot start a hold (the machine keeps the ones the hold started with). */
const NO_CALLBACKS: HoldCallbacks = { tap: (): void => {}, open: (): void => {}, release: (): void => {}, cancel: (): void => {}, pick: (): void => {} }

// ---- the hold-G machine of this window (one: only one terminal has the keyboard at a time)

export const holdKey: HoldKey = createHoldKey({
  set: (fn, ms): unknown => setTimeout(fn, ms),
  clear: (handle): void => clearTimeout(handle as ReturnType<typeof setTimeout>)
})

/** The callbacks a terminal gives the hold machine for one key press. */
export function holdCallbacksFor(originId: Id, typeG: () => void): HoldCallbacks {
  trackPointer()
  return {
    tap: typeG,
    open: (): void => openWheel(originId),
    release: (): void => pickWheel(hoveredSlot()),
    cancel: (): void => closeWheel(),
    pick: (index): void => pickWheel(index)
  }
}

export function startPointerTracking(): void {
  trackPointer()
}
