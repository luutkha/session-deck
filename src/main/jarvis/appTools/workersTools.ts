// The Jarvis tools for the OpenCode workers and the Code window (D55): the worker tabs a session started and the
// separate Code window.
import type { McpTool } from '../mcpProtocol'
import { resolveSession } from '../targets'
import { optionalText, schema, text } from '../toolArgs'
import type { JarvisToolDeps } from '../jarvisTools'
import { nameOf } from './shared'

export function workersTools(deps: JarvisToolDeps): McpTool[] {
  const app = deps.app
  return [
    // ---------- workers and windows (WRK, COD-10)
    {
      name: 'list_workers',
      description: 'Lists the OpenCode worker processes started from sessions (shown as read-only tabs): name, model, status, cost, and which session started them. Optionally only those of one session.',
      inputSchema: schema({ session: { type: 'string', description: 'Only this session\'s workers.' } }),
      run: async (args) => {
        const data = deps.getData()
        const ref = optionalText(args, 'session')
        const only = ref === undefined ? undefined : resolveSession(data, ref)
        const list = app.workers().filter((w) => only === undefined || w.ownerSessionIds.includes(only.id))
        if (list.length === 0) return 'No workers.'
        return list.map((w) => `- "${w.name}" (id ${w.id}): ${w.status}${w.status === 'failed' && w.statusDetail ? ` (${w.statusDetail})` : ''}, ${w.model}, $${w.costUsd.toFixed(2)}, from ${w.ownerSessionIds.map((id) => `"${nameOf(data.sessions, id)}"`).join(', ') || '?'}`).join('\n')
      }
    },
    {
      name: 'code_window',
      description: 'Code mode in its own window: pop_out opens (or brings forward) the separate Code window; dock closes it so Code mode is back in the main window.',
      inputSchema: schema({ action: { type: 'string', enum: ['pop_out', 'dock'] } }, ['action']),
      run: async (args) => {
        const action = text(args, 'action')
        const poppedOut = app.windowState().codePoppedOut
        if (action === 'pop_out') {
          app.popOutCode()
          deps.log('code_window', 'pop_out')
          return poppedOut ? 'The Code window is already open; brought it forward.' : 'Code mode now has its own window.'
        }
        if (action === 'dock') {
          if (!poppedOut) return 'The Code window is not open; Code mode is in the main window.'
          app.dockCode()
          deps.log('code_window', 'dock')
          return 'Docked: Code mode is back in the main window.'
        }
        throw new Error('"action" must be pop_out or dock.')
      }
    }
  ]
}
