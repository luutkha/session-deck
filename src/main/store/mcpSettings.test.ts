import { describe, expect, it } from 'vitest'
import type { StoreData } from '../../shared/types'
import { DEFAULT_APP_SETTINGS, resolveSettings } from '../../shared/types'
import { MCP_DEFAULT_PORT } from '../../shared/externalMcp'
import { emptyStore } from './reducers'
import { parseStoredSettings, settingsProblem, updateSettings } from './settings'

function baseData(): StoreData {
  return emptyStore()
}

describe('mcp settings (D147)', () => {
  it('defaults: port 47321, every action allowed', () => {
    expect(DEFAULT_APP_SETTINGS.mcp).toEqual({ port: MCP_DEFAULT_PORT, allowAll: true, allowedTools: [] })
    expect(resolveSettings(undefined).mcp).toEqual(DEFAULT_APP_SETTINGS.mcp)
  })

  it('updates the port, allowAll and the allowed list, merging with the stored section', () => {
    const a = updateSettings(baseData(), { mcp: { port: 48000 } })
    expect(resolveSettings(a.settings).mcp).toEqual({ port: 48000, allowAll: true, allowedTools: [] })
    const b = updateSettings(a, { mcp: { allowAll: false, allowedTools: ['list_sessions', 'create_session'] } })
    expect(resolveSettings(b.settings).mcp).toEqual({
      port: 48000,
      allowAll: false,
      allowedTools: ['list_sessions', 'create_session']
    })
    const c = updateSettings(b, { mcp: { allowAll: true } })
    expect(resolveSettings(c.settings).mcp.allowAll).toBe(true)
    expect(resolveSettings(c.settings).mcp.port).toBe(48000)
  })

  it('refuses out-of-range ports, bad tool names and too many tools', () => {
    for (const port of [80, 0, 70000, 47321.5]) {
      expect(() => updateSettings(baseData(), { mcp: { port } })).toThrow('Invalid settings: mcp.port')
    }
    expect(() => updateSettings(baseData(), { mcp: { allowedTools: ['Bad Name'] } })).toThrow(
      'Invalid settings: mcp.allowedTools'
    )
    const many = Array.from({ length: 301 }, (_, index) => `tool_${index}`)
    expect(() => updateSettings(baseData(), { mcp: { allowedTools: many } })).toThrow(
      'Invalid settings: mcp.allowedTools'
    )
    expect(settingsProblem({ ...DEFAULT_APP_SETTINGS, mcp: { ...DEFAULT_APP_SETTINGS.mcp, port: 80 } })).toBe(
      'mcp.port must be a whole number from 1024 to 65535'
    )
  })

  it('keeps a stored mcp section and fills a missing one with defaults', () => {
    const stored = {
      ...DEFAULT_APP_SETTINGS,
      mcp: { port: 49000, allowAll: false, allowedTools: ['list_sessions'] }
    }
    const parsed = parseStoredSettings(stored, baseData().statuses)
    expect(parsed?.mcp).toEqual({ port: 49000, allowAll: false, allowedTools: ['list_sessions'] })
    const without: Record<string, unknown> = { ...DEFAULT_APP_SETTINGS }
    delete without['mcp']
    const filled = parseStoredSettings(without, baseData().statuses)
    expect(filled?.mcp).toEqual(DEFAULT_APP_SETTINGS.mcp)
  })
})
