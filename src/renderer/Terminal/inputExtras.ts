import type { Terminal } from '@xterm/xterm'
import type { AgentKind } from '../../shared/types'
import {
  PASTE_IMAGE_ALT_V,
  PASTE_IMAGE_CTRL_V,
  pasteImageKeysFor as pasteImageKeysForPlatform
} from '../../shared/pasteImage'
import { formatDroppedPaths } from './dropPaths'

/** @deprecated Prefer PASTE_IMAGE_ALT_V — kept for existing imports/tests. */
export const CLAUDE_PASTE_IMAGE_KEYS = PASTE_IMAGE_ALT_V

/** @deprecated Prefer PASTE_IMAGE_CTRL_V. */
export const OPENCODE_PASTE_IMAGE_KEYS = PASTE_IMAGE_CTRL_V

/** The keys that make the session's agent attach the clipboard image (platform-aware, D126). */
export function pasteImageKeysFor(agent: AgentKind | undefined): string {
  return pasteImageKeysForPlatform(agent, window.api.platform)
}

/** True when the listed MIME types are an image paste with no plain text (plain paste would do nothing). */
export function typesHaveImageOnly(types: readonly string[]): boolean {
  return types.some((t) => t.startsWith('image/')) && !types.includes('text/plain')
}

/**
 * Sync check for the native paste event's clipboardData (Cmd+V / Ctrl+V on Mac).
 * Prefer this over navigator.clipboard when a paste event already carries the payload.
 */
export function clipboardDataHasImageOnly(data: DataTransfer | null | undefined): boolean {
  if (data === null || data === undefined) {
    return false
  }
  const fromItems = [...data.items].map((item) => item.type)
  if (fromItems.length > 0) {
    return typesHaveImageOnly(fromItems)
  }
  return typesHaveImageOnly([...data.types])
}

/**
 * True when the clipboard holds an image and no text.
 * Uses Electron's native clipboard first (D126: Mac screenshots are often TIFF that
 * navigator.clipboard.read() misses), then falls back to the web clipboard API.
 */
export async function clipboardHasImageOnly(): Promise<boolean> {
  try {
    if (await window.api.clipboardHasImage()) {
      return true
    }
  } catch {
    // Missing api in a unit environment — try the web path.
  }
  try {
    const items = await navigator.clipboard.read()
    const types = items.flatMap((item) => [...item.types])
    return typesHaveImageOnly(types)
  } catch {
    // Reading is refused without focus or permission; the caller then falls back to a text paste.
    return false
  }
}

function pathsOf(files: FileList): string[] {
  return [...files].map((file) => window.api.pathForFile(file))
}

/** Dropping files onto the pane pastes their absolute paths (Claude Code turns image paths into attachments). */
export function attachFileDrop(element: HTMLElement, term: Terminal): void {
  element.addEventListener('dragover', (event: DragEvent): void => {
    if (event.dataTransfer?.types.includes('Files')) {
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
    }
  })
  element.addEventListener('drop', (event: DragEvent): void => {
    const files = event.dataTransfer?.files
    if (files === undefined || files.length === 0) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const text = formatDroppedPaths(pathsOf(files))
    if (text.length > 0) {
      term.paste(text)
      term.focus()
    }
  })
}
