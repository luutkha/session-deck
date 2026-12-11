import { clipboard, nativeImage } from 'electron'
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clipboardLooksLikeImageOnly } from '../../shared/pasteImage'

/** True when the OS clipboard has image pixels and no non-empty plain text. */
export function clipboardHasImageOnly(): boolean {
  return clipboardLooksLikeImageOnly(!clipboard.readImage().isEmpty(), clipboard.readText())
}

/**
 * Rewrite the clipboard image as PNG (D128).
 * Mac screenshots are often TIFF; Claude converts them, Cursor/OpenCode often do not.
 */
export function prepareClipboardImageAsPng(): boolean {
  try {
    const image = clipboard.readImage()
    if (image.isEmpty()) {
      return false
    }
    const png = nativeImage.createFromBuffer(image.toPNG())
    if (png.isEmpty()) {
      return false
    }
    clipboard.write({ image: png })
    return true
  } catch {
    // Electron clipboard unavailable (unit tests) — caller may still send paste keys.
    return false
  }
}

/**
 * Write the clipboard image to a temp PNG and return its path (D128).
 * Cursor CLI's reliable image path is a file on disk, not always Ctrl+V.
 */
export function clipboardImageToTempPng(): string | null {
  const image = clipboard.readImage()
  if (image.isEmpty()) {
    return null
  }
  const file = join(tmpdir(), `sessiondeck-paste-${randomBytes(8).toString('hex')}.png`)
  try {
    writeFileSync(file, image.toPNG())
  } catch {
    return null
  }
  return file
}
