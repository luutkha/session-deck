// Office mode (D101, D105, D145): the task board's columns and grouping.
// The column list, the grouping into columns (newest first, the backlog by priority) and the header counts.
// Pure renderer logic: no React, no IO.

import type { OfficeTaskStatus, OfficeTaskView } from '../../../shared/officeTypes'

/** One board column definition: the task status it holds and its label. */
export interface OfficeTaskColumnDef {
  readonly status: OfficeTaskStatus
  readonly label: string
}

/** A board column with its tasks (groupTasks output). */
export interface OfficeTaskGroup extends OfficeTaskColumnDef {
  readonly tasks: readonly OfficeTaskView[]
}

/**
 * The board, left to right. `cancelled` is deliberately not here: cancelled work is hidden until the user asks for
 * it, so a long board is never cluttered by abandoned tasks. D105: the backlog comes first, because saved work is
 * what the person picks from next.
 */
export const TASK_COLUMNS: readonly OfficeTaskColumnDef[] = [
  { status: 'backlog', label: 'Backlog' },
  { status: 'planning', label: 'Planning' },
  { status: 'assigned', label: 'Assigned' },
  { status: 'in-progress', label: 'In progress' },
  { status: 'pending-question', label: 'Waiting for you' },
  { status: 'review', label: 'Review' },
  { status: 'done', label: 'Done' }
]

/** The extra column groupTasks appends when cancelled tasks are shown. */
const CANCELLED_COLUMN: OfficeTaskColumnDef = { status: 'cancelled', label: 'Cancelled' }

/** Header totals. `active` = anything not done and not cancelled (a pending question still blocks real work). */
export interface OfficeTaskCounts {
  readonly active: number
  readonly waitingForYou: number
  readonly done: number
}

/** Newest first; the id breaks ties so the order is stable for equal timestamps. */
function newestFirst(a: OfficeTaskView, b: OfficeTaskView): number {
  return b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)
}

/** Oldest created first; the id breaks ties. */
function oldestCreatedFirst(a: OfficeTaskView, b: OfficeTaskView): number {
  return a.createdAt - b.createdAt || a.id.localeCompare(b.id)
}

/**
 * D105 / D145: the backlog is worked off by priority (high first), then oldest `createdAt` first within one priority
 * (FIFO, including tasks with no priority set).
 */
export function backlogFirst(a: OfficeTaskView, b: OfficeTaskView): number {
  return (b.priority ?? 0) - (a.priority ?? 0) || oldestCreatedFirst(a, b)
}

/** The order of one column: the backlog by priority, every other column newest first. */
function columnOrder(status: OfficeTaskStatus): (a: OfficeTaskView, b: OfficeTaskView) => number {
  return status === 'backlog' ? backlogFirst : newestFirst
}

/**
 * Groups tasks into the board columns: every column is present even when empty, tasks are newest first (the backlog
 * by priority first) and cancelled tasks appear in their own trailing column only when `showCancelled` is true. Pure:
 * never mutates input.
 */
export function groupTasks(
  tasks: readonly OfficeTaskView[],
  showCancelled: boolean
): readonly OfficeTaskGroup[] {
  const byStatus = new Map<OfficeTaskStatus, OfficeTaskView[]>()
  for (const task of tasks) {
    const bucket = byStatus.get(task.status)
    if (bucket === undefined) {
      byStatus.set(task.status, [task])
    } else {
      bucket.push(task)
    }
  }

  const columns = TASK_COLUMNS.map(
    (column): OfficeTaskGroup => ({
      status: column.status,
      label: column.label,
      tasks: [...(byStatus.get(column.status) ?? [])].sort(columnOrder(column.status))
    })
  )

  if (!showCancelled) return columns
  return [
    ...columns,
    {
      status: CANCELLED_COLUMN.status,
      label: CANCELLED_COLUMN.label,
      tasks: [...(byStatus.get('cancelled') ?? [])].sort(newestFirst)
    }
  ]
}

/** The numbers above the board. Cancelled tasks count nowhere: they are hidden work, not active or done work. */
export function taskCounts(tasks: readonly OfficeTaskView[]): OfficeTaskCounts {
  let active = 0
  let waitingForYou = 0
  let done = 0
  for (const task of tasks) {
    if (task.status === 'done') {
      done += 1
    } else if (task.status !== 'cancelled') {
      active += 1
      if (task.status === 'pending-question') waitingForYou += 1
    }
  }
  return { active, waitingForYou, done }
}
