// D147: SessionDeck's MCP endpoint is always on while the app runs, so an agent outside the app (Claude Code,
// OpenCode, Cursor, any MCP client) can control SessionDeck. Outside agents use their own token; Settings > MCP
// chooses the port and which actions (tools) that token may use. Pure helpers shared by main and the renderer.

export const MCP_ENDPOINT_PATH = '/mcp'
/** The port SessionDeck tries first; a busy port falls back to a free one. */
export const MCP_DEFAULT_PORT = 47321
export const MCP_PORT_MIN = 1024
export const MCP_PORT_MAX = 65535
/** Key of the server in client configs (mcp.json, Claude Code, Cursor). */
export const MCP_SERVER_KEY = 'sessiondeck'
/** The outside agents' token file under <userData>/jarvis/. */
export const MCP_TOKEN_FILE = 'mcp-token'
export const MCP_ALLOWED_TOOLS_MAX = 300
export const MCP_TOKEN_RE = /^[0-9a-f]{64}$/
export const MCP_TOOL_NAME_RE = /^[a-z][a-z0-9_]*$/
export const MCP_TOOL_NAME_MAX = 64

/** True for a 64-character lowercase hex token (the outside agents' token file format). */
export function isMcpToken(value: string): boolean {
  return MCP_TOKEN_RE.test(value)
}

/** A whole port number in the range a client can connect to (1024..65535). */
export function isMcpPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= MCP_PORT_MIN && value <= MCP_PORT_MAX
}

export function isMcpToolName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MCP_TOOL_NAME_MAX && MCP_TOOL_NAME_RE.test(value)
}

/** True when a stored allow list has an acceptable shape (list of tool names, capped). */
export function isMcpAllowedTools(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.length <= MCP_ALLOWED_TOOLS_MAX && value.every(isMcpToolName)
}

/** Whether the list holds every distinct tool of the served set (then the allow-all form is used). */
export function allowsEveryTool(served: readonly { readonly name: string }[], allowedTools: readonly string[]): boolean {
  if (served.length === 0) return false
  const allowed = new Set(allowedTools)
  return served.every((tool) => allowed.has(tool.name))
}

export function controlMcpUrl(port: number): string {
  return `http://127.0.0.1:${port}${MCP_ENDPOINT_PATH}`
}

/** Copyable Claude Code command for an outside agent (user scope, so every folder sees it). */
export function claudeCodeMcpCommand(url: string, token: string): string {
  return `claude mcp add --transport http ${MCP_SERVER_KEY} ${url} --header "Authorization: Bearer ${token}" --scope user`
}

/** Copyable mcp.json text for any MCP client (same shape as Jarvis's own mcp.json). */
export function mcpClientConfigText(url: string, token: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        [MCP_SERVER_KEY]: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } }
      }
    },
    null,
    2
  )
}

export interface McpAllowList {
  readonly allowAll: boolean
  readonly allowedTools: readonly string[]
}

/** The tools an outside agent's token may use (the Jarvis token always gets every tool). */
export function externalToolsFor<T extends { readonly name: string }>(
  served: readonly T[],
  settings: McpAllowList
): readonly T[] {
  if (settings.allowAll) return served
  const allowed = new Set(settings.allowedTools)
  return served.filter((tool) => allowed.has(tool.name))
}

export type McpToolGroupId = 'app' | 'office' | 'plans' | 'schedules'

/** Groups the allow-list page shows, in order. */
export const MCP_TOOL_GROUPS: readonly { readonly id: McpToolGroupId; readonly label: string }[] = [
  { id: 'app', label: 'App & sessions' },
  { id: 'office', label: 'Office' },
  { id: 'plans', label: 'Plans' },
  { id: 'schedules', label: 'Schedules' }
]

export function mcpToolGroup(name: string): McpToolGroupId {
  if (name.startsWith('office_')) return 'office'
  if (name.startsWith('plan_')) return 'plans'
  if (name.startsWith('schedule_')) return 'schedules'
  return 'app'
}

/** The "Read-only" preset: tools that only inspect the app and never change it. */
export const MCP_READ_ONLY_TOOLS: readonly string[] = [
  'branch_status',
  'checklist_get',
  'cost_report',
  'file_diff',
  'fleet_digest',
  'get_activity',
  'get_away_summary',
  'get_last_answer',
  'get_screen_state',
  'get_session_notes',
  'get_settings',
  'get_system_info',
  'get_usage',
  'list_repos',
  'list_sessions',
  'list_workers',
  'needs_you',
  'office_get_settings',
  'office_get_state',
  'office_list_questions',
  'office_list_tasks',
  'office_release_notes',
  'plan_status',
  'queue_list',
  'read_conversation',
  'read_screen',
  'schedule_list',
  'search_conversations',
  'worktree_changes'
]
