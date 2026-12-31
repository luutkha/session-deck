// Office task rules: the statuses a task may have and the tasks the board may pick up (D101, D104).
// A finished task never comes back to work and a backlog task waits for the person to start it.

import type { OfficeTask } from '../officeContract'
import type { OfficeTaskStatus } from '../../../shared/officeTypes'
import { TASK_STATUSES } from './limits'

export function isTaskStatus(value: unknown): value is OfficeTaskStatus {
  return typeof value === 'string' && TASK_STATUSES.includes(value as OfficeTaskStatus)
}

/** A task nobody works on any more: it may never go back to an active status. */
export function isFinishedTask(task: OfficeTask): boolean {
  return task.status === 'done' || task.status === 'cancelled'
}

/**
 * A status a task can work in again: neither finished, nor a hold (a hold needs a question to come back from), nor the
 * backlog (only the person's Start puts a backlog task to work).
 */
export function isActiveStatus(status: OfficeTaskStatus): boolean {
  return status !== 'done' && status !== 'cancelled' && status !== 'pending-question' && status !== 'backlog'
}

/**
 * D104: the dependencies that still block a task. A missing id blocks too: a task that disappeared must not silently
 * unblock the work waiting on it.
 */
export function blockedBy(task: OfficeTask, list: readonly OfficeTask[]): readonly string[] {
  return (task.dependsOn ?? []).filter((id) => {
    const dependency = list.find((item) => item.id === id)
    return dependency === undefined || dependency.status !== 'done'
  })
}

/** The tasks a developer could pick up: everything not done, cancelled or saved for later in the backlog. */
export function activeTasks(list: readonly OfficeTask[]): readonly OfficeTask[] {
  return list.filter((task) => !isFinishedTask(task) && task.status !== 'backlog')
}

