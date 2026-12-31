import { describe, expect, it } from 'vitest'
import {
  PASTE_IMAGE_ALT_V,
  PASTE_IMAGE_CTRL_V,
  clipboardLooksLikeImageOnly,
  imagePasteModeFor,
  pasteImageKeysFor
} from './pasteImage'

describe('imagePasteModeFor (D129)', () => {
  it('uses keys for Claude (incl. absent = Claude) and OpenCode', () => {
    expect(imagePasteModeFor('claude')).toBe('keys')
    expect(imagePasteModeFor(undefined)).toBe('keys')
    expect(imagePasteModeFor('opencode')).toBe('keys')
  })

  it('uses a file path for Cursor and Shell', () => {
    expect(imagePasteModeFor('cursor')).toBe('file')
    expect(imagePasteModeFor('shell')).toBe('file')
  })
})

describe('pasteImageKeysFor (D81 / D126 / D128)', () => {
  it('uses Ctrl+V for OpenCode on every platform', () => {
    expect(pasteImageKeysFor('opencode', 'darwin')).toBe(PASTE_IMAGE_CTRL_V)
    expect(pasteImageKeysFor('opencode', 'win32')).toBe(PASTE_IMAGE_CTRL_V)
  })

  it('uses Alt+V for Claude only on Windows; Ctrl+V on Mac/Linux', () => {
    expect(pasteImageKeysFor('claude', 'win32')).toBe(PASTE_IMAGE_ALT_V)
    expect(pasteImageKeysFor('claude', 'darwin')).toBe(PASTE_IMAGE_CTRL_V)
    expect(pasteImageKeysFor('claude', 'linux')).toBe(PASTE_IMAGE_CTRL_V)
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
