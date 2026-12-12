import type { AccountUsage, AgentUsageStatus, AgentUsageStatusKind, SessionUsage, UsageProvider, UsageState, UsageWindow } from '../../shared/types'
import { USAGE_PROVIDERS } from '../../shared/types'
import { parseStatusLine, type ParsedAccountWindows } from './statusLineParser'
import type { PolledProvider, ProviderWindows, QuotaPolledProvider } from './providers/providerUsageTypes'

export interface UsageServiceDeps {
  readonly now?: () => number
}

export interface UsageService {
  /** Records one statusLine payload for a session. Garbage payloads are ignored. */
  ingest(sessionId: string, payload: unknown): void
  /**
   * Sets account windows from a manual refresh. ALWAYS stamps updatedAt = now and notifies, even when the numbers
   * are identical: an explicit refresh is a freshness signal (clears "stale", lets the UI show it worked).
   */
  ingestAccount(account: ParsedAccountWindows): void
  /**
   * Shows or hides the OpenCode Go bars. Disabling drops the entry at once (the next Go payload is ignored);
   * enabling waits for the next payload. The Claude account is never affected.
   */
  setOpencodeGoEnabled(enabled: boolean): void
  /**
   * Sets (or clears, with null) one polled provider's display bar. Ignored while that provider's switch is off
   * (OpenCode Go: showOpencodeGo; the other four: showAgentUsage). Unlike ingestAccount this deduplicates:
   * unchanged windows leave the entry (and its identity) alone.
   */
  ingestProviderAccount(provider: QuotaPolledProvider, windows: ProviderWindows | null): void
  /**
   * One switch for all four polled providers (default on). Disabling drops their entries at once and ignores
   * later ingests; enabling waits for the next ingest. Claude and OpenCode Go are never affected.
   */
  setAgentUsageEnabled(enabled: boolean): void
  /** Records (or clears, with null) the last poll outcome of one polled provider, for Settings. Ignored while disabled. */
  setAgentStatus(provider: QuotaPolledProvider, status: { readonly kind: AgentUsageStatusKind; readonly retryAt: number | null } | null): void
  /** Drops a session's entry (e.g. when the session is removed). */
  forget(sessionId: string): void
  getState(): UsageState
  /**
   * Calls back only when the state actually changed. The second argument is the session whose entry changed;
   * it is omitted when only account-wide usage changed (so listeners can avoid touching every session).
   * Returns the unsubscribe function.
   */
  onChange(callback: (state: UsageState, sessionId?: string) => void): () => void
}

const EMPTY_STATE: UsageState = { account: null, sessions: [] }

function sameWindow(a: UsageWindow | null, b: UsageWindow | null): boolean {
  if (a === null || b === null) return a === b
  return a.usedPercentage === b.usedPercentage && a.resetsAt === b.resetsAt
}

/** Compares the windows only; updatedAt is bookkeeping, not a change. */
function sameAccountWindows(a: AccountUsage, b: ParsedAccountWindows): boolean {
  return (
    sameWindow(a.fiveHour, b.fiveHour) &&
    sameWindow(a.sevenDay, b.sevenDay) &&
    sameWindow(a.monthly ?? null, b.monthly ?? null)
  )
}

function hasAnyWindow(windows: ParsedAccountWindows): boolean {
  return windows.fiveHour !== null || windows.sevenDay !== null || (windows.monthly ?? null) !== null
}

function toAccount(provider: UsageProvider, windows: ParsedAccountWindows, updatedAt: number): AccountUsage {
  if (provider === 'claude') {
    return { provider, fiveHour: windows.fiveHour, sevenDay: windows.sevenDay, updatedAt }
  }
  // Go and every polled agent have a monthly allowance; Claude deliberately does not (autopilot reads only Claude).
  return { provider, fiveHour: windows.fiveHour, sevenDay: windows.sevenDay, monthly: windows.monthly ?? null, updatedAt }
}

