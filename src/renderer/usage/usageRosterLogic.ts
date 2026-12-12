import type { AccountUsage, UsageWindow } from '../../shared/types'
import { readStorageItem, writeStorageItem } from '../shell/shellPrefs'
import { formatAgo, formatPercent, formatResetsIn, providerOf } from './usageLogic'

/** Orca's status-bar usage panel density (D134). */
export type StatusBarUsageMode = 'verbose' | 'compact'

export const USAGE_ROSTER_MODE_KEY = 'sessiondeck.usage.rosterMode.v1'

export interface UsageRosterWindow {
  readonly key: 'fiveHour' | 'sevenDay' | 'monthly'
  readonly label: string
  readonly window: UsageWindow
}

/** Plan windows present on an account, in display order (5h → week → month). */
export function windowsOfAccount(account: AccountUsage): readonly UsageRosterWindow[] {
  const go = providerOf(account) === 'opencode-go'
  const rows: UsageRosterWindow[] = []
  if (account.fiveHour !== null) {
    rows.push({
      key: 'fiveHour',
      label: go ? '5h rolling' : '5h',
      window: account.fiveHour
    })
  }
  if (account.sevenDay !== null) {
    rows.push({ key: 'sevenDay', label: 'Week', window: account.sevenDay })
  }
  if (account.monthly != null) {
    rows.push({ key: 'monthly', label: 'Month', window: account.monthly })
  }
  return rows
}

/**
 * Compact one-line summary for a provider row (Orca compact mode): the busiest
 * window's percent, or "" when the account has no windows.
 */
export function compactSummary(account: AccountUsage): string {
  const windows = windowsOfAccount(account)
  if (windows.length === 0) return ''
  let busiest = windows[0]
  for (const row of windows.slice(1)) {
    if (row.window.usedPercentage > busiest.window.usedPercentage) busiest = row
  }
  return `${busiest.label} ${formatPercent(busiest.window.usedPercentage)}`
}

/** Soonest future reset among the account's windows, or null when none. */
export function nextResetAt(account: AccountUsage): number | null {
  let soonest: number | null = null
  for (const row of windowsOfAccount(account)) {
    const at = row.window.resetsAt
    if (at === null || !Number.isFinite(at)) continue
    if (soonest === null || at < soonest) soonest = at
  }
  return soonest
}

/** Short reset label for a roster row header, e.g. "2h 10m" or "now". */
export function rosterResetLabel(nowMs: number, resetsAtSec: number | null): string {
  const sentence = formatResetsIn(nowMs, resetsAtSec)
  if (sentence === '') return ''
  if (sentence === 'resetting now') return 'now'
  return sentence.startsWith('resets in ') ? sentence.slice('resets in '.length) : sentence
}

/** Updated-ago line under a provider (omitted when the stamp is unusable). */
export function rosterUpdatedLabel(nowMs: number, updatedAtMs: number): string {
  const ago = formatAgo(nowMs, updatedAtMs)
  return ago === '' ? '' : `Updated ${ago}`
}

export function parseUsageRosterMode(raw: string | null): StatusBarUsageMode {
  return raw === 'compact' ? 'compact' : 'verbose'
}

export function readUsageRosterMode(): StatusBarUsageMode {
  return parseUsageRosterMode(readStorageItem(USAGE_ROSTER_MODE_KEY))
}

export function writeUsageRosterMode(mode: StatusBarUsageMode): void {
  writeStorageItem(USAGE_ROSTER_MODE_KEY, mode)
}
