// The Jarvis tools that talk to a session (D53): sending a prompt, sending it to many sessions and pressing keys.
import type { McpTool } from '../mcpProtocol'
import { resolveSession, targetSessions } from '../targets'
import { clip, optionalBool, optionalText, schema, SESSION_PROP, text } from '../toolArgs'
import { canTypeInto } from '../../queue/promptQueue'
import type { JarvisToolContext } from './context'
import { guardBulk } from '../bulkConfirm'
import { agentOf, isTypeable, KEYS } from './shared'

export function promptTools(ctx: JarvisToolContext): McpTool[] {
  const { deps, sendPrompt } = ctx
  return [
    {
      name: 'send_prompt',
      description: "Sends a prompt to a session. when='auto' (default): starts/wakes the session if needed, types it now when idle, or queues it when a turn is running. 'now': type it even while working. 'queue': add it to the session's prompt queue.",
      inputSchema: schema({
        session: SESSION_PROP,
        text: { type: 'string', description: 'The prompt.' },
        when: { type: 'string', enum: ['auto', 'now', 'queue'] }
      }, ['session', 'text']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        if (agentOf(session) === 'shell' && optionalText(args, 'when') === 'queue') throw new Error('Shell sessions have no prompt queue.')
        const when = optionalText(args, 'when') ?? 'auto'
        if (!['auto', 'now', 'queue'].includes(when)) throw new Error('"when" must be auto, now or queue.')
        deps.log('send_prompt', `"${session.name}": ${clip(String(args.text ?? ''), 80)}`)
        return sendPrompt(session, text(args, 'text'), when)
      }
    },
    {
      name: 'broadcast_prompt',
      description: 'Sends the same prompt to several sessions (same rules as send_prompt when=auto). Give session names/ids, or all_running=true for every running Claude/OpenCode/Cursor session.',
      inputSchema: schema({
        sessions: { type: 'array', items: { type: 'string' }, description: 'Session names or ids.' },
        all_running: { type: 'boolean' },
        text: { type: 'string' }
      }, ['text']),
      run: async (args) => {
        const data = deps.getData()
        const prompt = text(args, 'text')
        const refs = Array.isArray(args.sessions) ? args.sessions : []
        const targets = optionalBool(args, 'all_running') === true
          ? targetSessions(data).filter((s) => agentOf(s) !== 'shell' && canTypeInto(s, deps.getRuntime(s.id)))
          : refs.map((ref) => resolveSession(data, ref))
        if (targets.length === 0) throw new Error('No sessions to send to.')
        const refused = await guardBulk(deps.confirm, deps.app.getSettings().jarvis.bulkConfirmOver, 'send a prompt to', 'Send', targets.map((s) => s.name))
        if (refused !== null) return refused
        deps.log('broadcast_prompt', `${targets.length} session(s): ${clip(prompt, 80)}`)
        const results = await Promise.all(targets.map(async (s) => {
          try {
            return `- ${await sendPrompt(s, prompt, 'auto')}`
          } catch (error) {
            return `- "${s.name}": FAILED: ${error instanceof Error ? error.message : String(error)}`
          }
        }))
        return results.join('\n')
      }
    },
    {
      name: 'press_keys',
      description: 'Presses keys in a session, to answer a menu or question (read_screen first). Keys: enter, esc, tab, shift+tab, up, down, left, right, backspace, space, ctrl+c, ctrl+d, or a single character like "1" or "y".',
      inputSchema: schema({ session: SESSION_PROP, keys: { type: 'array', items: { type: 'string' } } }, ['session', 'keys']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        if (!isTypeable(session, deps.getRuntime(session.id))) throw new Error(`"${session.name}" is not running.`)
        const keys = Array.isArray(args.keys) ? args.keys : []
        if (keys.length === 0 || keys.length > 20) throw new Error('Give 1 to 20 keys.')
        const codes = keys.map((key) => {
          if (typeof key !== 'string') throw new Error('Each key must be text.')
          const code = KEYS[key.toLowerCase()] ?? (Array.from(key).length === 1 ? key : undefined)
          if (code === undefined) throw new Error(`Unknown key "${key}".`)
          return code
        })
        for (const code of codes) {
          deps.controller.writeToPty(session.id, code)
          await deps.sleep(120)
        }
        deps.log('press_keys', `"${session.name}": ${keys.join(' ')}`)
        return `Pressed ${keys.join(', ')} in "${session.name}".`
      }
    }
  ]
}
