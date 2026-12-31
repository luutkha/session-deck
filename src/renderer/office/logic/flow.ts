// Office mode (D120): the board header's flow helpers.
// The age labels, the tasks an app restart paused, the land-all groups, the developer slots and the day cap.
// Pure renderer logic: no React, no IO.

import type { OfficeLandMode, OfficeTaskView } from '../../../shared/officeTypes'
import { OFFICE_BUDGET_WARN_RATIO } from '../../../shared/officeTypes'
import { formatCost } from './badges'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

/**
 * A compact age label: "just now" under a minute, "5 min ago", "2 h ago", "3 d ago". A clock skew that puts `then`
 * in the future reads as "just now" rather than a negative age.
 */
export function formatAgo(now: number, then: number): string {
  const diff = now - then
  if (!Number.isFinite(diff) || diff < MINUTE_MS) return 'just now'
  if (diff < HOUR_MS) return `${String(Math.floor(diff / MINUTE_MS))} min ago`
  if (diff < DAY_MS) return `${String(Math.floor(diff / HOUR_MS))} h ago`
  return `${String(Math.floor(diff / DAY_MS))} d ago`
}

/** D120: the live tasks an app restart paused; the header's "Continue all (N)" count. */
export function restartPausedCount(tasks: readonly OfficeTaskView[]): number {
  return tasks.filter(
    (task) =>
      task.status !== 'done' &&
      task.status !== 'cancelled' &&
      task.paused?.reason === 'restart'
  ).length
}

/** D120: one repo the header can land at once, with how many of its tasks still need a merge. */
export interface OfficeLandAllGroup {
  readonly repoId: string
  readonly name: string
  readonly count: number
}

/**
 * D120: groups the tasks that still need a merge by repo (the task's primary repo), named for the button. Repos with
 * nothing to land produce no group; an unknown repo id shows as the id itself.
 */
export function landAllGroups(
  tasks: readonly OfficeTaskView[],
  repoNames: Readonly<Record<string, string>>
): readonly OfficeLandAllGroup[] {
  const counts = new Map<string, number>()
  for (const task of tasks) {
    if (task.needsMerge !== true || task.repoId === undefined) continue
    counts.set(task.repoId, (counts.get(task.repoId) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([repoId, count]): OfficeLandAllGroup => {
      const name = repoNames[repoId]?.trim()
      return { repoId, name: name !== undefined && name.length > 0 ? name : repoId, count }
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.repoId.localeCompare(b.repoId))
}

/** D120: what "Land all" asks before it touches one repo's branches. */
export function landAllConfirmText(count: number, landMode: OfficeLandMode | undefined): string {
  const tasks = `${String(count)} task${count === 1 ? '' : 's'}`
  if (landMode === 'pr') {
    return `${tasks} of this repository will be pushed and opened as pull requests, one at a time.`
  }
  return `${tasks} of this repository will be merged into the base branch locally, one at a time.`
}

/** D120: "Developers 2/4 · 1 queued"; null when the office has no developer cap to show. */
export function developerSlotsText(
  slots: { readonly running: number; readonly max: number; readonly queued: number } | undefined
): string | null {
  if (slots === undefined || !Number.isFinite(slots.max) || slots.max <= 0) return null
  const base = `Developers ${String(slots.running)}/${String(slots.max)}`
  return slots.queued > 0 ? `${base} · ${String(slots.queued)} queued` : base
}

/** D120: the amber warning once today's developer spend reaches the warn share of the day cap. */
export function dayCapWarningText(
  todayUsd: number,
  todayCapUsd: number | undefined
): string | null {
  if (
    todayCapUsd === undefined ||
    !Number.isFinite(todayCapUsd) ||
    todayCapUsd <= 0 ||
    !Number.isFinite(todayUsd) ||
    todayUsd < todayCapUsd * OFFICE_BUDGET_WARN_RATIO
  ) {
    return null
  }
  return `${String(Math.round(OFFICE_BUDGET_WARN_RATIO * 100))}% of today's ${formatCost(todayCapUsd)} cap spent (${formatCost(todayUsd)})`
}
