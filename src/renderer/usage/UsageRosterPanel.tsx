import { type ReactElement, useState } from 'react'
import { ChevronRight, RefreshCw } from 'lucide-react'
import type { AccountUsage, SessionUsage, UsageWindow } from '../../shared/types'
import { cn } from '@/lib/utils'
import {
  describeWindow,
  formatPercent,
  providerLabel,
  providerOf,
  usageLevel,
  type UsageLevel
} from './usageLogic'
import {
  compactSummary,
  nextResetAt,
  readUsageRosterMode,
  rosterResetLabel,
  rosterUpdatedLabel,
  windowsOfAccount,
  writeUsageRosterMode,
  type StatusBarUsageMode
} from './usageRosterLogic'

export interface UsageRosterPanelProps {
  readonly accounts: readonly AccountUsage[]
  readonly session: SessionUsage | null
  readonly now: number
  readonly stale: boolean
  readonly refreshing: boolean
  readonly refreshError: string | null
  readonly pace?: { readonly fiveHour: string; readonly sevenDay: string }
  readonly onRefresh?: () => void
  /** Opens Settings > Quota (Orca's "Manage Accounts" / details footers). */
  readonly onOpenQuotaSettings?: () => void
}

function fillClass(level: UsageLevel): string {
  if (level === 'high') return 'bg-[var(--destructive)]'
  if (level === 'warn') return 'bg-[var(--status-warning)]'
  return 'bg-primary/70'
}

function widthPercent(percent: number): string {
  const clamped = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0
  return `${String(clamped)}%`
}

