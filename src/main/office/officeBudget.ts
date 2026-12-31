// D105: the USD caps on the work's spend. Pure: the caller passes the tasks, the timeline turns and "now", so the
// budget rules can be tested without a store or a clock. D119: the Tester is ticket-bound, so its spend belongs to the
// task too; advisers stay shared and are never counted.
import type { OfficeBudgetSettings, OfficeTaskStatus } from '../../shared/officeTypes'
import { OFFICE_BUDGET_WARN_RATIO } from '../../shared/officeTypes'
import type { TimelineTurn } from '../../shared/types'
import type { OfficeTask } from './officeContract'

export type TurnsOf = (sessionId: string) => readonly TimelineTurn[]

/** D120: an adviser's involvement in one task: the turns of its session inside [from, to] belong to that task. */
export interface AdviserWindow {
  readonly sessionId: string
  readonly from: number
  readonly to: number
}

/** A finished task stops spending at its last change; an active one is still spending. */
const FINISHED_STATUSES: readonly OfficeTaskStatus[] = ['done', 'cancelled']

/** 'backlog' is saved for later: nobody spends on it, so its cap never triggers. */
const ACTIVE_STATUSES: readonly OfficeTaskStatus[] = ['planning', 'assigned', 'in-progress', 'pending-question', 'review']

function isFinished(task: OfficeTask): boolean {
  return FINISHED_STATUSES.includes(task.status)
}

/** The sessions whose spend belongs to a task: its own, plus a user task's sub-tasks' sessions (D119: developer and Tester). */
function sessionsOf(task: OfficeTask, tasks: readonly OfficeTask[]): ReadonlySet<string> {
  const ids = new Set<string>()
  if (task.developerSession !== undefined) ids.add(task.developerSession)
  if (task.testerSession !== undefined) ids.add(task.testerSession)
  if (task.origin === 'user') {
    for (const child of tasks) {
      if (child.parentId !== task.id) continue
      if (child.developerSession !== undefined) ids.add(child.developerSession)
      if (child.testerSession !== undefined) ids.add(child.testerSession)
    }
  }
  return ids
}

/** Own sessions plus every child's, whatever the origin: only used to tell whether a root task has a session at all. */
function anySessionsOf(task: OfficeTask, tasks: readonly OfficeTask[]): ReadonlySet<string> {
  const ids = new Set<string>()
  if (task.developerSession !== undefined) ids.add(task.developerSession)
  if (task.testerSession !== undefined) ids.add(task.testerSession)
  for (const child of tasks) {
    if (child.parentId !== task.id) continue
    if (child.developerSession !== undefined) ids.add(child.developerSession)
    if (child.testerSession !== undefined) ids.add(child.testerSession)
  }
  return ids
}

/** Every session any task has had (D119: developer and Tester), so a day's spend covers work already finished too. */
function allSessions(tasks: readonly OfficeTask[], adviserSessions: readonly string[] = []): ReadonlySet<string> {
  const ids = new Set<string>(adviserSessions)
  for (const task of tasks) {
    if (task.developerSession !== undefined) ids.add(task.developerSession)
    if (task.testerSession !== undefined) ids.add(task.testerSession)
  }
  return ids
}

/**
 * What the task's sessions spent inside its lifetime, in USD (D119: developer and Tester). Undefined when no session is
 * known or no turn has a known cost, so the caller shows nothing rather than $0.00.
 *
 * D120: adviser windows add the adviser turns that belong to this task (advisers are shared, so only the turns inside
 * a window count). A turn already counted as developer/Tester is never counted twice.
 */
export function taskSpend(
  task: OfficeTask,
  tasks: readonly OfficeTask[],
  turnsOf: TurnsOf,
  now: number,
  adviserWindows: readonly AdviserWindow[] = []
): number | undefined {
  const sessions = sessionsOf(task, tasks)
  // A window of a developer/Tester session is already covered by the task's sessions above.
  const windows = adviserWindows.filter((window) => !sessions.has(window.sessionId))
  if (sessions.size === 0 && windows.length === 0) return undefined
  const end = isFinished(task) ? task.updatedAt : now
  const counted = new Set<string>()
  let total = 0
  let known = false
  for (const sessionId of sessions) {
    for (const turn of turnsOf(sessionId)) {
      if (turn.costUsd === null || !Number.isFinite(turn.costUsd)) continue
      if (turn.startedAt < task.createdAt || turn.startedAt > end) continue
      counted.add(turn.id)
      total += turn.costUsd
      known = true
    }
  }
  for (const window of windows) {
    for (const turn of turnsOf(window.sessionId)) {
      if (counted.has(turn.id)) continue
      if (turn.costUsd === null || !Number.isFinite(turn.costUsd)) continue
      if (turn.startedAt < window.from || turn.startedAt > window.to) continue
      counted.add(turn.id)
      total += turn.costUsd
      known = true
    }
  }
  return known ? total : undefined
}

/**
 * All work spend of the local day [dayStart, now], each session counted once (D119: developer and Tester).
 * D120: `adviserSessions` adds the turns of those shared sessions to the day too.
 */
export function daySpend(
  tasks: readonly OfficeTask[],
  turnsOf: TurnsOf,
  dayStart: number,
  now: number,
  adviserSessions: readonly string[] = []
): number {
  let total = 0
  for (const sessionId of allSessions(tasks, adviserSessions)) {
    for (const turn of turnsOf(sessionId)) {
      if (turn.costUsd === null || !Number.isFinite(turn.costUsd)) continue
      if (turn.startedAt < dayStart || turn.startedAt > now) continue
      total += turn.costUsd
    }
  }
  return total
}

/**
 * D120: the person is warned once a task's spend reaches the warning share of its cap, but not after it passed the cap
 * (that is a budget breach, not a warning). No cap, or 0, means never.
 */
export function budgetWarn(spentUsd: number, capUsd: number | undefined): boolean {
  return (
    capUsd !== undefined &&
    capUsd > 0 &&
    spentUsd >= capUsd * OFFICE_BUDGET_WARN_RATIO &&
    spentUsd < capUsd
  )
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

/** D144: one role's share of today's Office spend. */
export interface OfficeRoleSpend {
  readonly role: string
  readonly costUsd: number
}

/**
 * D144: today's spend of every open Office session, summed by its role (pm, ba, ..., developer, tester), largest first;
 * roles with no cost are left out. Only sessions still in the store count, so a cleaned-up developer's or a refreshed
 * adviser's earlier turns are not in it (the header says "sessions open now").
 */
export function spendByRole(
  sessions: readonly { readonly id: string; readonly officeRole?: string }[],
  turnsOf: (sessionId: string) => readonly { readonly startedAt: number; readonly costUsd: number | null }[],
  dayStart: number,
  now: number
): readonly OfficeRoleSpend[] {
  const totals = new Map<string, number>()
  for (const session of sessions) {
    const role = session.officeRole
    if (role === undefined) continue
    let sum = 0
    for (const turn of turnsOf(session.id)) {
      if (turn.startedAt < dayStart || turn.startedAt > now) continue
      if (turn.costUsd !== null && Number.isFinite(turn.costUsd) && turn.costUsd > 0) sum += turn.costUsd
    }
    if (sum > 0) totals.set(role, (totals.get(role) ?? 0) + sum)
  }
  return [...totals.entries()].map(([role, costUsd]) => ({ role, costUsd })).sort((a, b) => b.costUsd - a.costUsd)
}