function sameSessionData(a: SessionUsage, b: SessionUsage): boolean {
  return (
    a.model === b.model &&
    a.contextPercent === b.contextPercent &&
    a.costUsd === b.costUsd &&
    a.effort === b.effort
  )
}

function hasSessionData(session: Omit<SessionUsage, 'sessionId'>): boolean {
  return session.model !== null || session.contextPercent !== null || session.costUsd !== null || session.effort !== null
}

function byId(a: SessionUsage, b: SessionUsage): number {
  if (a.sessionId < b.sessionId) return -1
  if (a.sessionId > b.sessionId) return 1
  return 0
}

/** Returns the same list when nothing changed, so callers can compare references. */
function upsertSession(list: readonly SessionUsage[], entry: SessionUsage): readonly SessionUsage[] {
  const previous = list.find((s) => s.sessionId === entry.sessionId)
  if (previous && sameSessionData(previous, entry)) {
    return list
  }
  return [...list.filter((s) => s.sessionId !== entry.sessionId), entry].sort(byId)
}

export function createUsageService(deps: UsageServiceDeps = {}): UsageService {
  const now = deps.now ?? (() => Date.now())
  let state: UsageState = EMPTY_STATE
  let claude: AccountUsage | null = null
  let opencodeGo: AccountUsage | null = null
  const providerAccounts = new Map<PolledProvider, AccountUsage>()
  const agentStatuses = new Map<QuotaPolledProvider, AgentUsageStatus>()
  let goEnabled = true
  let agentUsageEnabled = true
  const subscribers = new Set<(state: UsageState, sessionId?: string) => void>()

  /**
   * Display order comes from USAGE_PROVIDERS, not insertion order: the poller fetches providers whenever a session
   * opens, so arrival order is arbitrary. Providers without data are skipped; undefined keeps the legacy state shape.
   */
  function displayAccounts(): readonly AccountUsage[] | undefined {
    const list: AccountUsage[] = []
    for (const provider of USAGE_PROVIDERS) {
      const account =
        provider === 'claude' ? claude : provider === 'opencode-go' ? opencodeGo : providerAccounts.get(provider) ?? null
      if (account !== null) list.push(account)
    }
    return list.length === 0 ? undefined : list
  }

  function sameStatuses(a: readonly AgentUsageStatus[] | undefined, b: readonly AgentUsageStatus[] | undefined): boolean {
    if (a === b) return true
    if (a === undefined || b === undefined || a.length !== b.length) return false
    return a.every((entry, index) => entry === b[index])
  }

  /** Element-wise identity: entries are only replaced when their windows change. */
  function sameAccounts(a: readonly AccountUsage[] | undefined, b: readonly AccountUsage[] | undefined): boolean {
    if (a === b) return true
    if (a === undefined || b === undefined || a.length !== b.length) return false
    return a.every((entry, index) => entry === b[index])
  }

  function displayStatuses(): readonly AgentUsageStatus[] | undefined {
    const list = USAGE_PROVIDERS.flatMap((provider) => {
      const status = provider === 'claude' ? undefined : agentStatuses.get(provider)
      return status === undefined ? [] : [status]
    })
    return list.length === 0 ? undefined : list
  }

  function commit(sessions: readonly SessionUsage[], changedSessionId?: string): void {
    const candidate = displayAccounts()
    const accounts = sameAccounts(candidate, state.accounts) ? state.accounts : candidate
    const statusCandidate = displayStatuses()
    const statuses = sameStatuses(statusCandidate, state.agentStatus) ? state.agentStatus : statusCandidate
    if (claude === state.account && accounts === state.accounts && statuses === state.agentStatus && sessions === state.sessions) return
    // Only a new session list means a session entry changed; account-only updates name no session.
    const changed = sessions !== state.sessions ? changedSessionId : undefined
    state = {
      account: claude,
      ...(accounts === undefined ? {} : { accounts }),
      ...(statuses === undefined ? {} : { agentStatus: statuses }),
      sessions
    }
    for (const callback of subscribers) {
      callback(state, changed)
    }
  }

  return {
    ingest(sessionId: string, payload: unknown): void {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return

      const timestamp = now()
      const parsed = parseStatusLine(payload, timestamp)
      const windows = parsed.account

      if (windows !== null && hasAnyWindow(windows)) {
        if (parsed.provider === 'opencode-go') {
          if (goEnabled && (opencodeGo === null || !sameAccountWindows(opencodeGo, windows))) {
            opencodeGo = toAccount('opencode-go', windows, timestamp)
          }
        } else if (claude === null || !sameAccountWindows(claude, windows)) {
          claude = toAccount('claude', windows, timestamp)
        }
      }

      const sessions = hasSessionData(parsed.session)
        ? upsertSession(state.sessions, { sessionId, ...parsed.session })
        : state.sessions

      commit(sessions, sessionId)
    },

    ingestAccount(account: ParsedAccountWindows): void {
      const timestamp = now()
      claude = toAccount('claude', account, timestamp)
      commit(state.sessions)
    },

    ingestProviderAccount(provider: QuotaPolledProvider, windows: ProviderWindows | null): void {
      if (provider === 'opencode-go') {
        if (!goEnabled) return
        if (windows === null) {
          if (opencodeGo === null) return
          opencodeGo = null
          commit(state.sessions)
          return
        }
        if (opencodeGo !== null && sameAccountWindows(opencodeGo, windows)) return
        opencodeGo = toAccount('opencode-go', windows, now())
        commit(state.sessions)
        return
      }
      if (!agentUsageEnabled) return
      if (windows === null) {
        // Null means the login is gone. Removing nothing must not notify; removing a bar does.
        if (providerAccounts.delete(provider)) commit(state.sessions)
        return
      }
      const previous = providerAccounts.get(provider)
      if (previous !== undefined && sameAccountWindows(previous, windows)) return
      providerAccounts.set(provider, toAccount(provider, windows, now()))
      commit(state.sessions)
    },

    setOpencodeGoEnabled(enabled: boolean): void {
      if (enabled === goEnabled) return
      goEnabled = enabled
      const hadStatus = agentStatuses.delete('opencode-go')
      if (!enabled && (opencodeGo !== null || hadStatus)) {
        opencodeGo = null
        commit(state.sessions)
      }
    },

    setAgentUsageEnabled(enabled: boolean): void {
      if (enabled === agentUsageEnabled) return
      agentUsageEnabled = enabled
      const fourStatuses = [...agentStatuses.keys()].filter((provider) => provider !== 'opencode-go')
      if (!enabled && (providerAccounts.size > 0 || fourStatuses.length > 0)) {
        // One commit for all four bars; Claude and Go keep their entries and the Go switch stays independent.
        providerAccounts.clear()
        for (const provider of fourStatuses) agentStatuses.delete(provider)
        commit(state.sessions)
      }
    },

    setAgentStatus(provider, status): void {
      if (provider === 'opencode-go' ? !goEnabled : !agentUsageEnabled) return
      const previous = agentStatuses.get(provider)
      if (status === null) {
        if (agentStatuses.delete(provider)) commit(state.sessions)
        return
      }
      if (previous !== undefined && previous.kind === status.kind && previous.retryAt === status.retryAt) return
      agentStatuses.set(provider, { provider, kind: status.kind, retryAt: status.retryAt, updatedAt: now() })
      commit(state.sessions)
    },

    forget(sessionId: string): void {
      if (!state.sessions.some((s) => s.sessionId === sessionId)) return
      commit(state.sessions.filter((s) => s.sessionId !== sessionId), sessionId)
    },

    getState(): UsageState {
      return state
    },

    onChange(callback: (state: UsageState) => void): () => void {
      subscribers.add(callback)
      return () => {
        subscribers.delete(callback)
      }
    }
  }
}
