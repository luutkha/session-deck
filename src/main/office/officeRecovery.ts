// D105: what the office does on start and after a merge. Pure: the caller says which session is doing what, this file
// only decides which tasks pause, which developers may be cleaned up and which tests the last merge made stale.
import type { OfficeTaskStatus } from '../../shared/officeTypes'
import type { OfficeTask } from './officeContract'

export type SessionActivity = 'working' | 'idle' | 'missing'

/** A task someone was working on when the app closed: there is a step to resend. */
const RECOVERABLE_STATUSES: readonly OfficeTaskStatus[] = ['planning', 'assigned', 'in-progress', 'review']

function isFinished(task: OfficeTask): boolean {
  return task.status === 'done' || task.status === 'cancelled'
}

/**
 * On start: a task someone was working on whose session is idle or gone is paused, so nobody waits on work that stopped.
 * A paused task stays as it is, and a hold (pending-question) is not a lost developer.
 */
export function tasksToPauseOnStart(
  tasks: readonly OfficeTask[],
  activity: (sessionId: string) => SessionActivity
): readonly string[] {
  return tasks
    .filter(
      (task) =>
        RECOVERABLE_STATUSES.includes(task.status) &&
        task.lastStep !== undefined &&
        task.paused === undefined &&
        activity(task.lastStep.sessionId) !== 'working'
    )
    .map((task) => task.id)
}

/**
 * Developers with nothing left to do: no active task, at least one task worked on, and (with a worktree) every done
 * task of theirs landed. Cancelled tasks never block; a backlog task is not active yet.
 */
export function cleanableDevelopers(
  tasks: readonly OfficeTask[],
  developers: readonly { readonly sessionId: string; readonly worktreeId?: string }[]
): readonly string[] {
  const cleanable: string[] = []
  for (const developer of developers) {
    const worked = tasks.filter((task) => task.developerSession === developer.sessionId)
    if (worked.length === 0) continue
    if (worked.some((task) => !isFinished(task) && task.status !== 'backlog')) continue
    // Without a worktree there is no branch of its own to land, so nothing can keep it open.
    if (developer.worktreeId !== undefined) {
      if (worked.some((task) => task.status === 'done' && task.landed === undefined)) continue
    }
    cleanable.push(developer.sessionId)
  }
  return cleanable
}

/**
 * After a merge into a repo: the other open tasks of that repo whose Tester run passed now test an older base, so their
 * verdict is stale until "Test again". The landed task itself is not marked.
 */
export function testsStaleAfterLanding(tasks: readonly OfficeTask[], landed: OfficeTask): readonly string[] {
  const repoId = landed.repoId
  if (repoId === undefined) return []
  return tasks
    .filter(
      (task) =>
        task.id !== landed.id &&
        task.repoId === repoId &&
        !isFinished(task) &&
        task.test?.verdict === 'pass' &&
        task.testStale !== true
    )
    .map((task) => task.id)
}

/** The tasks Claude's usage limit stopped: they continue when the window resets. */
export function tasksPausedForQuota(tasks: readonly OfficeTask[]): readonly string[] {
  return tasks.filter((task) => task.paused?.reason === 'quota').map((task) => task.id)
}

/**
 * D120: the tasks an app restart paused, in the order Continue all resumes them: the person's priority first (high to
 * low), then the oldest task. The person chose Continue all, so nothing is skipped.
 */
export function tasksPausedForRestart(tasks: readonly OfficeTask[]): readonly string[] {
  return tasks
    .filter((task) => task.paused?.reason === 'restart')
    .sort((left, right) => (right.priority ?? 0) - (left.priority ?? 0) || left.createdAt - right.createdAt)
    .map((task) => task.id)
}

/** The task a developer session is on now (newest change wins), ignoring backlog and finished tasks. */
export function activeTaskOfSession(tasks: readonly OfficeTask[], sessionId: string): OfficeTask | undefined {
  let found: OfficeTask | undefined
  for (const task of tasks) {
    if (task.developerSession !== sessionId) continue
    if (isFinished(task) || task.status === 'backlog') continue
    if (found === undefined || task.updatedAt > found.updatedAt) found = task
  }
  return found
}
