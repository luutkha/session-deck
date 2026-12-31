// Office mode (D145): the Reports inbox.
// The tasks with a completion report, the unread ones and the status and age filters.
// Pure renderer logic: no React, no IO.

import type { OfficeTaskStatus, OfficeTaskView } from '../../../shared/officeTypes'

function reportAt(task: OfficeTaskView): number {
  return task.report?.at ?? 0
}

/** Newest report first; the id breaks ties so the order is stable for equal timestamps. */
function newestReportFirst(a: OfficeTaskView, b: OfficeTaskView): number {
  return reportAt(b) - reportAt(a) || a.id.localeCompare(b.id)
}

/** Every task with a completion report, newest first: the Reports inbox. */
export function reportsList(tasks: readonly OfficeTaskView[]): readonly OfficeTaskView[] {
  return tasks.filter((task) => task.report !== undefined).sort(newestReportFirst)
}

/** The user's own tasks with an unread report, newest first (the Reports badge and inbox highlight). */
export function unreadReports(tasks: readonly OfficeTaskView[]): readonly OfficeTaskView[] {
  return reportsList(tasks).filter((task) => task.origin === 'user' && task.report?.read === false)
}

/** D145: age windows for filtering Reports / release notes by last update. `0` = all time. */
export const REPORT_AGE_DAYS: readonly number[] = [7, 30, 90, 0]

/** D145: statuses a completion report can still sit on (inbox filter chips). */
export const REPORT_FILTER_STATUSES = [
  'done',
  'cancelled',
  'review',
  'in-progress',
  'pending-question',
  'assigned',
  'planning'
] as const satisfies readonly OfficeTaskStatus[]

export interface ReportsFilter {
  /** Empty = every status. */
  readonly statuses: readonly OfficeTaskView['status'][]
  /** Max age in days from `now`; 0 = no age cut. */
  readonly maxAgeDays: number
}

export const DEFAULT_REPORTS_FILTER: ReportsFilter = { statuses: [], maxAgeDays: 30 }

/**
 * D145: Reports inbox after status + age filters. Age uses `report.at` (when the report was written). An empty
 * statuses list means every status; `maxAgeDays` 0 means no age cut.
 */
export function filteredReportsList(
  tasks: readonly OfficeTaskView[],
  filter: ReportsFilter,
  now: number
): readonly OfficeTaskView[] {
  const statusSet = filter.statuses.length === 0 ? null : new Set(filter.statuses)
  const cutoff = filter.maxAgeDays > 0 ? now - filter.maxAgeDays * 24 * 60 * 60 * 1000 : null
  return reportsList(tasks).filter((task) => {
    if (statusSet !== null && !statusSet.has(task.status)) return false
    if (cutoff !== null && reportAt(task) < cutoff) return false
    return true
  })
}
