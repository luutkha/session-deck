// The Jarvis tools for the sessions that need the user (D55): the "Needs you" list and the read / unread bell.
import type { McpTool } from '../mcpProtocol'
import { resolveSession, targetSessions } from '../targets'
import { clip, optionalBool, schema, SESSION_PROP } from '../toolArgs'
import type { JarvisToolDeps } from '../jarvisTools'

export function attentionTools(deps: JarvisToolDeps): McpTool[] {
  const app = deps.app
  return [
    // ---------- attention (ATT-2/4)
    {
      name: 'needs_you',
      description: 'Lists the sessions that need the user right now (the bell / "Needs you" list): waiting for permission or an answer, finished, bell, or marked unread, with the question when there is one.',
      inputSchema: schema({}),
      run: async () => {
        const data = deps.getData()
        const lines = targetSessions(data).flatMap((s) => {
          const state = deps.getRuntime(s.id)
          if (state?.attention === null || state?.attention === undefined) return []
          const reason = { permission: 'waiting for permission or an answer', idle: 'idle, waiting for input', done: 'finished its turn', bell: 'rang the bell', unread: 'marked unread' }[state.attention]
          return [`- "${s.name}": ${reason}${state.activityMessage ? ` ("${clip(state.activityMessage, 160)}")` : ''}`]
        })
        return lines.length === 0 ? 'Nothing needs the user right now.' : lines.join('\n')
      }
    },
    {
      name: 'set_read',
      description: 'Marks a session read (clears its bell, like opening it) or unread (flags it for the user, silently).',
      inputSchema: schema({ session: SESSION_PROP, read: { type: 'boolean' } }, ['session', 'read']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        const read = optionalBool(args, 'read')
        if (read === undefined) throw new Error('"read" is required.')
        if (read) app.clearAttention(session.id)
        else app.markUnread(session.id)
        deps.log('set_read', `${session.name}: ${read}`)
        return `"${session.name}" is marked ${read ? 'read' : 'unread'}.`
      }
    }
  ]
}
