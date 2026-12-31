// Office mode (D122): the Metrics view's formatting.
// An absent or unusable number is unknown, so it reads as "—" and never as 0.
// Pure renderer logic: no React, no IO.

import { formatCost } from './badges'

// D122: the Metrics view's formatting. An absent or unusable number is unknown, so it reads as "—" and never as 0.

/** What an unknown metric shows. */
export const METRIC_UNKNOWN = '—'

/** D122: a 0..1 share as a whole percent ("73%"); absent = "—". */
export function formatPercent(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return METRIC_UNKNOWN
  return `${String(Math.round(value * 100))}%`
}

/** D122: an average length in minutes: under an hour as "N min", above it as "2 h 5 min"; absent = "—". */
export function formatMinutes(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value) || value < 0) return METRIC_UNKNOWN
  if (value < 1) return '<1 min'
  const total = Math.round(value)
  if (total < 60) return `${String(total)} min`
  const hours = Math.floor(total / 60)
  const minutes = total % 60
  return minutes === 0 ? `${String(hours)} h` : `${String(hours)} h ${String(minutes)} min`
}

/** D122: a USD average with two decimals ("$1.20"); absent = "—". The same money format the task cards use. */
export function formatUsd(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return METRIC_UNKNOWN
  return formatCost(value)
}
