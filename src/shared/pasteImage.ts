import type { AgentKind } from './types'

/** Windows / WSL: Claude Code binds Alt+V for clipboard images. */
export const PASTE_IMAGE_ALT_V = '\x1bv'

/** macOS / Linux Claude, and OpenCode everywhere: Ctrl+V reads the clipboard image. */
export const PASTE_IMAGE_CTRL_V = '\x16'

/** How SessionDeck delivers a clipboard image into a session (D126–D129). */
export type ImagePasteMode = 'keys' | 'file'

/**
 * Per-agent image paste mode (D129).
 * - Claude (incl. absent agent = Claude) / OpenCode: clipboard-image keys after PNG rewrite.
 * - Cursor / Shell (incl. extra CLI agents): temp PNG path — no image-key binding.
 */
export function imagePasteModeFor(agent: AgentKind | undefined): ImagePasteMode {
  if (agent === 'cursor' || agent === 'shell') {
    return 'file'
  }
  return 'keys'
}

/**
 * Keys that make Claude/OpenCode attach the OS clipboard image (D81, D126, D128).
 * Claude Code: Alt+V on Windows/WSL, Ctrl+V on macOS/Linux.
 * OpenCode: always Ctrl+V (optional Alt+V in its own keybinds).
 * Cursor/Shell: unused (file mode).
 */
export function pasteImageKeysFor(
  agent: AgentKind | undefined,
  platform: NodeJS.Platform
): string {
  if (agent === 'opencode') {
    return PASTE_IMAGE_CTRL_V
  }
  // Claude (and legacy callers that still ask for keys on other agents).
  return platform === 'win32' ? PASTE_IMAGE_ALT_V : PASTE_IMAGE_CTRL_V
}

/** @deprecated Use imagePasteModeFor(agent) === 'file' (D129). */
export function cursorPrefersImageFilePaste(agent: AgentKind | undefined): boolean {
  return imagePasteModeFor(agent) === 'file'
}

/** True when the clipboard holds image pixels and no useful plain text. */
export function clipboardLooksLikeImageOnly(hasImage: boolean, text: string): boolean {
  return hasImage && text.trim().length === 0
}
