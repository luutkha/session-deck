// D156: the quick-prompt wheel's layout. Slot 0 is straight up, the rest follow clockwise, evenly spaced; the pointer
// picks the slot whose direction is closest once it is out of the small dead zone in the middle.

export const WHEEL_RADIUS = 118
export const WHEEL_DEAD_ZONE = 26
/** Room kept between the wheel's labels and the window edge. */
export const WHEEL_MARGIN = 170

export interface Point {
  readonly x: number
  readonly y: number
}

/** Angle of a slot in radians, clockwise from up. */
export function slotAngle(index: number, count: number): number {
  return count <= 0 ? 0 : (index * 2 * Math.PI) / count
}

/** Where a slot sits relative to the wheel's centre (screen coordinates: y grows downwards). */
export function slotOffset(index: number, count: number, radius: number = WHEEL_RADIUS): Point {
  const angle = slotAngle(index, count)
  const x = Math.sin(angle) * radius
  const y = -Math.cos(angle) * radius
  return { x: Math.abs(x) < 1e-9 ? 0 : x, y: Math.abs(y) < 1e-9 ? 0 : y }
}

/** The slot the pointer points at, or null inside the dead zone or with no slots. */
export function sliceAt(dx: number, dy: number, count: number, deadZone: number = WHEEL_DEAD_ZONE): number | null {
  if (count <= 0) return null
  if (Math.hypot(dx, dy) < deadZone) return null
  let angle = Math.atan2(dx, -dy)
  if (angle < 0) angle += 2 * Math.PI
  const step = (2 * Math.PI) / count
  return Math.round(angle / step) % count
}

/** Keeps the wheel inside the window: the centre moves in from an edge it would cross. */
export function clampCenter(point: Point, width: number, height: number, margin: number = WHEEL_MARGIN): Point {
  const clamp = (value: number, size: number): number => (size <= margin * 2 ? size / 2 : Math.min(Math.max(value, margin), size - margin))
  return { x: clamp(point.x, width), y: clamp(point.y, height) }
}
