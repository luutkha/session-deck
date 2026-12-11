import type { AgentKind } from './types'

/** Windows / WSL: Claude Code binds Alt+V for clipboard images. */
export const PASTE_IMAGE_ALT_V = '\x1bv'

/** macOS / Linux Claude, and OpenCode everywhere: Ctrl+V reads the clipboard image. */
export const PASTE_IMAGE_CTRL_V = '\x16'

/**
 * Keys that make the agent attach the OS clipboard image (D81, D126).
 * Claude Code docs: Alt+V on Windows/WSL, Ctrl+V on macOS and Linux. OpenCode always Ctrl+V.
 */
export function pasteImageKeysFor(
  agent: AgentKind | undefined,
  platform: NodeJS.Platform
): string {
  if (agent === 'opencode') {
    return PASTE_IMAGE_CTRL_V
  }
  return platform === 'win32' ? PASTE_IMAGE_ALT_V : PASTE_IMAGE_CTRL_V
}

/** True when the clipboard holds image pixels and no useful plain text. */
export function clipboardLooksLikeImageOnly(hasImage: boolean, text: string): boolean {
  return hasImage && text.trim().length === 0
}
