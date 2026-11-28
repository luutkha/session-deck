// D105: the USD caps on developer spend. Pure: the caller passes the tasks, the timeline turns and "now", so the
// budget rules can be tested without a store or a clock. Advisers are shared and never counted.
import type { OfficeBudgetSettings, OfficeTaskStatus } from '../../shared/officeTypes'
import type { TimelineTurn } from '../../shared/types'
import type { OfficeTask } from './officeContract'

export type TurnsOf = (sessionId: string) => readonly TimelineTurn[]

/** A finished task stops spending at its last change; an active one is still spending. */
const FINISHED_STATUSES: readonly OfficeTaskStatus[] = ['done', 'cancelled']

/** 'backlog' is saved for later: nobody spends on it, so its cap never triggers. */
const ACTIVE_STATUSES: readonly OfficeTaskStatus[] = ['planning', 'assigned', 'in-progress', 'pending-question', 'review']

function isFinished(task: OfficeTask): boolean {
  return FINISHED_STATUSES.includes(task.status)
}

/** The developer sessions whose spend belongs to a task: its own, plus a user task's sub-tasks' developers. */
function sessionsOf(task: OfficeTask, tasks: readonly OfficeTask[]): ReadonlySet<string> {
  const ids = new Set<string>()
  if (task.developerSession !== undefined) ids.add(task.developerSession)
  if (task.origin === 'user') {
    for (const child of tasks) {
      if (child.parentId === task.id && child.developerSession !== undefined) ids.add(child.developerSession)
    }
  }
  return ids
}

/** Own session plus every child's, whatever the origin: only used to tell whether a root task has a developer at all. */
function anySessionsOf(task: OfficeTask, tasks: readonly OfficeTask[]): ReadonlySet<string> {
  const ids = new Set<string>()
  if (task.developerSession !== undefined) ids.add(task.developerSession)
  for (const child of tasks) {
    if (child.parentId === task.id && child.developerSession !== undefined) ids.add(child.developerSession)
  }
  return ids
}

/** Every developer session any task has had, so a day's spend covers work already finished too. */
function allSessions(tasks: readonly OfficeTask[]): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const task of tasks) {
    if (task.developerSession !== undefined) ids.add(task.developerSession)
  }
  return ids
}

/**
 * What the task's developers spent inside its lifetime, in USD. Undefined when no developer session is known or no turn
 * has a known cost, so the caller shows nothing rather than $0.00.
 */
export function taskSpend(
  task: OfficeTask,
  tasks: readonly OfficeTask[],
  turnsOf: TurnsOf,
  now: number
): number | undefined {
  const sessions = sessionsOf(task, tasks)
  if (sessions.size === 0) return undefined
  const end = isFinished(task) ? task.updatedAt : now
  let total = 0
  let known = false
  for (const sessionId of sessions) {
    for (const turn of turnsOf(sessionId)) {
      if (turn.costUsd === null || !Number.isFinite(turn.costUsd)) continue
      if (turn.startedAt < task.createdAt || turn.startedAt > end) continue
      total += turn.costUsd
      known = true
    }
  }
  return known ? total : undefined
}

/** All developer spend of the local day [dayStart, now], each session counted once. */
export function daySpend(
  tasks: readonly OfficeTask[],
  turnsOf: TurnsOf,
  dayStart: number,
  now: number
): number {
  let total = 0
  for (const sessionId of allSessions(tasks)) {
    for (const turn of turnsOf(sessionId)) {
      if (turn.costUsd === null || !Number.isFinite(turn.costUsd)) continue
      if (turn.startedAt < dayStart || turn.startedAt > now) continue
      total += turn.costUsd
    }
  }
  return total
}

export interface BudgetBreach {
  readonly taskId: string
  /** 'task' = its own cap; 'day' = the day's cap, charged to every active root task that has a developer. */
  readonly reason: 'task' | 'day'
  readonly spent: number
  readonly cap: number
}

/**
 * Which active root tasks are over budget. The task's own cap (or the settings default, 0 = off) is checked first; when
 * the day's cap is reached, every active root task with a developer is paused as well. A task is listed once.
 */
export function budgetBreaches(input: {
  readonly tasks: readonly OfficeTask[]
  readonly budget: OfficeBudgetSettings
  readonly turnsOf: TurnsOf
  readonly now: number
  readonly dayStart: number
}): readonly BudgetBreach[] {
  const dayCap = input.budget.perDayUsd
  const dayTotal = dayCap > 0 ? daySpend(input.tasks, input.turnsOf, input.dayStart, input.now) : 0
  const overDay = dayCap > 0 && dayTotal >= dayCap
  const breaches: BudgetBreach[] = []

  for (const task of input.tasks) {
    if (task.parentId !== undefined) continue
    if (!ACTIVE_STATUSES.includes(task.status)) continue
    if (task.paused !== undefined) continue

    const cap = task.budgetUsd ?? input.budget.perTaskUsd
    if (cap > 0) {
      const spent = taskSpend(task, input.tasks, input.turnsOf, input.now)
      if (spent !== undefined && spent >= cap) {
        breaches.push({ taskId: task.id, reason: 'task', spent, cap })
        continue
      }
    }
    if (overDay && anySessionsOf(task, input.tasks).size > 0) {
      breaches.push({ taskId: task.id, reason: 'day', spent: dayTotal, cap: dayCap })
    }
  }
  return breaches
}

/** Midnight of the local day `now` falls in: what the person means by "today". */
export function localDayStart(now: number): number {
  const date = new Date(now)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}
