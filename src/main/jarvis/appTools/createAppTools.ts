// The app-wide Jarvis tools (D55) in the order the MCP list shows them: the settings, the prompt queue and the
// checklist, the groups, the statuses and the presets, the bulk actions, the attention list, the usage and the quota
// autopilot, the cost report, the Code extras and the workers. The order of the tools is a contract (the MCP tool
// list and the outside-agent endpoint show it), so every group keeps its place here.
import type { McpTool } from '../mcpProtocol'
import type { JarvisToolDeps } from '../jarvisTools'
import type { ToolContext } from './context'
import { attentionTools } from './attentionTools'
import { bulkTools } from './bulkTools'
import { codeExtrasTools } from './codeExtrasTools'
import { organizeTools } from './organizeTools'
import { quotaTools } from './quotaTools'
import { queueTools } from './queueTools'
import { settingsTools } from './settingsTools'
import { workersTools } from './workersTools'

export function createAppTools(deps: JarvisToolDeps, ctx: ToolContext): McpTool[] {
  return [
    ...settingsTools(deps, ctx),
    ...queueTools(deps, ctx),
    ...organizeTools(deps, ctx),
    ...bulkTools(deps, ctx),
    ...attentionTools(deps),
    ...quotaTools(deps, ctx),
    ...codeExtrasTools(deps, ctx),
    ...workersTools(deps)
  ]
}
