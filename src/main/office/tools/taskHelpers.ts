// The Office task rules the tools share (D102, D103, D104, D105, D106, D120): the task lookups, the hold and the
// dependency checks, and the briefs a dispatch sends. One place, so every tool refuses the same work the same way.

import type { OfficeQuestion } from '../../../shared/officeTypes'
import { clip } from '../../jarvis/toolArgs'
import type { OfficeTask, OfficeToolDeps } from '../officeContract'
import { LIST_TITLE_MAX, REPORT_INSTRUCTION, TEST_INSTRUCTION, TEST_RECENT_NOTES } from './limits'

/** Reads the task first so a failed tool call gives the model one plain message instead of a store/format mix. */
export async function requireTask(deps: OfficeToolDeps, taskId: string): Promise<OfficeTask> {
  const task = await deps.tasks.get(taskId)
  if (task === undefined) throw new Error(`No task with id ${taskId}.`)
  return task
}

/**
 * D104: the dependencies not done yet. A missing id counts as blocking too, so a task deleted by hand cannot unblock
 * work by accident.
 */
export function blockedBy(task: OfficeTask, list: readonly OfficeTask[]): readonly string[] {
  if (task.dependsOn === undefined || task.dependsOn.length === 0) return []
  return task.dependsOn.filter((id) => list.find((candidate) => candidate.id === id)?.status !== 'done')
}

/**
 * D104: with plan approval on, the work needs a plan the person approved: the task's own, or its parent's (the Tech Lead
 * plans the user task once and then splits it into sub-tasks that carry no plan of their own).
 */
export async function needsPlanApproval(deps: OfficeToolDeps, task: OfficeTask): Promise<boolean> {
  if (task.plan?.status === 'approved') return false
  if (task.parentId === undefined) return true
  const parent = await deps.tasks.get(task.parentId)
  return parent?.plan?.status !== 'approved'
}

/** The developer's display name when it is known, else its session id: the line must still identify who works on it. */
export function developerNameOf(names: ReadonlyMap<string, string>, sessionId: string): string {
  return names.get(sessionId) ?? sessionId
}

/** D102: a task is on hold while any open question names it, or while its parent waits for the person. */
export async function taskIsOnHold(deps: OfficeToolDeps, task: OfficeTask): Promise<boolean> {
  // The hub may have been given the task id or its title when the question was raised, so check both.
  if (await deps.questions.isTaskPending(task.id)) return true
  if (await deps.questions.isTaskPending(task.title)) return true
  if (task.parentId === undefined) return false

  const parent = await deps.tasks.get(task.parentId)
  if (parent === undefined) return false
  return (await deps.questions.isTaskPending(parent.id)) || (await deps.questions.isTaskPending(parent.title))
}

/**
 * D105: only the person starts a backlog task and only the person continues a paused one (app restart, quota, budget).
 * A sub-task also waits behind a paused parent, so the Tech Lead cannot route work around the person.
 */
export async function requireTaskStartable(deps: OfficeToolDeps, task: OfficeTask): Promise<void> {
  if (task.status === 'backlog') throw new Error(`Task ${task.id} is in the backlog; the person starts it.`)
  if (task.paused !== undefined) {
    throw new Error(`Task ${task.id} is paused (${task.paused.reason}): the person must press Continue first.`)
  }
  if (task.parentId === undefined) return
  const parent = await deps.tasks.get(task.parentId)
  if (parent?.paused !== undefined) {
    throw new Error(`Task ${parent.id} is paused (${parent.paused.reason}): the person must press Continue first.`)
  }
}

/** D102: the review is recorded as a task note that starts with "Reviewed by <role>". */
export function hasReviewNote(notes: readonly string[]): boolean {
  return notes.some((note) => note.split(/\r?\n/).some((line) => line.trimStart().startsWith('Reviewed by')))
}

/** D106: the repos a task is about, whether it was saved with several (repoIds) or only with its first one. */
export function taskRepos(task: OfficeTask): readonly string[] {
  if (task.repoIds !== undefined) return task.repoIds
  return task.repoId === undefined ? [] : [task.repoId]
}

