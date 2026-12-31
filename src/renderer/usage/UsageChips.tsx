import { Fragment, type ReactElement, useState } from 'react'
import type { Id, SessionUsage, UsageProvider, UsageState, UsageWindow } from '../../shared/types'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import {
  accountsForDisplay,
  describeWindow,
  formatAgo,
  formatContext,
  formatCost,
  formatPercent,
  isStale,
  providerLabel,
  providerOf,
  sessionUsageFor,
  usageLevel,
  type UsageLevel
} from './usageLogic'
import { PACE_WONT_HIT } from './usagePace'
import { UsageRefreshButton } from './UsageRefreshButton'
import { UsageConsentDialog } from './UsageConsentDialog'
import { UsageRosterPanel } from './UsageRosterPanel'
import { QuotaHeldChip } from './QuotaHeldChip'
import { isHeldVisible } from './quotaHeldLogic'
import { useQuotaAutopilot } from './useQuotaAutopilot'

export interface UsageChipsProps {
  readonly state: UsageState
  readonly activeSessionId: Id | null
  readonly stale: boolean
  readonly now: number
  /** Manual refresh trigger. When absent, no refresh button renders (unchanged legacy behavior). */
  readonly onRefresh?: () => void
  readonly refreshing?: boolean
  readonly refreshError?: string | null
  /** Consent pieces; when absent the refresh button skips the consent gate. */
  readonly consented?: boolean
  readonly grantConsent?: () => void
  /** Burn-rate hints per window. When absent, no pace text renders. */
  readonly pace?: { readonly fiveHour: string; readonly sevenDay: string }
  /** Show the OpenCode Go group (settings toggle). Absent = shown. */
  readonly showOpencodeGo?: boolean
  /** Show the Codex / Cursor / Kimi / Grok groups. Absent = shown. */
  readonly showAgentUsage?: boolean
  /** Opens Settings > Quota from the roster footer (D134). */
  readonly onOpenQuotaSettings?: () => void
}

/** Agent-provider groups hidden by showAgentUsage; Claude and Go have their own rules. */
const AGENT_USAGE_PROVIDERS: readonly UsageProvider[] = ['codex', 'cursor', 'kimi', 'grok']

// D142: plain words for a new user (was "Usage: waiting for a turn").
const WAITING_LABEL = 'Usage shows after your first reply'
const WAITING_TOOLTIP = 'Claude Code and OpenCode Go report your plan usage at the end of each reply.'

function fillClass(level: UsageLevel): string {
  if (level === 'high') return 'bg-[var(--destructive)]'
  if (level === 'warn') return 'bg-[var(--status-warning)]'
  return 'bg-primary/70'
}

function textClass(level: UsageLevel): string {
  if (level === 'high') return 'text-[var(--destructive)]'
  if (level === 'warn') return 'text-[var(--status-warning)]'
  return ''
}

function widthPercent(percent: number): string {
  const clamped = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0
  return `${String(clamped)}%`
}

function WindowChip(props: {
  readonly label: string
  readonly longLabel: string
  readonly window: UsageWindow
  readonly now: number
  readonly updatedAt: number
  readonly stale: boolean
  readonly pace: string
  readonly showInlinePace: boolean
}): ReactElement {
  const { label, longLabel, window, now, updatedAt, stale, pace, showInlinePace } = props
  const level = usageLevel(window.usedPercentage)
  const sentence = describeWindow(longLabel, window, now, updatedAt)
  const tooltip = stale ? `${sentence} (stale)` : sentence
  const inlinePace =
    showInlinePace && window.usedPercentage >= 30 && pace !== '' && pace !== PACE_WONT_HIT
  return (
    <span
      role="img"
      aria-label={pace === '' ? tooltip : `${tooltip}. ${pace}`}
      className={cn('flex shrink-0 items-center gap-1.5', stale && 'opacity-60')}
    >
      <span className="text-muted-foreground">{label}</span>
      <span className="h-1 w-12 overflow-hidden rounded-full bg-muted">
        <span
          className={cn('block h-full rounded-full', fillClass(level))}
          style={{ width: widthPercent(window.usedPercentage) }}
        />
      </span>
      <span className="tabular-nums">{formatPercent(window.usedPercentage)}</span>
      {inlinePace ? (
        <span className="text-muted-foreground/70">{pace}</span>
      ) : null}
    </span>
  )
}

function describeSession(session: SessionUsage, now: number): string {
  const lines: string[] = []
  if (session.model !== null) lines.push(`Model: ${session.model}`)
  if (session.contextPercent !== null) lines.push(`Context: ${formatPercent(session.contextPercent)}`)
  if (session.costUsd !== null) {
    const cost = formatCost(session.costUsd)
    if (cost !== '') lines.push(`Cost: ${cost}`)
  }
  if (session.effort !== null) lines.push(`Effort: ${session.effort}`)
  const ago = formatAgo(now, session.updatedAt)
  if (ago !== '') lines.push(`Updated: ${ago}`)
  return lines.join(' · ')
}

function SessionChip(props: { readonly session: SessionUsage; readonly now: number }): ReactElement | null {
  const { session, now } = props
  const parts: ReactElement[] = []
  if (session.model !== null) {
    parts.push(<span key="model">{session.model}</span>)
  }
  if (session.contextPercent !== null) {
    const ctxText = formatContext(session.contextPercent)
    if (ctxText !== '') {
      const color = session.contextPercent >= 85 ? textClass(usageLevel(session.contextPercent)) : ''
      parts.push(
        <span key="ctx" className={color === '' ? undefined : color}>
          {ctxText}
        </span>
      )
    }
  }
  if (session.costUsd !== null) {
    const cost = formatCost(session.costUsd)
    if (cost !== '') parts.push(<span key="cost">{cost}</span>)
  }
  if (parts.length === 0) return null
  const sentence = describeSession(session, now)
  return (
    <span role="group" aria-label={sentence} className="flex shrink-0 items-center gap-1.5">
      {parts.map((part, index) => (
        <Fragment key={part.key}>
          {index > 0 ? <span aria-hidden="true">·</span> : null}
          {part}
        </Fragment>
      ))}
    </span>
  )
}

