import { afterEach, describe, expect, it } from 'vitest'
import { currentSelection, publishSelection, resetSelectionBus } from './selectionBus'

afterEach(() => resetSelectionBus())

describe('selection bus (D156)', () => {
  it('nothing picked = empty; the latest non-empty list wins; clearing one falls back to the other', () => {
    expect(currentSelection()).toEqual([])
    publishSelection('sidebar', ['a', 'b'])
    expect(currentSelection()).toEqual(['a', 'b'])
    publishSelection('hub', ['c', 'd', 'e'])
    expect(currentSelection()).toEqual(['c', 'd', 'e'])
    publishSelection('hub', [])
    expect(currentSelection()).toEqual(['a', 'b'])
    publishSelection('sidebar', [])
    expect(currentSelection()).toEqual([])
  })
})
