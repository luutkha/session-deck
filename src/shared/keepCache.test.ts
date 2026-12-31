import { describe, expect, it } from 'vitest'
import {
  KEEP_CACHE_IDLE_CLAUDE_MIN,
  KEEP_CACHE_IDLE_CLI_MIN,
  KEEP_CACHE_IDLE_CODEX_MIN,
  KEEP_CACHE_IDLE_CURSOR_MIN,
  KEEP_CACHE_IDLE_OPENCODE_MIN,
  canKeepCache,
  keepCacheIdleMinutes
} from './keepCache'

describe('keepCacheIdleMinutes', () => {
  it('uses Claude\'s 55-minute margin by default', () => {
    expect(keepCacheIdleMinutes({})).toBe(KEEP_CACHE_IDLE_CLAUDE_MIN)
    expect(keepCacheIdleMinutes({ agent: 'claude' })).toBe(55)
  })

  it('uses the shorter OpenCode / Cursor / Codex / CLI margins', () => {
    expect(keepCacheIdleMinutes({ agent: 'opencode' })).toBe(KEEP_CACHE_IDLE_OPENCODE_MIN)
    expect(keepCacheIdleMinutes({ agent: 'cursor' })).toBe(KEEP_CACHE_IDLE_CURSOR_MIN)
    expect(keepCacheIdleMinutes({ agent: 'shell', cliAgent: 'codex' })).toBe(KEEP_CACHE_IDLE_CODEX_MIN)
    expect(keepCacheIdleMinutes({ agent: 'shell', cliAgent: 'kimi' })).toBe(KEEP_CACHE_IDLE_CLI_MIN)
  })

  it('returns null for a plain shell with no CLI agent', () => {
    expect(keepCacheIdleMinutes({ agent: 'shell' })).toBeNull()
    expect(keepCacheIdleMinutes({ agent: 'shell', cliAgent: '  ' })).toBeNull()
  })
})

describe('canKeepCache', () => {
  it('is true for agents with a cache TTL and false for plain shell', () => {
    expect(canKeepCache({ agent: 'claude' })).toBe(true)
    expect(canKeepCache({ agent: 'opencode' })).toBe(true)
    expect(canKeepCache({ agent: 'shell', cliAgent: 'codex' })).toBe(true)
    expect(canKeepCache({ agent: 'shell' })).toBe(false)
  })
})
