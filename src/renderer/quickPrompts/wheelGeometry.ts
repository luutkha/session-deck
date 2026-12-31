// D156: the quick-prompt wheel's layout. A ring cut into WHEEL_SLOTS equal wedges: slot 0 is centred straight up, the
// rest follow clockwise. The pointer picks the wedge in its direction once it is out of the hole in the middle (also
// past the outer edge, so a long flick still counts).

/** The wheel always shows 8 wedges (empty ones too), like a compass. */
export const WHEEL_SLOTS = 8
export const WHEEL_OUTER_RADIUS = 150
export const WHEEL_INNER_RADIUS = 46
/** Labels sit halfway across the ring. */
export const WHEEL_LABEL_RADIUS = (WHEEL_OUTER_RADIUS + WHEEL_INNER_RADIUS) / 2
/** The hole in the middle picks nothing (letting go there cancels). */
export const WHEEL_DEAD_ZONE = WHEEL_INNER_RADIUS
/** Room kept between the ring and the window edge. */
export const WHEEL_MARGIN = WHEEL_OUTER_RADIUS + 10
/** Gap between two wedges, in pixels at the outer edge. */
export const WHEEL_GAP = 3

export interface Point {
  readonly x: number
  readonly y: number
}

/** Angle of a slot's centre in radians, clockwise from up. */
export function slotAngle(index: number, count: number): number {
  return count <= 0 ? 0 : (index * 2 * Math.PI) / count
}

function polar(angle: number, radius: number): Point {
  const x = Math.sin(angle) * radius
  const y = -Math.cos(angle) * radius
  return { x: Math.abs(x) < 1e-9 ? 0 : x, y: Math.abs(y) < 1e-9 ? 0 : y }
}

/** Where a slot's centre (its label) sits relative to the wheel's centre (screen coordinates: y grows downwards). */
export function slotOffset(index: number, count: number, radius: number = WHEEL_LABEL_RADIUS): Point {
  return polar(slotAngle(index, count), radius)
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

const fmt = (n: number): string => (Math.round(n * 100) / 100).toString()

/**
 * SVG path of one wedge of the ring, centred on (cx, cy): from the inner arc to the outer arc, half a step each side
 * of the slot's angle, minus a small gap so the wedges read as separate pieces.
 */
export function wedgePath(
  index: number,
  count: number,
  cx: number,
  cy: number,
  inner: number = WHEEL_INNER_RADIUS,
  outer: number = WHEEL_OUTER_RADIUS,
  gap: number = WHEEL_GAP
): string {
  const step = (2 * Math.PI) / count
  const mid = slotAngle(index, count)
  const outerTrim = gap / 2 / outer
  const innerTrim = gap / 2 / inner
  const a0 = mid - step / 2
  const a1 = mid + step / 2
  const p = (angle: number, radius: number): string => {
    const o = polar(angle, radius)
    return `${fmt(cx + o.x)} ${fmt(cy + o.y)}`
  }
  const large = step > Math.PI ? 1 : 0
  return [
    `M ${p(a0 + outerTrim, outer)}`,
    `A ${fmt(outer)} ${fmt(outer)} 0 ${large} 1 ${p(a1 - outerTrim, outer)}`,
    `L ${p(a1 - innerTrim, inner)}`,
    `A ${fmt(inner)} ${fmt(inner)} 0 ${large} 0 ${p(a0 + innerTrim, inner)}`,
    'Z'
  ].join(' ')
}

/** Keeps the wheel inside the window: the centre moves in from an edge it would cross. */
export function clampCenter(point: Point, width: number, height: number, margin: number = WHEEL_MARGIN): Point {
  const clamp = (value: number, size: number): number => (size <= margin * 2 ? size / 2 : Math.min(Math.max(value, margin), size - margin))
  return { x: clamp(point.x, width), y: clamp(point.y, height) }
}
