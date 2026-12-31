// Pure formatting for the per-agent quota status list in Settings > Quota. No DOM, no IPC.

import type { AgentUsageStatus, UsageProvider } from '../../shared/types'

const AGENT_LABELS: Readonly<Record<string, string>> = {
  'opencode-go': 'OpenCode Go',
  codex: 'Codex',
  cursor: 'Cursor',
  kimi: 'Kimi',
  grok: 'Grok'
}

/** The short agent name shown before the colon; unknown providers keep their id. */
export function agentLabel(provider: UsageProvider): string {
  return AGENT_LABELS[provider] ?? provider
}

/** How long until the next try: "45 s", "3 min", "2 h", "2 h 5 min" (rounded up). */
function formatDuration(remainingMs: number): string {
  const seconds = Math.max(0, Math.ceil(remainingMs / 1000))
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.ceil(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}

/** The one-line reason under the switch: why this agent's quota bar is (not) showing. */
export function describeAgentStatus(status: AgentUsageStatus, nowMs: number): string {
  switch (status.kind) {
    case 'ok':
      return 'usage shown'
    case 'not-signed-in':
      return 'not signed in on this computer, so no bar'
    case 'no-plan':
      return status.provider === 'opencode-go'
        ? 'signed in, but this account has no OpenCode Go plan, so no bar'
        : 'signed in, but this account has no plan with a quota here, so no bar'
    case 'unauthorized':
      return 'sign-in expired, open a new session after signing in again'
    case 'rate-limited':
      return status.retryAt === null || status.retryAt <= nowMs
        ? 'rate limited, trying again soon'
        : `rate limited, trying again in ${formatDuration(status.retryAt - nowMs)}`
    case 'unavailable':
      return status.retryAt === null || status.retryAt <= nowMs
        ? 'could not reach the service, retrying soon'
        : `could not reach the service, retrying in ${formatDuration(status.retryAt - nowMs)}`
  }
}

/** One line per polled agent, in the order the main process reported them. */
export function agentStatusLines(
  statuses: readonly AgentUsageStatus[] | undefined,
  nowMs: number
): readonly { readonly provider: string; readonly text: string }[] {
  if (statuses === undefined) return []
  return statuses.map((status) => ({
    provider: status.provider,
    text: `${agentLabel(status.provider)}: ${describeAgentStatus(status, nowMs)}`
  }))
}
