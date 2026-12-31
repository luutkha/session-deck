import { describe, expect, it } from 'vitest'
import { hasPrimaryMod } from './primaryMod'

describe('hasPrimaryMod (D125)', () => {
  it('is true for Ctrl alone or Cmd alone', () => {
    expect(hasPrimaryMod({ ctrlKey: true, metaKey: false })).toBe(true)
    expect(hasPrimaryMod({ ctrlKey: false, metaKey: true })).toBe(true)
  })

  it('is false for neither, both, or with Alt', () => {
    expect(hasPrimaryMod({ ctrlKey: false, metaKey: false })).toBe(false)
    expect(hasPrimaryMod({ ctrlKey: true, metaKey: true })).toBe(false)
    expect(hasPrimaryMod({ ctrlKey: true, metaKey: false, altKey: true })).toBe(false)
    expect(hasPrimaryMod({ ctrlKey: false, metaKey: true, altKey: true })).toBe(false)
  })
})
