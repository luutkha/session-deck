import { describe, expect, it } from 'vitest'
import { asSessionIdList, createPtyRouting } from './ptyRouting'

describe('pty output routing (D123 Wave 5 M6)', () => {
  it('a window that never subscribed gets everything; a subscribed one only its sessions', () => {
    const r = createPtyRouting()
    expect(r.wants(1, 'a')).toBe(true)
    r.subscribe(1, ['a', 'b'])
    expect(r.wants(1, 'a')).toBe(true)
    expect(r.wants(1, 'c')).toBe(false)
    expect(r.wants(2, 'c')).toBe(true)
    r.subscribe(1, [])
    expect(r.wants(1, 'a')).toBe(false)
    r.forget(1)
    expect(r.wants(1, 'a')).toBe(true)
  })

  it('validates the payload', () => {
    expect(asSessionIdList(['a'])).toEqual(['a'])
    expect(() => asSessionIdList('a')).toThrow()
    expect(() => asSessionIdList([1])).toThrow()
    expect(() => asSessionIdList(Array.from({ length: 501 }, () => 'x'))).toThrow()
  })
})
