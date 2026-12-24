// D123: which desktop system the renderer runs on, from the user agent (Electron's Chromium names Windows, Macintosh
// or Linux). Used where the UI differs per system (the Shell list, the Jarvis mic button).
export type DesktopPlatform = 'win32' | 'darwin' | 'linux'

export function rendererPlatform(userAgent: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): DesktopPlatform {
  if (/Windows/i.test(userAgent)) return 'win32'
  if (/Macintosh|Mac OS X/i.test(userAgent)) return 'darwin'
  return 'linux'
}

/** D123: voice input exists on Windows (its speech recognizer) and macOS (the bundled helper); Linux has none. */
export function voiceInputLabel(platform: DesktopPlatform): string | null {
  if (platform === 'win32') return 'Talk to Jarvis (Windows speech recognition)'
  if (platform === 'darwin') return 'Talk to Jarvis (macOS speech recognition, on this Mac)'
  return null
}

/** D123: the system's file manager, for "Show in ..." labels: Explorer, Finder, or a plain name on Linux. */
export function fileManagerName(platform: DesktopPlatform = rendererPlatform()): string {
  if (platform === 'win32') return 'Explorer'
  if (platform === 'darwin') return 'Finder'
  return 'file manager'
}

/** "Show in Explorer" on Windows, "Show in Finder" on macOS, "Show in file manager" on Linux. */
export function revealLabel(platform: DesktopPlatform = rendererPlatform()): string {
  return `Show in ${fileManagerName(platform)}`
}

/** "Start SessionDeck when I sign in to Windows" / "...to my Mac" / "...to my computer" (Settings > General). */
export function signInPlaceLabel(platform: DesktopPlatform = rendererPlatform()): string {
  if (platform === 'win32') return 'Windows'
  if (platform === 'darwin') return 'my Mac'
  return 'my computer'
}

/** The example folder in a path field: `C:\\path\\to\\project` on Windows, `~/path/to/project` elsewhere. */
export function exampleProjectPath(platform: DesktopPlatform = rendererPlatform()): string {
  return platform === 'win32' ? 'C:\\path\\to\\project' : '~/path/to/project'
}
