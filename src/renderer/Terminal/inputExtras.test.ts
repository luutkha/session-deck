import { describe, expect, it } from 'vitest'
import {
  CLAUDE_PASTE_IMAGE_KEYS,
  OPENCODE_PASTE_IMAGE_KEYS,
  clipboardDataHasImageOnly,
  typesHaveImageOnly
} from './inputExtras'
import { PASTE_IMAGE_ALT_V, PASTE_IMAGE_CTRL_V, pasteImageKeysFor } from '../../shared/pasteImage'

describe('pasteImageKeysFor (D81 / D126)', () => {
  it('uses Ctrl+V for OpenCode on every platform', () => {
    expect(pasteImageKeysFor('opencode', 'darwin')).toBe(OPENCODE_PASTE_IMAGE_KEYS)
    expect(pasteImageKeysFor('opencode', 'win32')).toBe(PASTE_IMAGE_CTRL_V)
  })

  it('uses Alt+V for Claude only on Windows; Ctrl+V on Mac', () => {
    expect(pasteImageKeysFor('claude', 'win32')).toBe(CLAUDE_PASTE_IMAGE_KEYS)
    expect(pasteImageKeysFor('claude', 'darwin')).toBe(PASTE_IMAGE_CTRL_V)
    expect(pasteImageKeysFor('cursor', 'darwin')).toBe(PASTE_IMAGE_CTRL_V)
    expect(CLAUDE_PASTE_IMAGE_KEYS).toBe(PASTE_IMAGE_ALT_V)
  })
})

describe('typesHaveImageOnly / clipboardDataHasImageOnly (D124)', () => {
  it('is true for an image with no plain text', () => {
    expect(typesHaveImageOnly(['image/png'])).toBe(true)
    expect(typesHaveImageOnly(['image/png', 'text/html'])).toBe(true)
  })

  it('is false when plain text is also present or there is no image', () => {
    expect(typesHaveImageOnly(['image/png', 'text/plain'])).toBe(false)
    expect(typesHaveImageOnly(['text/plain'])).toBe(false)
    expect(typesHaveImageOnly([])).toBe(false)
  })

  it('reads image types from a paste event DataTransfer', () => {
    const data = {
      items: [{ type: 'image/png' }],
      types: ['image/png']
    } as unknown as DataTransfer
    expect(clipboardDataHasImageOnly(data)).toBe(true)
    expect(clipboardDataHasImageOnly(null)).toBe(false)
  })
})
