import { describe, expect, it } from 'vitest'
import {
  PASTE_IMAGE_ALT_V,
  PASTE_IMAGE_CTRL_V,
  clipboardLooksLikeImageOnly,
  pasteImageKeysFor
} from './pasteImage'

describe('pasteImageKeysFor (D81 / D126)', () => {
  it('uses Ctrl+V for OpenCode on every platform', () => {
    expect(pasteImageKeysFor('opencode', 'darwin')).toBe(PASTE_IMAGE_CTRL_V)
    expect(pasteImageKeysFor('opencode', 'win32')).toBe(PASTE_IMAGE_CTRL_V)
  })

  it('uses Alt+V for Claude/Cursor only on Windows', () => {
    expect(pasteImageKeysFor('claude', 'win32')).toBe(PASTE_IMAGE_ALT_V)
    expect(pasteImageKeysFor('cursor', 'win32')).toBe(PASTE_IMAGE_ALT_V)
    expect(pasteImageKeysFor(undefined, 'win32')).toBe(PASTE_IMAGE_ALT_V)
  })

  it('uses Ctrl+V for Claude/Cursor on macOS and Linux (D126)', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      expect(pasteImageKeysFor('claude', platform)).toBe(PASTE_IMAGE_CTRL_V)
      expect(pasteImageKeysFor('cursor', platform)).toBe(PASTE_IMAGE_CTRL_V)
      expect(pasteImageKeysFor('shell', platform)).toBe(PASTE_IMAGE_CTRL_V)
    }
  })
})

describe('clipboardLooksLikeImageOnly', () => {
  it('needs an image and no non-empty text', () => {
    expect(clipboardLooksLikeImageOnly(true, '')).toBe(true)
    expect(clipboardLooksLikeImageOnly(true, '  ')).toBe(true)
    expect(clipboardLooksLikeImageOnly(true, 'hi')).toBe(false)
    expect(clipboardLooksLikeImageOnly(false, '')).toBe(false)
  })
})
