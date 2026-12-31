import { describe, expect, it } from 'vitest'
import { clampCenter, sliceAt, slotOffset, wedgePath, WHEEL_DEAD_ZONE, WHEEL_SLOTS } from './wheelGeometry'

describe('quick-prompt wheel geometry (D156)', () => {
  it('slot 0 is up and the rest go clockwise', () => {
    expect(slotOffset(0, 4, 100)).toEqual({ x: 0, y: -100 })
    const right = slotOffset(1, 4, 100)
    expect(right.x).toBeCloseTo(100)
    expect(right.y).toBeCloseTo(0)
    const down = slotOffset(2, 4, 100)
    expect(down.y).toBeCloseTo(100)
    expect(slotOffset(3, 4, 100).x).toBeCloseTo(-100)
  })

  it('the pointer picks the slot in its direction, nothing in the dead zone', () => {
    expect(sliceAt(0, -80, 8)).toBe(0)
    expect(sliceAt(80, 0, 8)).toBe(2)
    expect(sliceAt(0, 80, 8)).toBe(4)
    expect(sliceAt(-80, 0, 8)).toBe(6)
    expect(sliceAt(60, -60, 8)).toBe(1)
    expect(sliceAt(-60, -60, 8)).toBe(7)
    expect(sliceAt(-5, -80, 8)).toBe(0)
    expect(sliceAt(WHEEL_DEAD_ZONE - 1, 0, 8)).toBeNull()
    expect(sliceAt(80, 0, 0)).toBeNull()
    expect(sliceAt(80, 0, 1)).toBe(0)
    expect(sliceAt(0, 80, 3)).toBeOneOf([1, 2])
  })

  it('every direction maps to its own slot for any count', () => {
    for (let count = 1; count <= 8; count++) {
      for (let i = 0; i < count; i++) {
        const o = slotOffset(i, count, 90)
        expect(sliceAt(o.x, o.y, count)).toBe(i)
      }
    }
  })

  it('a wedge is an outer arc, an inner arc back, closed; slot 0 straddles straight up', () => {
    const d = wedgePath(0, 8, 200, 200, 50, 150, 0)
    expect(d.startsWith('M ')).toBe(true)
    expect(d.endsWith('Z')).toBe(true)
    expect(d.match(/ A /g)).toHaveLength(2)
    const nums = d.replace(/[MALZ]/g, ' ').trim().split(/\s+/).map(Number)
    // M x y | A r r 0 0 1 x y | L x y | A r r 0 0 0 x y
    const [mx, my] = [nums[0], nums[1]]
    const [ex, ey] = [nums[7], nums[8]]
    expect(mx).toBeLessThan(200)
    expect(ex).toBeGreaterThan(200)
    expect(my).toBeCloseTo(ey)
    expect(my).toBeLessThan(200 - 130)
    // 45 degrees wide: the outer corners are at +-22.5 degrees from up.
    expect(200 - mx).toBeCloseTo(Math.sin(Math.PI / 8) * 150, 1)
  })

  it('the gap trims each wedge so neighbours do not touch', () => {
    const tight = wedgePath(1, 8, 0, 0, 50, 150, 0)
    const gapped = wedgePath(1, 8, 0, 0, 50, 150, 6)
    expect(gapped).not.toBe(tight)
    expect(WHEEL_SLOTS).toBe(8)
  })

  it('keeps the wheel inside the window', () => {
    expect(clampCenter({ x: 5, y: 5 }, 1000, 800, 170)).toEqual({ x: 170, y: 170 })
    expect(clampCenter({ x: 995, y: 795 }, 1000, 800, 170)).toEqual({ x: 830, y: 630 })
    expect(clampCenter({ x: 500, y: 400 }, 1000, 800, 170)).toEqual({ x: 500, y: 400 })
    expect(clampCenter({ x: 10, y: 10 }, 200, 200, 170)).toEqual({ x: 100, y: 100 })
  })
})
