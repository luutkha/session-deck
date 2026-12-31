// The Jarvis tools that report the plan usage and what happened while the user was away (D53/D54).
import type { UsageWindow } from '../../../shared/types'
import type { McpTool } from '../mcpProtocol'
import { clip, schema } from '../toolArgs'
import type { JarvisToolContext } from './context'
import { durationText, minutesAgo } from './shared'

export function usageTools(ctx: JarvisToolContext): McpTool[] {
  const { deps } = ctx
  return [
    {
      name: 'get_usage',
      description: 'Plan usage: the Claude 5-hour and weekly limits (% used, when they reset), OpenCode Go if used, the cost of all sessions today, and the model/context of running sessions.',
      inputSchema: schema({}),
      run: async () => {
        const usage = deps.usage()
        const now = deps.now()
        const windowText = (label: string, w: UsageWindow | null | undefined): string | null => {
          if (w === null || w === undefined) return null
          const reset = w.resetsAt === null ? '' : `, resets in ${durationText(w.resetsAt * 1000 - now)}`
          return `${label} ${Math.round(w.usedPercentage)}% used${reset}`
        }
        const lines: string[] = []
        const accounts = usage.accounts ?? (usage.account !== null ? [usage.account] : [])
        for (const account of accounts) {
          const name = account.provider === 'opencode-go' ? 'OpenCode Go' : 'Claude plan'
          const parts = [windowText('5-hour', account.fiveHour), windowText('weekly', account.sevenDay), windowText('monthly', account.monthly)].filter((x): x is string => x !== null)
          lines.push(`- ${name}: ${parts.join(' · ') || 'no data'} (updated ${minutesAgo(now, account.updatedAt)})`)
        }
        if (accounts.length === 0) lines.push('- No plan usage yet: it arrives with the next Claude turn (or a manual refresh in the status bar).')
        const midnight = new Date(now).setHours(0, 0, 0, 0)
        const today = deps.allTurns().filter((t) => t.startedAt >= midnight && t.costUsd !== null).reduce((sum, t) => sum + (t.costUsd ?? 0), 0)
        lines.push(`- Cost of all sessions today: $${today.toFixed(2)}`)
        const names = new Map(deps.getData().sessions.map((s) => [s.id, s.name]))
        const running = usage.sessions.filter((u) => names.has(u.sessionId) && deps.getRuntime(u.sessionId)?.run === 'running')
        for (const u of running.slice(0, 15)) {
          const ctx = u.contextPercent === null ? '' : ` · context ${Math.round(u.contextPercent)}%`
          const cost = u.costUsd === null ? '' : ` · $${u.costUsd.toFixed(2)} this session`
          lines.push(`  - "${names.get(u.sessionId)}": ${u.model ?? 'model unknown'}${ctx}${cost}`)
        }
        return lines.join('\n')
      }
    },
    {
      name: 'get_away_summary',
      description: 'What happened while the user was away last time (the "While you were away" summary): finished turns, sessions that need the user, slept, hit the limit, cost.',
      inputSchema: schema({}),
      run: async () => {
        const away = deps.lastAway()
        if (away === null) return 'No away summary yet in this run (it is made when the user comes back after being away).'
        const now = deps.now()
        const lines = away.sessions.map((s) => {
          const parts = [s.finished > 0 ? `${s.finished} turn(s) finished` : null, s.needsYou ? 'NEEDS THE USER' : null, s.slept ? 'slept' : null, s.hitLimit ? 'hit the usage limit' : null, s.costUsd !== null ? `$${s.costUsd.toFixed(2)}` : null].filter((x): x is string => x !== null)
          return `- "${s.name}": ${parts.join(' · ')}${s.lastPrompt ? ` · last prompt "${clip(s.lastPrompt, 80)}"` : ''}`
        })
        const t = away.totals
        return [
          `Away from ${minutesAgo(now, away.since)} until ${minutesAgo(now, away.until)}: ${t.finished} finished, ${t.needsYou} need the user, ${t.slept} slept, ${t.hitLimit} hit the limit, $${t.costUsd.toFixed(2)}.`,
          ...(lines.length > 0 ? lines : ['(nothing happened)'])
        ].join('\n')
      }
    },
    {
      name: 'morning_brief',
      description: 'D151: the morning brief of the last 24 hours, from local data (no model call): sessions that finished turns, stopped (usage limit or the program exited), need the user now, queued prompts, asleep, and the known cost. Use it when the user asks what happened, what is left, or for a summary of the day.',
      inputSchema: schema({}),
      run: async () => (deps.morningBrief === undefined ? 'The morning brief is not available here.' : deps.morningBrief())
    }
  ]
}
