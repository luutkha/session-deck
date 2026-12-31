// Shared contract: plan usage and quota - the account windows, per-session usage and the alerts.
// Split out of the old single-file contract; this file is re-exported by ../types.ts, so every caller keeps
// the same import path.

import type { Id } from './base'



/** One plan window (5 hours or 7 days). */
export interface UsageWindow {
  readonly usedPercentage: number // 0..100
  readonly resetsAt: number | null // epoch SECONDS when the window resets
}


/** Which provider an account row belongs to. Absent on legacy data = 'claude'. */
export type UsageProvider = 'claude' | 'opencode-go' | 'codex' | 'cursor' | 'kimi' | 'grok'


/** Display order of the providers (Claude first); also the only values accepted from caches and payloads. */
export const USAGE_PROVIDERS: readonly UsageProvider[] = ['claude', 'opencode-go', 'codex', 'cursor', 'kimi', 'grok']


/** Account-level plan usage; identical for every session of the same account. */
export interface AccountUsage {
  /** Absent on cached/legacy data, which is always Claude. */
  readonly provider?: UsageProvider
  readonly fiveHour: UsageWindow | null
  readonly sevenDay: UsageWindow | null
  /** A 30-day / monthly allowance (OpenCode Go, Codex, Cursor, Kimi, Grok). Absent/null for Claude. */
  readonly monthly?: UsageWindow | null
  readonly updatedAt: number // epoch ms of the last statusLine update that carried it
}


export interface SessionUsage {
  readonly sessionId: Id
  readonly model: string | null // display name, e.g. "Sonnet 5.5"
  readonly contextPercent: number | null // 0..100, how full the context window is
  readonly costUsd: number | null // cost of this Claude session so far
  readonly effort: string | null // e.g. "medium"
  readonly updatedAt: number
}


/** Why an agent's quota bar is (not) showing (Settings > Quota): the last poll's outcome. */
export type AgentUsageStatusKind = 'ok' | 'not-signed-in' | 'no-plan' | 'unauthorized' | 'rate-limited' | 'unavailable'


export interface AgentUsageStatus {
  readonly provider: UsageProvider
  readonly kind: AgentUsageStatusKind
  /** When the next try is due (rate limit or backoff), epoch ms; null when not waiting for a retry. */
  readonly retryAt: number | null
  readonly updatedAt: number
}


export interface UsageState {
  /** The Claude account. Quota autopilot/toasts read exactly this (D30 stays Claude-only). */
  readonly account: AccountUsage | null
  /** Every provider with data, Claude first, for display only. Absent = legacy single account. */
  readonly accounts?: readonly AccountUsage[]
  /** Last poll outcome of Codex, Cursor, Kimi and Grok while a session of that agent is open. Absent = none polled. */
  readonly agentStatus?: readonly AgentUsageStatus[]
  readonly sessions: readonly SessionUsage[]
}


/** Why a manual usage refresh failed (the message never contains credentials or response bodies). */
export type UsageRefreshErrorKind =
  | 'no-credentials' // no Claude login found on this machine (~/.claude/.credentials.json)
  | 'stale-token' // 401/403: the stored login token expired; any Claude session refreshes it
  | 'rate-limited' // 429: try again later (retryAfterMs when the server said when)
  | 'server' // 5xx
  | 'network' // offline, DNS, timeout
  | 'unavailable' // unexpected answer / no usage windows in it


export interface UsageRefreshError {
  readonly kind: UsageRefreshErrorKind
  readonly message: string
  readonly retryAfterMs: number | null
}


export type UsageRefreshResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: UsageRefreshError }


/** A quota alert shown in-app (toast) and as a desktop notification. */
export interface QuotaAlert {
  readonly window: 'fiveHour' | 'sevenDay'
  readonly kind: 'warn' | 'critical' | 'reset'
  readonly percent: number
  readonly resetsAt: number | null // epoch seconds
  /** Autopilot (D30): what SessionDeck did by itself for this alert. Absent = nothing. */
  readonly autoAction?: 'slept' | 'woke'
  /**
   * Autopilot (D30): on 'critical', the idle sessions that could be slept (autoAction absent) or that were slept
   * (autoAction 'slept'); on 'reset', the sessions waiting to be woken (autoAction absent) or that were woken
   * (autoAction 'woke'). Absent or empty = no session action to offer.
   */
  readonly sessionIds?: readonly Id[]
}


/**
 * D151 (#22): the previous run ended without a clean quit (a crash, a kill, a power loss) while these sessions ran.
 * `restarted` is true when Resume on launch (D50) already started them again; otherwise the notice offers Restore.
 */
export interface CrashReport {
  /** When that run started (ms since epoch). */
  readonly startedAt: number
  readonly sessions: readonly { readonly id: Id; readonly name: string }[]
  readonly restarted: boolean
}

/** Sessions the quota autopilot holds for the next 5-hour reset (persisted in <userData>/quota-autopilot.json). */
export interface QuotaAutopilotState {
  /** Slept at the critical level by the autopilot (button or automatic). */
  readonly sleptForQuota: readonly Id[]
  /** Their turn was cut off by Claude's usage-limit message. */
  readonly stoppedAtLimit: readonly Id[]
  /** Epoch SECONDS of the 5-hour reset being waited for; null = unknown (no usage data yet). */
  readonly resetsAt: number | null
}
