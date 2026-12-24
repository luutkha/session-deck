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
