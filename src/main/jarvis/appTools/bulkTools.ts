// The Jarvis tool that does one action on many sessions at once (D55, NAV-11). It reuses the single-session tools.
import type { Id, Session } from '../../../shared/types'
import type { McpTool } from '../mcpProtocol'
import { resolveGroup, resolveSession, resolveStatus, targetSessions } from '../targets'
import { optionalText, schema, text } from '../toolArgs'
import type { JarvisToolDeps } from '../jarvisTools'
import type { ToolContext } from './context'
import { guardBulk } from '../bulkConfirm'

const BULK_MAX = 100
/** D151 (#21): bulk_action actions in the Yes/No text. */
const BULK_VERBS: Readonly<Record<string, string>> = {
  sleep: 'put to sleep', wake: 'wake', close: 'close', set_status: 'set the status of', move_to_group: 'move',
  keep_awake: 'change keep-awake of', keep_cache: 'change keep-cache of', mark_read: 'mark read', mark_unread: 'mark unread'
}

export function bulkTools(deps: JarvisToolDeps, ctx: ToolContext): McpTool[] {
  /** The sessions a bulk action or selection means. */
  function selectSessions(args: Readonly<Record<string, unknown>>): readonly Session[] {
    const data = deps.getData()
    let picked: readonly Session[]
    if (Array.isArray(args.sessions) && args.sessions.length > 0) {
      picked = args.sessions.map((ref) => resolveSession(data, ref))
    } else {
      const which = optionalText(args, 'which') ?? (args.group !== undefined || args.status !== undefined ? 'open' : undefined)
      if (which === undefined) throw new Error('Say which sessions: "sessions" (names), "group", "status" or "which".')
      picked = targetSessions(data).filter((s) => {
        const state = deps.getRuntime(s.id)
        const closed = s.closedAt !== undefined
        switch (which) {
          case 'all': case 'open': return !closed
          case 'closed': return closed
          case 'running': return !closed && state?.run === 'running' && state.sleeping !== true
          case 'sleeping': return !closed && state?.sleeping === true
          case 'stopped': return !closed && state?.sleeping !== true && state?.run !== 'running'
          case 'needs_you': return !closed && (state?.attention ?? null) !== null
          default: throw new Error('"which" must be all, open, running, sleeping, stopped, needs_you or closed.')
        }
      })
    }
    const groupRef = optionalText(args, 'group')
    if (groupRef !== undefined) {
      const group = resolveGroup(data, groupRef)
      picked = picked.filter((s) => s.groupId === group.id)
    }
    const statusRef = optionalText(args, 'status')
    if (statusRef !== undefined) {
      const status = resolveStatus(data, statusRef)
      picked = picked.filter((s) => s.statusId === status.id)
    }
    return picked
  }

  const SELECT_PROPS = {
    sessions: { type: 'array', items: { type: 'string' }, description: 'Session names or ids. Or use which/group/status.' },
    which: { type: 'string', enum: ['all', 'open', 'running', 'sleeping', 'stopped', 'needs_you', 'closed'], description: 'all/open = every session not closed.' },
    group: { type: 'string', description: 'Only sessions in this group.' },
    status: { type: 'string', description: 'Only sessions with this status.' }
  }

  return [
    // ---------- bulk (NAV-11)
    {
      name: 'bulk_action',
      description:
        'Does one action on many sessions at once: sleep, wake, close, set_status (value = status name or null), move_to_group (value = group name or null), keep_awake (value true/false), keep_cache (value true/false; agent sessions only), mark_read, mark_unread. Choose the sessions by names, or by which (all/running/sleeping/stopped/needs_you/closed), optionally narrowed by group and status. Each session is reported.',
      inputSchema: schema({
        action: {
          type: 'string',
          enum: ['sleep', 'wake', 'close', 'set_status', 'move_to_group', 'keep_awake', 'keep_cache', 'mark_read', 'mark_unread']
        },
        value: { type: ['string', 'boolean', 'null'] },
        ...SELECT_PROPS
      }, ['action']),
      run: async (args) => {
        const action = text(args, 'action')
        const plan: Readonly<Record<string, readonly [string, (id: Id) => Record<string, unknown>]>> = {
          sleep: ['sleep_session', (id) => ({ session: id })],
          wake: ['wake_session', (id) => ({ session: id })],
          close: ['close_session', (id) => ({ session: id })],
          set_status: ['set_status', (id) => ({ session: id, status: args.value ?? null })],
          move_to_group: ['move_to_group', (id) => ({ session: id, group: args.value ?? null })],
          keep_awake: ['set_keep_awake', (id) => ({ session: id, keep_awake: args.value === true || args.value === 'true' })],
          keep_cache: ['set_keep_cache', (id) => ({ session: id, keep_cache: args.value === true || args.value === 'true' })],
          mark_read: ['set_read', (id) => ({ session: id, read: true })],
          mark_unread: ['set_read', (id) => ({ session: id, read: false })]
        }
        const step = plan[action]
        if (step === undefined) throw new Error('Unknown "action".')
        const targets = selectSessions(args)
        if (targets.length === 0) return 'No sessions match; nothing was done.'
        if (targets.length > BULK_MAX) throw new Error(`That is ${targets.length} sessions; at most ${BULK_MAX} at once.`)
        const verb = BULK_VERBS[action] ?? action.replace(/_/g, ' ')
        const refused = await guardBulk(deps.confirm, deps.app.getSettings().jarvis.bulkConfirmOver, verb, 'Go ahead', targets.map((s) => s.name))
        if (refused !== null) return refused
        const tool = ctx.tool(step[0])
        const lines: string[] = []
        for (const s of targets) {
          try {
            lines.push(`- ${await tool.run(step[1](s.id))}`)
          } catch (error) {
            lines.push(`- "${s.name}": FAILED: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
        deps.log('bulk_action', `${action} on ${targets.length} session(s)`)
        return `${action} on ${targets.length} session(s):\n${lines.join('\n')}`
      }
    }
  ]
}