function WaitingChip(): ReactElement {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span role="img" aria-label={`${WAITING_LABEL}. ${WAITING_TOOLTIP}`} className="shrink-0">
          {WAITING_LABEL}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6}>
        {WAITING_TOOLTIP}
      </TooltipContent>
    </Tooltip>
  )
}

/** Compact status-bar chips: plan-window usage per provider + active session model/context/cost. */
export function UsageChips(props: UsageChipsProps): ReactElement {
  const {
    state,
    activeSessionId,
    stale,
    now,
    onRefresh,
    refreshing,
    refreshError,
    consented,
    grantConsent,
    pace,
    showOpencodeGo,
    showAgentUsage,
    onOpenQuotaSettings
  } = props
  const accounts = accountsForDisplay(state).filter((account) => {
    const provider = providerOf(account)
    if (!(showOpencodeGo ?? true) && provider === 'opencode-go') return false
    if (!(showAgentUsage ?? true) && AGENT_USAGE_PROVIDERS.includes(provider)) return false
    return true
  })
  const showProviderLabels = accounts.length > 1
  const session = sessionUsageFor(state, activeSessionId)
  const autopilot = useQuotaAutopilot()
  const [rosterOpen, setRosterOpen] = useState(false)
  const [consentOpen, setConsentOpen] = useState(false)

  const requestRefresh = (): void => {
    if (onRefresh === undefined) return
    if (consented === false) {
      setConsentOpen(true)
      return
    }
    onRefresh()
  }

  const handleAllowConsent = (): void => {
    setConsentOpen(false)
    grantConsent?.()
    onRefresh?.()
  }

  const handleOpenQuotaSettings = onOpenQuotaSettings !== undefined
    ? (): void => {
        setRosterOpen(false)
        onOpenQuotaSettings()
      }
    : undefined

  const chips = (
    <div
      data-usage-trigger=""
      data-usage-row=""
      className="flex shrink-0 cursor-pointer items-center gap-3 rounded px-0.5 text-xs text-muted-foreground hover:bg-accent/50"
    >
      {accounts.length === 0 ? (
        <WaitingChip />
      ) : (
        accounts.map((account) => {
          const provider = providerOf(account)
          const label = providerLabel(provider)
          const go = provider === 'opencode-go'
          // Claude's stale flag and pace hint describe Claude's own window; every other provider uses its own data age
          // and shows no pace (the pace text is computed from Claude's numbers).
          const own = provider !== 'claude'
          const accountStale = own ? isStale(account.updatedAt, now) : stale
          return (
            <div
              key={provider}
              role="group"
              aria-label={`${label} plan usage`}
              data-account={provider}
              className="flex shrink-0 items-center gap-2"
            >
              {showProviderLabels ? (
                <span className="text-muted-foreground/80" aria-hidden="true">
                  {label}
                </span>
              ) : null}
              {account.fiveHour !== null ? (
                <WindowChip
                  label="5h"
                  longLabel={go ? '5-hour rolling window' : '5-hour window'}
                  window={account.fiveHour}
                  now={now}
                  updatedAt={account.updatedAt}
                  stale={accountStale}
                  pace={own ? '' : (pace?.fiveHour ?? '')}
                  showInlinePace={!own}
                />
              ) : null}
              {account.sevenDay !== null ? (
                <WindowChip
                  label="Week"
                  longLabel="7-day window"
                  window={account.sevenDay}
                  now={now}
                  updatedAt={account.updatedAt}
                  stale={accountStale}
                  pace={own ? '' : (pace?.sevenDay ?? '')}
                  showInlinePace={false}
                />
              ) : null}
              {account.monthly != null ? (
                <WindowChip
                  label="Month"
                  longLabel="monthly window"
                  window={account.monthly}
                  now={now}
                  updatedAt={account.updatedAt}
                  stale={accountStale}
                  pace=""
                  showInlinePace={false}
                />
              ) : null}
            </div>
          )
        })
      )}
      {session !== null ? <SessionChip session={session} now={now} /> : null}
    </div>
  )

  return (
    <div className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
      <Popover open={rosterOpen} onOpenChange={setRosterOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label="Open usage details"
            className="rounded outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            {chips}
          </button>
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="end"
          sideOffset={8}
          wheelScroll
          className="w-auto border-border/70 p-0"
        >
          <UsageRosterPanel
            accounts={accounts}
            session={session}
            now={now}
            stale={stale}
            refreshing={refreshing ?? false}
            refreshError={refreshError ?? null}
            pace={pace}
            onRefresh={onRefresh !== undefined ? requestRefresh : undefined}
            onOpenQuotaSettings={handleOpenQuotaSettings}
          />
        </PopoverContent>
      </Popover>
      {isHeldVisible(autopilot) ? <QuotaHeldChip state={autopilot} /> : null}
      {onRefresh !== undefined ? (
        <UsageRefreshButton
          onRefresh={onRefresh}
          refreshing={refreshing ?? false}
          refreshError={refreshError ?? null}
          consented={consented}
          grantConsent={grantConsent}
        />
      ) : null}
      {consentOpen ? (
        <UsageConsentDialog onAllow={handleAllowConsent} onCancel={(): void => setConsentOpen(false)} />
      ) : null}
    </div>
  )
}
