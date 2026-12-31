/**
 * D138: macOS `titleBarStyle: 'hiddenInset'` draws the traffic lights over the left of the
 * custom title bar. Leave this much room so the mode switch (and collapsed-sidebar controls)
 * sit clear of close / minimize / zoom.
 */
export const MAC_TRAFFIC_LIGHTS_GUTTER_PX = 78

/** True when the title-bar row must pad left for native traffic lights. */
export function needsTrafficLightsGutter(
  platform: NodeJS.Platform = typeof window !== 'undefined' ? window.api.platform : 'win32'
): boolean {
  return platform === 'darwin'
}
