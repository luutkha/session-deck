import { describe, expect, it } from 'vitest'
import { CLAUDE_PASTE_IMAGE_KEYS, CLAUDE_PASTE_IMAGE_KEYS_POSIX, OPENCODE_PASTE_IMAGE_KEYS, pasteImageKeysFor } from './inputExtras'

describe('pasteImageKeysFor (D81)', () => {
  it('uses OpenCode\'s Ctrl+V keys only for OpenCode', () => {
    expect(pasteImageKeysFor('opencode', 'win32')).toBe(OPENCODE_PASTE_IMAGE_KEYS)
    expect(pasteImageKeysFor('opencode', 'darwin')).toBe(OPENCODE_PASTE_IMAGE_KEYS)
  })

  it('uses Claude\'s Alt+V keys on Windows for Claude, Cursor, Shell and an absent agent', () => {
    for (const agent of ['claude', 'cursor', 'shell', undefined] as const) {
      expect(pasteImageKeysFor(agent, 'win32')).toBe(CLAUDE_PASTE_IMAGE_KEYS)
    }
  })

  it('uses Claude\'s Ctrl+V keys on macOS and Linux (D123)', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      expect(pasteImageKeysFor('claude', platform)).toBe(CLAUDE_PASTE_IMAGE_KEYS_POSIX)
      expect(pasteImageKeysFor(undefined, platform)).toBe('\x16')
    }
  })
})
