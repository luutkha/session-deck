import { describe, expect, it } from 'vitest'
import { MAC_TRAFFIC_LIGHTS_GUTTER_PX, needsTrafficLightsGutter } from './titleBarChrome'

describe('needsTrafficLightsGutter', () => {
  it('is only true on darwin', () => {
    expect(needsTrafficLightsGutter('darwin')).toBe(true)
    expect(needsTrafficLightsGutter('win32')).toBe(false)
    expect(needsTrafficLightsGutter('linux')).toBe(false)
  })

  it('keeps a fixed gutter wide enough for the three lights', () => {
    expect(MAC_TRAFFIC_LIGHTS_GUTTER_PX).toBeGreaterThanOrEqual(70)
  })
})
