import type { Terminal } from '@xterm/xterm'
import type { AgentKind } from '../../shared/types'
import { formatDroppedPaths } from './dropPaths'
import { rendererPlatform, type DesktopPlatform } from '../platform'

/** Claude Code on Windows reads an image from the system clipboard when it receives Alt+V (ESC v). */
export const CLAUDE_PASTE_IMAGE_KEYS = '\x1bv'

/** D123: Claude Code on macOS/Linux reads the clipboard image on Ctrl+V instead. */
export const CLAUDE_PASTE_IMAGE_KEYS_POSIX = '\x16'

/** OpenCode reads an image from the system clipboard on Ctrl+V (it ignores Alt+V). */
export const OPENCODE_PASTE_IMAGE_KEYS = '\x16'

/** The keys that make the session's agent attach the clipboard image (D81: Cursor uses Claude's keys). */
export function pasteImageKeysFor(agent: AgentKind | undefined, platform: DesktopPlatform = rendererPlatform()): string {
  if (agent === 'opencode') return OPENCODE_PASTE_IMAGE_KEYS
  return platform === 'win32' ? CLAUDE_PASTE_IMAGE_KEYS : CLAUDE_PASTE_IMAGE_KEYS_POSIX
}

/** True when the clipboard holds an image and no text (the case where a plain paste would do nothing). */
export async function clipboardHasImageOnly(): Promise<boolean> {
  try {
    const items = await navigator.clipboard.read()
    const types = items.flatMap((item) => [...item.types])
    return types.some((t) => t.startsWith('image/')) && !types.includes('text/plain')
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
