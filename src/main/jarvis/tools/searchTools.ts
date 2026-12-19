// The Jarvis tool that searches the saved conversations of all sessions (D53).
import type { McpTool } from '../mcpProtocol'
import { schema, text } from '../toolArgs'
import type { JarvisToolContext } from './context'

export function searchTools(ctx: JarvisToolContext): McpTool[] {
  const { deps } = ctx
  return [
    {
      name: 'search_conversations',
      description: "Searches the saved conversations of all sessions (Claude Code transcripts and OpenCode exports) for a text (case-insensitive). Returns matching excerpts with the session they belong to, newest first.",
      inputSchema: schema({ query: { type: 'string', description: '2 to 200 characters.' } }, ['query']),
      run: async (args) => {
        const result = await deps.search(text(args, 'query'))
        const names = new Map(deps.getData().sessions.map((s) => [s.id, s.name]))
        const lines = result.hits.slice(0, 30).map((hit) => `- "${names.get(hit.sessionId) ?? 'removed session'}" · ${hit.role === 'user' ? 'user' : 'Claude'} · ${hit.snippet}`)
        return [`${result.hits.length}${result.truncated ? '+' : ''} match(es) in ${result.searchedSessions} conversation(s).`, ...lines].join('\n')
      }
    }
  ]
}
