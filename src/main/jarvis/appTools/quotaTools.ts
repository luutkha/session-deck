// The Jarvis tools for the plan usage, the quota autopilot and the costs (D55): refreshing the usage, the sessions
// the quota holds and what the last days cost.
import type { Id } from '../../../shared/types'
import type { McpTool } from '../mcpProtocol'
import { optionalBool, optionalInt, schema, text } from '../toolArgs'
import type { JarvisToolDeps } from '../jarvisTools'
import type { ToolContext } from './context'
import { nameOf } from './shared'

const COST_DAYS_DEFAULT = 7
const COST_DAYS_MAX = 90

/** Local calendar day "YYYY-MM-DD" of an epoch ms. */
function dayOf(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function quotaTools(deps: JarvisToolDeps, ctx: ToolContext): McpTool[] {
  const app = deps.app
  const { pushUndo } = ctx
  return [
    // ---------- usage and quota (USE-4, USE-7/8)
    {
      name: 'refresh_usage',
      description: "Refreshes the plan usage now (like the refresh button on the usage bar), then shows it.",
      inputSchema: schema({}),
      run: async () => {
        const result = await app.refreshUsage()
        deps.log('refresh_usage', result.ok ? 'ok' : result.error.kind)
        if (!result.ok) throw new Error(`Usage could not be refreshed: ${result.error.message}`)
        return `Refreshed.\n${await ctx.tool('get_usage').run({})}`
      }
    },
    {
      name: 'quota_autopilot',
      description: 'The quota autopilot (plan limit): status (sessions put to sleep for the quota, sessions cut off by the limit, when the 5-hour window resets), sleep_idle (put idle sessions to sleep now to save quota), wake_held (wake the sessions held for the quota; send_continue types "continue" into the one the limit cut off).',
      inputSchema: schema({ action: { type: 'string', enum: ['status', 'sleep_idle', 'wake_held'] }, send_continue: { type: 'boolean' } }, ['action']),
      run: async (args) => {
        const sessions = deps.getData().sessions
        const names = (ids: readonly Id[]): string => ids.map((id) => `"${nameOf(sessions, id)}"`).join(', ') || '(none)'
        const action = text(args, 'action')
        if (action === 'status') {
          const state = await app.autopilot.state()
          const reset = state.resetsAt === null ? 'unknown' : new Date(state.resetsAt * 1000).toLocaleString()
          return `Held for the quota (asleep): ${names(state.sleptForQuota)}\nCut off by the limit: ${names(state.stoppedAtLimit)}\n5-hour window resets: ${reset}`
        }
        if (action === 'sleep_idle') {
          const slept = await app.autopilot.sleepIdle()
          if (slept.length > 0) pushUndo(`sleep ${slept.length} idle session(s) for the quota (wake them)`, async () => { await app.autopilot.wake(false) })
          deps.log('quota_autopilot', `sleep_idle: ${slept.length}`)
          return slept.length === 0 ? 'No idle session to put to sleep.' : `Put to sleep: ${names(slept)}.`
        }
        if (action === 'wake_held') {
          const woke = await app.autopilot.wake(optionalBool(args, 'send_continue') ?? true)
          deps.log('quota_autopilot', `wake_held: ${woke.length}`)
          return woke.length === 0 ? 'No session was held for the quota.' : `Woke: ${names(woke)}.`
        }
        throw new Error('"action" must be status, sleep_idle or wake_held.')
      }
    },
    {
      name: 'cost_report',
      description: 'Cost over time (like the Costs dialog): spending per day for the last N days (default 7) and the sessions that cost the most in that time. Only turns with a known cost count.',
      inputSchema: schema({ days: { type: 'integer', description: `Default ${COST_DAYS_DEFAULT}, max ${COST_DAYS_MAX}.` } }),
      run: async (args) => {
        const days = optionalInt(args, 'days', COST_DAYS_DEFAULT, COST_DAYS_MAX)
        const now = deps.now()
        const start = new Date(now)
        start.setHours(0, 0, 0, 0)
        const since = start.getTime() - (days - 1) * 86_400_000
        const byDay = new Map<string, number>()
        const bySession = new Map<Id, number>()
        let total = 0
        for (const turn of deps.allTurns()) {
          const at = turn.endedAt ?? turn.startedAt
          if (turn.costUsd === null || at < since) continue
          byDay.set(dayOf(at), (byDay.get(dayOf(at)) ?? 0) + turn.costUsd)
          bySession.set(turn.sessionId, (bySession.get(turn.sessionId) ?? 0) + turn.costUsd)
          total += turn.costUsd
        }
        const sessions = deps.getData().sessions
        const dayLines: string[] = []
        for (let i = days - 1; i >= 0; i -= 1) {
          const key = dayOf(start.getTime() - i * 86_400_000)
          dayLines.push(`${key}: $${(byDay.get(key) ?? 0).toFixed(2)}`)
        }
        const top = [...bySession.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)
          .map(([id, cost]) => `- "${nameOf(sessions, id)}": $${cost.toFixed(2)}`)
        return `Last ${days} day(s): $${total.toFixed(2)} in total.\n${dayLines.join('\n')}\nMost expensive sessions:\n${top.join('\n') || '(no known costs)'}`
      }
    }
  ]
}
