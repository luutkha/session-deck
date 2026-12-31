/** Primary modifier name for UI hints: Cmd on macOS, Ctrl elsewhere (D125/D127). */
export function primaryModName(platform: NodeJS.Platform = typeof window !== 'undefined' ? window.api.platform : 'win32'): 'Cmd' | 'Ctrl' {
  return platform === 'darwin' ? 'Cmd' : 'Ctrl'
}

/** e.g. modChord('C') → "Cmd+C" on Mac, "Ctrl+C" on Windows. */
export function modChord(rest: string, platform?: NodeJS.Platform): string {
  return `${primaryModName(platform)}+${rest}`
}