function ModeToggle(props: {
  readonly mode: StatusBarUsageMode
  readonly onChange: (mode: StatusBarUsageMode) => void
}): ReactElement {
  const { mode, onChange } = props
  return (
    <div
      role="group"
      aria-label="Usage footer detail"
      className="grid grid-cols-2 gap-1 px-3.5 pb-2.5"
    >
      {(
        [
          {
            value: 'verbose' as const,
            label: 'Detailed',
            title: 'Full usage with bars, labels, and percentages'
          },
          {
            value: 'compact' as const,
            label: 'Compact',
            title: 'Condensed usage: one summary per provider'
          }
        ] as const
      ).map((option) => (
        <button
          key={option.value}
          type="button"
          title={option.title}
          aria-pressed={mode === option.value}
          className={cn(
            'rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors',
            mode === option.value
              ? 'border-border bg-accent text-foreground'
              : 'border-border/70 text-muted-foreground hover:bg-accent/60 hover:text-foreground'
          )}
          onClick={(): void => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

function WindowChip(props: {
  readonly label: string
  readonly window: UsageWindow
  readonly title: string
}): ReactElement {
  const { label, window, title } = props
  const level = usageLevel(window.usedPercentage)
  return (
    <span
      data-usage-window={label}
      title={title}
      className="flex shrink-0 items-center gap-1.5"
    >
      <span className="text-[10px] text-muted-foreground">{label}</span>
      <span className="h-[5px] w-7 overflow-hidden rounded-full bg-muted">
        <span
          className={cn('block h-full rounded-full', fillClass(level))}
          style={{ width: widthPercent(window.usedPercentage) }}
        />
      </span>
      <span className="text-[11px] font-medium tabular-nums text-foreground">
        {formatPercent(window.usedPercentage)}
      </span>
    </span>
  )
}

function ProviderGlyph(props: { readonly label: string }): ReactElement {
  return (
    <span
      aria-hidden="true"
      className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-secondary text-[10px] font-semibold text-muted-foreground"
    >
      {props.label.slice(0, 1)}
    </span>
  )
}

function ProviderRow(props: {
  readonly account: AccountUsage
  readonly mode: StatusBarUsageMode
  readonly now: number
  readonly stale: boolean
  readonly pace?: { readonly fiveHour: string; readonly sevenDay: string }
}): ReactElement {
  const { account, mode, now, stale, pace } = props
  const provider = providerOf(account)
  const label = providerLabel(provider)
  const windows = windowsOfAccount(account)
  const verbose = mode === 'verbose' && windows.length > 0
  const reset = rosterResetLabel(now, nextResetAt(account))
  const summary = compactSummary(account)
  const updated = rosterUpdatedLabel(now, account.updatedAt)
  const own = provider !== 'claude'
  const fivePace = !own ? (pace?.fiveHour ?? '') : ''
  const weekPace = !own ? (pace?.sevenDay ?? '') : ''

  return (
    <div
      data-usage-provider={provider}
      data-usage-mode={mode}
      className={cn('flex min-w-0 flex-col gap-1 px-3.5 py-2.5', stale && 'opacity-70')}
    >
      <div className="flex items-center gap-2.5">
        <ProviderGlyph label={label} />
        <span className={cn('shrink truncate text-[13px] font-medium text-foreground', verbose ? 'min-w-0' : 'min-w-14')}>
          {label}
        </span>
        {verbose ? (
          reset !== '' ? (
            <span data-usage-reset="" className="ml-auto shrink-0 text-[11px] text-muted-foreground">
              {reset}
            </span>
          ) : null
        ) : (
          <span className="ml-auto flex shrink-0 items-center gap-2">
            {summary !== '' ? (
              <span className="text-right text-[12px] font-medium tabular-nums text-foreground">{summary}</span>
            ) : (
              <span data-usage-not-checked="" className="text-[11px] text-muted-foreground">
                Not checked
              </span>
            )}
            {reset !== '' ? (
              <span data-usage-reset="" className="text-[11px] text-muted-foreground">
                {reset}
              </span>
            ) : null}
          </span>
        )}
      </div>
      {updated !== '' ? (
        <span className="pl-[30px] text-[11px] text-muted-foreground">{updated}</span>
      ) : null}
      {verbose ? (
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 pl-[30px]">
          {windows.map((row) => {
            const longLabel =
              row.key === 'fiveHour'
                ? provider === 'opencode-go'
                  ? '5-hour rolling window'
                  : '5-hour window'
                : row.key === 'sevenDay'
                  ? '7-day window'
                  : 'monthly window'
            const paceHint =
              row.key === 'fiveHour' ? fivePace : row.key === 'sevenDay' ? weekPace : ''
            const title = paceHint === ''
              ? describeWindow(longLabel, row.window, now, account.updatedAt)
              : `${describeWindow(longLabel, row.window, now, account.updatedAt)}. ${paceHint}`
            return (
              <WindowChip
                key={row.key}
                label={row.label}
                window={row.window}
                title={title}
              />
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

function SessionBlock(props: { readonly session: SessionUsage; readonly now: number }): ReactElement | null {
  const { session, now } = props
  const parts: string[] = []
  if (session.model !== null) parts.push(session.model)
  if (session.contextPercent !== null) parts.push(`ctx ${formatPercent(session.contextPercent)}`)
  if (session.costUsd !== null) {
    const usd = session.costUsd
    if (Number.isFinite(usd) && usd >= 0) {
      parts.push(usd > 0 && usd < 0.005 ? '<$0.01' : `$${usd.toFixed(2)}`)
    }
  }
  if (parts.length === 0) return null
  const updated = rosterUpdatedLabel(now, session.updatedAt)
  return (
    <div data-usage-session="" className="border-t border-border/70 px-3.5 py-2.5">
      <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        This session
      </div>
      <div className="mt-1 text-[13px] text-foreground">{parts.join(' · ')}</div>
      {updated !== '' ? (
        <div className="mt-0.5 text-[11px] text-muted-foreground">{updated}</div>
      ) : null}
    </div>
  )
}

/** Orca-style usage roster: provider rows, Detailed/Compact, refresh, Quota settings. */
export function UsageRosterPanel(props: UsageRosterPanelProps): ReactElement {
  const {
    accounts,
    session,
    now,
    stale,
    refreshing,
    refreshError,
    pace,
    onRefresh,
    onOpenQuotaSettings
  } = props
  const [mode, setMode] = useState<StatusBarUsageMode>(() => readUsageRosterMode())

  const setModePersist = (next: StatusBarUsageMode): void => {
    setMode(next)
    writeUsageRosterMode(next)
  }

  return (
    <div data-usage-roster="" className="@container w-[22rem] max-w-[calc(100vw-2rem)] text-xs">
      <div className="flex items-center justify-between gap-2 pb-2 pl-3.5 pr-3 pt-3">
        <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
          <span className="text-[13px] font-semibold text-foreground">Usage</span>
          <span className="truncate text-[11px]">· all agents</span>
          {onRefresh !== undefined ? (
            <button
              type="button"
              data-usage-refresh=""
              aria-label="Refresh rate limits"
              disabled={refreshing}
              className="inline-flex size-5 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
              onClick={(event): void => {
                event.preventDefault()
                onRefresh()
              }}
            >
              <RefreshCw
                size={12}
                className={cn(refreshing && 'motion-safe:animate-spin')}
                aria-hidden="true"
              />
            </button>
          ) : null}
        </div>
      </div>
      <ModeToggle mode={mode} onChange={setModePersist} />
      <div className="border-t border-border/70" />
      {accounts.length === 0 ? (
        <div className="px-3.5 py-3 text-[12px] text-muted-foreground">
          Waiting for a turn — Claude Code and OpenCode Go report usage after a turn.
        </div>
      ) : (
        accounts.map((account) => (
          <ProviderRow
            key={providerOf(account)}
            account={account}
            mode={mode}
            now={now}
            stale={stale && providerOf(account) === 'claude'}
            pace={pace}
          />
        ))
      )}
      {session !== null ? <SessionBlock session={session} now={now} /> : null}
      {refreshError !== null ? (
        <div role="alert" className="border-t border-border/70 px-3.5 py-2 text-[11px] text-[var(--destructive)]">
          {refreshError}
        </div>
      ) : null}
      {onOpenQuotaSettings !== undefined ? (
        <>
          <div className="border-t border-border/70" />
          <button
            type="button"
            className="flex w-full cursor-pointer items-center justify-between rounded-none px-3.5 py-2.5 text-left text-[13px] text-foreground transition-colors hover:bg-accent/70"
            onClick={onOpenQuotaSettings}
          >
            Quota settings…
            <ChevronRight size={14} className="text-muted-foreground" aria-hidden="true" />
          </button>
        </>
      ) : null}
    </div>
  )
}
