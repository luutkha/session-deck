import { describe, expect, it } from 'vitest'
import type { McpSettings, McpToolInfo } from '../../shared/types'
import { MCP_DEFAULT_PORT } from '../../shared/externalMcp'
import {
  allowedNames,
  commitPort,
  filterTools,
  groupTools,
  mcpStatusText,
  MCP_PORT_MESSAGE,
  presetActive,
  presetPatch,
  toggleGroup,
  toggleTool
} from './mcpSettingsLogic'

const TOOLS: readonly McpToolInfo[] = [
  { name: 'create_session', description: 'Creates a session in a folder' },
  { name: 'list_sessions', description: 'Lists sessions' },
  { name: 'office_get_state', description: 'Office state' },
  { name: 'office_submit_task', description: 'Submit a task' },
  { name: 'plan_create', description: 'Create a plan' },
  { name: 'schedule_list', description: 'List schedules' }
]
const ALL: McpSettings = { port: MCP_DEFAULT_PORT, allowAll: true, allowedTools: [] }

describe('MCP settings logic (D147)', () => {
  it('groups tools in the fixed order and skips empty groups', () => {
    const groups = groupTools(TOOLS)
    expect(groups.map((group) => group.id)).toEqual(['app', 'office', 'plans', 'schedules'])
    expect(groups.find((group) => group.id === 'office')?.tools.map((tool) => tool.name)).toEqual([
      'office_get_state',
      'office_submit_task'
    ])
  })

  it('filters by words in the name or description', () => {
    expect(filterTools(TOOLS, 'office task').map((tool) => tool.name)).toEqual(['office_submit_task'])
    expect(filterTools(TOOLS, 'list').map((tool) => tool.name)).toEqual(['list_sessions', 'schedule_list'])
    expect(filterTools(TOOLS, '  ')).toBe(TOOLS)
  })

  it('unchecking a tool writes an explicit list; checking every one back returns to allow-all', () => {
    const off = toggleTool(ALL, TOOLS, 'create_session', false)
    expect(off).toEqual({
      allowAll: false,
      allowedTools: ['list_sessions', 'office_get_state', 'office_submit_task', 'plan_create', 'schedule_list']
    })
    expect(Array.from(allowedNames(off, TOOLS))).not.toContain('create_session')
    expect(toggleTool(off, TOOLS, 'create_session', true)).toEqual({ allowAll: true, allowedTools: [] })
  })

  it('unchecking a group removes all of its tools', () => {
    const off = toggleGroup(ALL, TOOLS, ['office_get_state', 'office_submit_task'], false)
    expect(off.allowAll).toBe(false)
    expect(off.allowedTools).not.toContain('office_get_state')
    expect(off.allowedTools).not.toContain('office_submit_task')
    expect(off.allowedTools).toContain('create_session')
  })

  it('presets: all, read-only (inspect tools only) and none', () => {
    const readOnly = presetPatch(TOOLS, 'readonly')
    expect(readOnly).toEqual({ allowAll: false, allowedTools: ['list_sessions', 'office_get_state', 'schedule_list'] })
    expect(presetPatch(TOOLS, 'none')).toEqual({ allowAll: false, allowedTools: [] })
    expect(presetPatch(TOOLS, 'all')).toEqual({ allowAll: true, allowedTools: [] })
    expect(presetActive(ALL, TOOLS)).toBe('all')
    expect(presetActive(readOnly, TOOLS)).toBe('readonly')
    expect(presetActive({ allowAll: false, allowedTools: [] }, TOOLS)).toBe('none')
    expect(presetActive({ allowAll: false, allowedTools: ['list_sessions'] }, TOOLS)).toBeNull()
  })

  it('validates the port text and describes the server state', () => {
    expect(commitPort(' 48000 ')).toEqual({ port: 48000, error: null })
    for (const bad of ['', 'abc', '80', '70000', '47321.5', '-1']) {
      expect(commitPort(bad)).toEqual({ port: null, error: MCP_PORT_MESSAGE })
    }
    expect(MCP_PORT_MESSAGE).toBe('Enter a whole number from 1024 to 65535.')
    expect(mcpStatusText(null)).toContain('Checking')
    expect(mcpStatusText({ running: false, url: '', configuredPort: 47321, port: 0, portBusy: false })).toContain(
      'Starting'
    )
    expect(
      mcpStatusText({
        running: true,
        url: 'http://127.0.0.1:47321/mcp',
        configuredPort: 47321,
        port: 47321,
        portBusy: false
      })
    ).toBe('Listening on http://127.0.0.1:47321/mcp')
    expect(
      mcpStatusText({
        running: true,
        url: 'http://127.0.0.1:50000/mcp',
        configuredPort: 47321,
        port: 50000,
        portBusy: true
      })
    ).toBe('Port 47321 is busy — listening on 50000 instead.')
  })
})
