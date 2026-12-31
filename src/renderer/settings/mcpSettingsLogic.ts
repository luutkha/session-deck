// D147: pure rules behind Settings > MCP (grouping the tools, the allow-list edits and presets, port text), so the
// page stays thin and the rules are tested without a DOM.
import type { McpSettings, McpToolInfo } from '../../shared/types'
import {
  isMcpPort,
  MCP_PORT_MAX,
  MCP_PORT_MIN,
  MCP_READ_ONLY_TOOLS,
  MCP_TOOL_GROUPS,
  mcpToolGroup,
  type McpToolGroupId
} from '../../shared/externalMcp'

export const MCP_PORT_MESSAGE = `Enter a whole number from ${MCP_PORT_MIN} to ${MCP_PORT_MAX}.`

/** The Settings > MCP checked state: the allow-all form or an explicit list of served tool names. */
export interface AllowPatch {
  readonly allowAll: boolean
  readonly allowedTools: readonly string[]
}

export interface McpToolGroup {
  readonly id: McpToolGroupId
  readonly label: string
  readonly tools: readonly McpToolInfo[]
}

/** The served tools split into the groups the page shows (empty groups are left out). */
export function groupTools(tools: readonly McpToolInfo[]): readonly McpToolGroup[] {
  const groups: McpToolGroup[] = []
  for (const group of MCP_TOOL_GROUPS) {
    const members = tools.filter((tool) => mcpToolGroup(tool.name) === group.id)
    if (members.length > 0) groups.push({ id: group.id, label: group.label, tools: members })
  }
  return groups
}

/** Tools whose name or description contains every word of the search text (case-insensitive). */
export function filterTools(tools: readonly McpToolInfo[], query: string): readonly McpToolInfo[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter((word) => word.length > 0)
  if (words.length === 0) return tools
  return tools.filter((tool) => {
    const text = `${tool.name} ${tool.description}`.toLowerCase()
    return words.every((word) => text.includes(word))
  })
}

/** The tool names an outside agent may currently call (names the endpoint no longer serves are left out). */
export function allowedNames(settings: Pick<McpSettings, 'allowAll' | 'allowedTools'>, tools: readonly McpToolInfo[]): ReadonlySet<string> {
  if (settings.allowAll) return new Set(tools.map((tool) => tool.name))
  const served = new Set(tools.map((tool) => tool.name))
  return new Set(settings.allowedTools.filter((name) => served.has(name)))
}

/** Applies checked names over the current allow list. Every served tool allowed = the allow-all form. */
function withChecked(
  settings: Pick<McpSettings, 'allowAll' | 'allowedTools'>,
  tools: readonly McpToolInfo[],
  names: readonly string[],
  checked: boolean
): AllowPatch {
  const all = tools.map((tool) => tool.name)
  const current = new Set(settings.allowAll ? all : settings.allowedTools.filter((name) => all.includes(name)))
  for (const name of names) {
    if (checked) current.add(name)
    else current.delete(name)
  }
  const allowed = all.filter((name) => current.has(name))
  if (all.length > 0 && allowed.length === all.length) return { allowAll: true, allowedTools: [] }
  return { allowAll: false, allowedTools: allowed }
}

export function toggleTool(
  settings: Pick<McpSettings, 'allowAll' | 'allowedTools'>,
  tools: readonly McpToolInfo[],
  name: string,
  checked: boolean
): AllowPatch {
  return withChecked(settings, tools, [name], checked)
}

export function toggleGroup(
  settings: Pick<McpSettings, 'allowAll' | 'allowedTools'>,
  tools: readonly McpToolInfo[],
  names: readonly string[],
  checked: boolean
): AllowPatch {
  return withChecked(settings, tools, names, checked)
}

export type McpPreset = 'all' | 'readonly' | 'none'

export function presetPatch(tools: readonly McpToolInfo[], preset: McpPreset): AllowPatch {
  if (preset === 'all') return { allowAll: true, allowedTools: [] }
  if (preset === 'none') return { allowAll: false, allowedTools: [] }
  const readOnly = new Set(MCP_READ_ONLY_TOOLS)
  return { allowAll: false, allowedTools: tools.map((tool) => tool.name).filter((name) => readOnly.has(name)) }
}

/** Which preset the current allow list matches exactly, or null for a hand-picked list. */
export function presetActive(settings: Pick<McpSettings, 'allowAll' | 'allowedTools'>, tools: readonly McpToolInfo[]): McpPreset | null {
  if (settings.allowAll) return 'all'
  const allowed = allowedNames(settings, tools)
  if (allowed.size === 0) return 'none'
  const readOnly = presetPatch(tools, 'readonly').allowedTools
  return readOnly.length > 0 && readOnly.length === allowed.size && readOnly.every((name) => allowed.has(name)) ? 'readonly' : null
}

/** Validates the port text; a whole number from MCP_PORT_MIN to MCP_PORT_MAX. */
export function commitPort(text: string): { readonly port: number | null; readonly error: string | null } {
  const trimmed = text.trim()
  if (!/^\d+$/.test(trimmed)) return { port: null, error: MCP_PORT_MESSAGE }
  const port = Number(trimmed)
  if (!isMcpPort(port)) return { port: null, error: MCP_PORT_MESSAGE }
  return { port, error: null }
}

/** One-line state for the page: checking, starting, a busy-port warning, or the live URL. */
export function mcpStatusText(info: { readonly running: boolean; readonly url: string; readonly configuredPort: number; readonly port: number; readonly portBusy: boolean } | null): string {
  if (info === null) return 'Checking the MCP server…'
  if (!info.running) return 'Starting the MCP server…'
  if (info.portBusy) return `Port ${info.configuredPort} is busy — listening on ${info.port} instead.`
  return `Listening on ${info.url}`
}
