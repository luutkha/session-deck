import { describe, expect, it, vi } from 'vitest'
import {
  applyInterfaceZoom,
  DEFAULT_INTERFACE_ZOOM,
  INTERFACE_ZOOM_KEY,
  parseInterfaceZoom,
  readInterfaceZoom,
  subscribeInterfaceZoom,
  writeInterfaceZoom,
  type ZoomStorage
} from './interfaceZoom'

function memory(initial: string | null = null): ZoomStorage & { value: string | null } {
  const box = {
    value: initial,
    getItem: (key: string): string | null => { expect(key).toBe(INTERFACE_ZOOM_KEY); return box.value },
    setItem: (key: string, next: string): void => { expect(key).toBe(INTERFACE_ZOOM_KEY); box.value = next }
  }
  return box
}

describe('interface size (D123 #33)', () => {
  it('accepts only the offered sizes; anything else is 100 %', () => {
    expect(DEFAULT_INTERFACE_ZOOM).toBe(100)
    expect(parseInterfaceZoom('125')).toBe(125)
    expect(parseInterfaceZoom('80')).toBe(80)
    expect(parseInterfaceZoom('133')).toBe(100)
    expect(parseInterfaceZoom(null)).toBe(100)
    expect(parseInterfaceZoom('big')).toBe(100)
  })

  it('reads and writes through storage, and a broken storage means 100 %', () => {
    const store = memory()
    writeInterfaceZoom(110, store)
    expect(store.value).toBe('110')
    expect(readInterfaceZoom(store)).toBe(110)
    const broken: ZoomStorage = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } }
    expect(readInterfaceZoom(broken)).toBe(100)
    expect(() => writeInterfaceZoom(125, broken)).not.toThrow()
  })

  it('tells subscribers about a local change', () => {
    const seen: number[] = []
    const stop = subscribeInterfaceZoom((p) => seen.push(p))
    writeInterfaceZoom(150, memory())
    stop()
    writeInterfaceZoom(90, memory())
    expect(seen).toEqual([150])
  })

  it('applies the size as a zoom factor through the bridge, and ignores a missing bridge', () => {
    const setInterfaceZoom = vi.fn()
    applyInterfaceZoom(125, { setInterfaceZoom })
    expect(setInterfaceZoom).toHaveBeenCalledWith(1.25)
    applyInterfaceZoom(999, { setInterfaceZoom })
    expect(setInterfaceZoom).toHaveBeenLastCalledWith(1)
    expect(() => applyInterfaceZoom(110, undefined)).not.toThrow()
    expect(() => applyInterfaceZoom(110, {})).not.toThrow()
  })
})
