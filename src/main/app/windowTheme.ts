// D123 (light theme leftover): the native window background before the page paints. The theme is a renderer-local
// preference (D89, localStorage), which main cannot read, so the renderer reports it and main remembers the last one
// in a small file. A new window, and the next start, then open on the right colour instead of a dark flash.
export type WindowTheme = 'dark' | 'light'

export const WINDOW_THEME_FILE = 'window-theme.json'
/** The page background of each theme (orca-theme.css `--background`). */
const BACKGROUND: Record<WindowTheme, string> = { dark: '#0a0a0a', light: '#ffffff' }

let current: WindowTheme = 'dark'

export function isWindowTheme(value: unknown): value is WindowTheme {
  return value === 'dark' || value === 'light'
}

/** The saved file's theme; anything unexpected is dark (the default theme). */
export function parseWindowTheme(text: string): WindowTheme {
  try {
    const parsed: unknown = JSON.parse(text)
    const theme = typeof parsed === 'object' && parsed !== null ? (parsed as { theme?: unknown }).theme : undefined
    return isWindowTheme(theme) ? theme : 'dark'
  } catch {
    return 'dark'
  }
}

export function serializeWindowTheme(theme: WindowTheme): string {
  return JSON.stringify({ version: 1, theme })
}

export function setWindowTheme(theme: WindowTheme): void {
  current = theme
}

export function windowTheme(): WindowTheme {
  return current
}

export function windowBackground(theme: WindowTheme = current): string {
  return BACKGROUND[theme]
}
