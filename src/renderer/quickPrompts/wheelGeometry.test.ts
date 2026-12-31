import { describe, expect, it } from 'vitest'
import { clampCenter, sliceAt, slotOffset, WHEEL_DEAD_ZONE } from './wheelGeometry'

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

  it('keeps the wheel inside the window', () => {
    expect(clampCenter({ x: 5, y: 5 }, 1000, 800, 170)).toEqual({ x: 170, y: 170 })
    expect(clampCenter({ x: 995, y: 795 }, 1000, 800, 170)).toEqual({ x: 830, y: 630 })
    expect(clampCenter({ x: 500, y: 400 }, 1000, 800, 170)).toEqual({ x: 500, y: 400 })
    expect(clampCenter({ x: 10, y: 10 }, 200, 200, 170)).toEqual({ x: 100, y: 100 })
  })
})
