import { describe, it, expect } from 'vitest'
import type { AgentUsageStatus, AgentUsageStatusKind, UsageProvider } from '../../shared/types'
import { agentLabel, agentStatusLines, describeAgentStatus } from './agentStatusLogic'

const NOW = 1_700_000_000_000
const MINUTE = 60_000

function status(
  provider: UsageProvider,
  kind: AgentUsageStatusKind,
  retryAt: number | null = null
): AgentUsageStatus {
  return { provider, kind, retryAt, updatedAt: NOW }
}

describe('agentLabel', () => {
  it('names the four agents', () => {
    expect(agentLabel('codex')).toBe('Codex')
    expect(agentLabel('cursor')).toBe('Cursor')
    expect(agentLabel('kimi')).toBe('Kimi')
    expect(agentLabel('grok')).toBe('Grok')
  })

  it('falls back to the provider id', () => {
    expect(agentLabel('claude')).toBe('claude')
  })

  it('names OpenCode Go (polled since D140)', () => {
    expect(agentLabel('opencode-go')).toBe('OpenCode Go')
  })
})

describe('describeAgentStatus', () => {
  it('describes ok', () => {
    expect(describeAgentStatus(status('codex', 'ok'), NOW)).toBe('usage shown')
  })

  it('describes no-plan, naming the Go plan for OpenCode Go', () => {
    expect(describeAgentStatus(status('opencode-go', 'no-plan'), NOW)).toBe(
      'signed in, but this account has no OpenCode Go plan, so no bar'
    )
    expect(describeAgentStatus(status('codex', 'no-plan'), NOW)).toBe(
      'signed in, but this account has no plan with a quota here, so no bar'
    )
  })

  it('describes not-signed-in', () => {
    expect(describeAgentStatus(status('cursor', 'not-signed-in'), NOW)).toBe(
      'not signed in on this computer, so no bar'
    )
  })

  it('describes unauthorized', () => {
    expect(describeAgentStatus(status('kimi', 'unauthorized'), NOW)).toBe(
      'sign-in expired, open a new session after signing in again'
    )
  })

  it('describes rate-limited with a countdown', () => {
    expect(describeAgentStatus(status('grok', 'rate-limited', NOW + 45_000), NOW)).toBe(
      'rate limited, trying again in 45 s'
    )
  })

  it('describes unavailable with a countdown', () => {
    expect(describeAgentStatus(status('grok', 'unavailable', NOW + 2 * MINUTE), NOW)).toBe(
      'could not reach the service, retrying in 2 min'
    )
  })

  it('falls back to soon when a retry time is missing or passed', () => {
    expect(describeAgentStatus(status('grok', 'rate-limited', null), NOW)).toBe(
      'rate limited, trying again soon'
    )
    expect(describeAgentStatus(status('grok', 'rate-limited', NOW), NOW)).toBe(
      'rate limited, trying again soon'
    )
    expect(describeAgentStatus(status('grok', 'unavailable', NOW - 1), NOW)).toBe(
      'could not reach the service, retrying soon'
    )
    expect(describeAgentStatus(status('grok', 'unavailable', null), NOW)).toBe(
      'could not reach the service, retrying soon'
    )
  })

  it('formats 59 s', () => {
    expect(describeAgentStatus(status('codex', 'rate-limited', NOW + 59_000), NOW)).toBe(
      'rate limited, trying again in 59 s'
    )
  })

  it('formats 60 s as one minute', () => {
    expect(describeAgentStatus(status('codex', 'rate-limited', NOW + 60_000), NOW)).toBe(
      'rate limited, trying again in 1 min'
    )
  })

  it('formats 61 min as one hour one minute', () => {
    expect(describeAgentStatus(status('codex', 'rate-limited', NOW + 61 * MINUTE), NOW)).toBe(
      'rate limited, trying again in 1 h 1 min'
    )
  })

  it('formats 120 min as two hours', () => {
    expect(describeAgentStatus(status('codex', 'rate-limited', NOW + 120 * MINUTE), NOW)).toBe(
      'rate limited, trying again in 2 h'
    )
  })

  it('formats 125 min as two hours five minutes', () => {
    expect(describeAgentStatus(status('codex', 'rate-limited', NOW + 125 * MINUTE), NOW)).toBe(
      'rate limited, trying again in 2 h 5 min'
    )
  })
})

describe('agentStatusLines', () => {
  it('returns nothing for undefined input', () => {
    expect(agentStatusLines(undefined, NOW)).toEqual([])
  })

  it('keeps the given order and prefixes the agent name', () => {
    expect(
      agentStatusLines(
        [
          status('cursor', 'not-signed-in'),
          status('codex', 'ok'),
          status('grok', 'rate-limited', NOW + 30_000)
        ],
        NOW
      )
    ).toEqual([
      { provider: 'cursor', text: 'Cursor: not signed in on this computer, so no bar' },
      { provider: 'codex', text: 'Codex: usage shown' },
      { provider: 'grok', text: 'Grok: rate limited, trying again in 30 s' }
    ])
  })
})