export function taskLine(
  names: ReadonlyMap<string, string>,
  task: OfficeTask,
  onHold: boolean,
  blocked: readonly string[]
): string {
  const parts = [`- ${task.id}: ${task.status}, "${clip(task.title, LIST_TITLE_MAX)}"`]
  // D105: a priority says why a backlog task stands where it does; the rest says why nobody works on it.
  if (task.priority !== undefined && task.priority > 0) parts.push(`priority ${task.priority}`)
  if (task.issue !== undefined) parts.push(`issue #${task.issue.number}`)
  if (task.parentId !== undefined) parts.push(`parent ${task.parentId}`)
  // D106: a task across several repos says so; one repo is already implied by the developer's worktree.
  if (task.repoIds !== undefined && task.repoIds.length > 1) parts.push(`repos ${task.repoIds.join(', ')}`)
  if (onHold) parts.push('on hold')
  if (task.paused !== undefined) parts.push(`paused: ${task.paused.reason}`)
  // D104: the person can see why a task cannot start yet, without opening it.
  if (blocked.length > 0) parts.push(`blocked by ${blocked.join(', ')}`)
  if (task.developerSession !== undefined) parts.push(`developer ${developerNameOf(names, task.developerSession)}`)
  if (task.plan !== undefined) parts.push(`plan: ${task.plan.status}`)
  // D103: the person can see whether the work was tested and who the Tech Lead asked, without opening the task.
  if (task.test !== undefined) parts.push(`tested ${task.test.verdict}`)
  // D105: another merge landed after the verdict, so that pass no longer covers this branch.
  if (task.testStale === true) parts.push('test stale')
  if (task.ownerRole !== undefined) parts.push(`owner ${task.ownerRole}`)
  if (task.consulted !== undefined && task.consulted.length > 0) parts.push(`consulted: ${task.consulted.join(', ')}`)
  return parts.join(', ')
}

/** The assignment prompt: everything a developer needs to start, and how to report back. */
export function assignmentPrompt(task: OfficeTask, instructions: string | undefined, attempt: number): string {
  const lines = [`[Office] Task ${task.id} (attempt ${attempt}): ${task.title}`, '', task.description]
  if (instructions !== undefined) lines.push('', 'Instructions:', instructions)
  lines.push('', REPORT_INSTRUCTION)
  // D120: a report names its dispatch, so a later assignment can tell an old report from a current one.
  lines.push(`This is attempt ${attempt}: pass attempt ${attempt} to office_report with every report.`)
  // D105: a pause is the person's call, so the developer must not spend more without it.
  lines.push('If the office pauses this task (budget, usage limit or an app restart), stop and wait for the person.')
  return lines.join('\n')
}

/**
 * The test request: the task, where the work is and what the developer reported, so the Tester can run the project's
 * own commands in the right folder instead of asking back.
 */
export function testRequestPrompt(
  task: OfficeTask,
  folder: string,
  instructions: string | undefined,
  attempt: number
): string {
  const lines = [
    `[Office] Test task ${task.id}: ${task.title}`,
    '',
    task.description,
    '',
    `Developer folder: ${folder}`
  ]
  const recent = task.notes.slice(-TEST_RECENT_NOTES)
  if (recent.length > 0) lines.push('', 'Recent reports from the developer:', ...recent.map((note) => `- ${note}`))
  if (instructions !== undefined) lines.push('', 'Instructions:', instructions)
  lines.push('', TEST_INSTRUCTION)
  // D120: the verdict names its dispatch, so a stale Tester cannot close a newer assignment.
  lines.push(`This is attempt ${attempt}: pass attempt ${attempt} to office_test_report with the verdict.`)
  return lines.join('\n')
}

/** The latest answered question for one task (by answer time, not by raise order). */
export function latestAnswerFor(questions: readonly OfficeQuestion[], taskId: string): OfficeQuestion | undefined {
  const wanted = taskId.trim().toLowerCase()
  let latest: OfficeQuestion | undefined
  for (const question of questions) {
    if (question.status !== 'answered' || question.task.trim().toLowerCase() !== wanted) continue
    if (latest === undefined || (question.answeredAt ?? 0) >= (latest.answeredAt ?? 0)) latest = question
  }
  return latest
}
