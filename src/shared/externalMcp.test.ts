import { describe, expect, it } from 'vitest'
import {
  allowsEveryTool,
  claudeCodeMcpCommand,
  controlMcpUrl,
  externalToolsFor,
  isMcpAllowedTools,
  isMcpPort,
  isMcpToken,
  MCP_DEFAULT_PORT,
  MCP_READ_ONLY_TOOLS,
  MCP_TOOL_GROUPS,
  mcpClientConfigText,
  mcpToolGroup
} from './externalMcp'

describe('external MCP helpers (D147)', () => {
  it('builds loopback URLs and client snippets with the outside token', () => {
    expect(MCP_DEFAULT_PORT).toBe(47321)
    expect(controlMcpUrl(47321)).toBe('http://127.0.0.1:47321/mcp')
    expect(claudeCodeMcpCommand('http://127.0.0.1:47321/mcp', 'tok')).toBe(
      'claude mcp add --transport http sessiondeck http://127.0.0.1:47321/mcp --header "Authorization: Bearer tok" --scope user'
    )
    expect(JSON.parse(mcpClientConfigText('http://127.0.0.1:47321/mcp', 'tok'))).toEqual({
      mcpServers: {
        sessiondeck: {
          type: 'http',
          url: 'http://127.0.0.1:47321/mcp',
          headers: { Authorization: 'Bearer tok' }
        }
      }
    })
  })

  it('checks tokens, ports and tool names', () => {
    expect(isMcpToken('a'.repeat(64))).toBe(true)
    expect(isMcpToken('A'.repeat(64))).toBe(false)
    expect(isMcpToken('a'.repeat(63))).toBe(false)
    expect(isMcpPort(1024)).toBe(true)
    expect(isMcpPort(65535)).toBe(true)
    expect(isMcpPort(80)).toBe(false)
    expect(isMcpPort(70000)).toBe(false)
    expect(isMcpPort(47321.5)).toBe(false)
    expect(isMcpPort('47321')).toBe(false)
    expect(isMcpAllowedTools(['create_session', 'office_get_state'])).toBe(true)
    expect(isMcpAllowedTools(['Bad-Name'])).toBe(false)
    expect(isMcpAllowedTools('nope')).toBe(false)
  })

  it('filters served tools for the outside token (allow-all, subset, none)', () => {
    const served = [{ name: 'list_sessions' }, { name: 'create_session' }, { name: 'office_get_state' }]
    expect(externalToolsFor(served, { allowAll: true, allowedTools: [] })).toBe(served)
    expect(
      externalToolsFor(served, { allowAll: false, allowedTools: ['list_sessions', 'office_get_state'] }).map((tool) => tool.name)
    ).toEqual(['list_sessions', 'office_get_state'])
    expect(externalToolsFor(served, { allowAll: false, allowedTools: [] })).toEqual([])
  })

  it('groups tools and keeps the read-only preset to inspect tools', () => {
    expect(mcpToolGroup('create_session')).toBe('app')
    expect(mcpToolGroup('office_submit_task')).toBe('office')
    expect(mcpToolGroup('plan_create')).toBe('plans')
    expect(mcpToolGroup('schedule_list')).toBe('schedules')
    expect(MCP_TOOL_GROUPS.map((group) => group.id)).toEqual(['app', 'office', 'plans', 'schedules'])
    expect(MCP_READ_ONLY_TOOLS).toContain('list_sessions')
    expect(MCP_READ_ONLY_TOOLS).toContain('schedule_list')
    expect(MCP_READ_ONLY_TOOLS).not.toContain('create_session')
    expect(allowsEveryTool([{ name: 'a' }, { name: 'b' }], ['a', 'b'])).toBe(true)
    expect(allowsEveryTool([{ name: 'a' }, { name: 'b' }], ['a'])).toBe(false)
    expect(allowsEveryTool([], [])).toBe(false)
  })
})
