// Office task rules: the stored task file and the one new task the Tech Lead or the person adds (D101-D106).
// Adding refuses instead of dropping: an active task is never lost to make room for another one.

import type { OfficeTask, OfficeTaskCreateInput } from '../officeContract'
import type { OfficeTaskIssue, OfficeTaskOrigin, OfficeTaskPriority } from '../../../shared/officeTypes'
import {
  parseDependsOn,
  parseFlowRouteId,
  parseFlowVersion,
  parseId,
  parseIntent,
  parseIssue,
  parsePriority,
  parseRepoIds,
  parseScope,
  parseTestRef,
  parseTicketId
} from './parse'
import { parseAcceptance } from './parseRecords'
import { parseFlowRoute } from './parseFlow'
import { isFinishedTask } from './status'
import { TASK_DESCRIPTION_MAX, TASK_ISSUE_URL_MAX, TASK_REPO_IDS_MAX, TASK_TITLE_MAX, TASKS_MAX } from './limits'

/** The file text: versioned, readable, with a trailing newline so the file ends like every other one here. */
export function serializeTasks(tasks: readonly OfficeTask[]): string {
  return `${JSON.stringify({ version: 1, tasks }, null, 2)}\n`
}

/**
 * Adds one task at the end (newest) as 'planning' (or 'backlog' when the person saved it for later) after validating
 * and normalising what the Tech Lead gave.
 */
export function addTask(
  list: readonly OfficeTask[],
  input: OfficeTaskCreateInput,
  id: string,
  now: number
): { readonly list: readonly OfficeTask[]; readonly task: OfficeTask } {
  if (typeof input.title !== 'string' || input.title.trim().length === 0) {
    throw new Error('A task needs a title.')
  }
  const description = typeof input.description === 'string' ? input.description : ''
  const parentId = parseId(input.parentId)
  // D106: the person's repo (repoId) is the first of the repos the task spans; the store keeps one order everywhere.
  const givenRepoId = parseId(input.repoId)
  const givenRepoIds = parseRepoIds(input.repoIds) ?? []
  const repoIds = (
    givenRepoId !== undefined ? [givenRepoId, ...givenRepoIds.filter((id) => id !== givenRepoId)] : givenRepoIds
  ).slice(0, TASK_REPO_IDS_MAX)
  const repoId = repoIds[0]
  const dependsOn = parseDependsOn(input.dependsOn, id)
  const ticketId = parseTicketId(input.ticketId)
  const testRef = parseTestRef(input.testRef)
  const intent = parseIntent(input.intent)
  const acceptance = parseAcceptance(input.acceptance)
  // D121: the person's route for this task (absent = the built-in flow).
  const flowRouteId = parseFlowRouteId(input.flowRouteId)
  // D122: the route copy, its plan version and a sub-task's scope are kept with the task.
  const flowRoute = input.flowRoute === undefined ? undefined : parseFlowRoute(input.flowRoute)
  if (input.flowRoute !== undefined && flowRoute === undefined) {
    throw new Error('A flow route needs an id, a name, a match and its steps.')
  }
  const flowVersion = input.flowVersion === undefined ? undefined : parseFlowVersion(input.flowVersion)
  if (input.flowVersion !== undefined && flowVersion === undefined) {
    throw new Error('A flow version must be a whole number of 1 or more.')
  }
  const scope = parseScope(input.scope)
  // The tool path makes sub-tasks; the person's New task form passes 'user'.
  const origin: OfficeTaskOrigin = input.origin === 'user' ? 'user' : 'techlead'
  // D105: a saved-for-later task waits in the backlog, where nobody works on it until the person starts it.
  const backlog = input.backlog === true
  let priority: OfficeTaskPriority | undefined
  if (input.priority !== undefined) {
    priority = parsePriority(input.priority)
    if (priority === undefined) throw new Error('A task priority must be 0, 1, 2 or 3.')
  }
  let issue: OfficeTaskIssue | undefined
  if (input.issue !== undefined) {
    issue = parseIssue(input.issue)
    if (issue === undefined) {
      throw new Error(
        `An issue needs a positive number and an http(s) link of at most ${String(TASK_ISSUE_URL_MAX)} characters.`
      )
    }
  }

  const task: OfficeTask = {
    id,
    title: input.title.trim().slice(0, TASK_TITLE_MAX),
    description: description.trim().slice(0, TASK_DESCRIPTION_MAX),
    status: backlog ? 'backlog' : 'planning',
    notes: [],
    createdAt: now,
    updatedAt: now,
    origin,
    ...(parentId !== undefined ? { parentId } : {}),
    ...(repoId !== undefined ? { repoId } : {}),
    ...(repoIds.length > 1 ? { repoIds } : {}),
    events: [{ at: now, text: backlog ? 'Added to the backlog' : origin === 'user' ? 'Created by the user' : 'Created' }],
    ...(dependsOn !== undefined ? { dependsOn } : {}),
    ...(priority !== undefined ? { priority } : {}),
    ...(issue !== undefined ? { issue } : {}),
    ...(ticketId !== undefined ? { ticketId } : {}),
    ...(testRef !== undefined ? { testRef } : {}),
    ...(intent !== undefined ? { intent } : {}),
    ...(acceptance !== undefined ? { acceptance } : {}),
    ...(flowRouteId !== undefined ? { flowRouteId } : {}),
    ...(flowRoute !== undefined ? { flowRoute } : {}),
    ...(flowVersion !== undefined ? { flowVersion } : {}),
    ...(scope !== undefined ? { scope } : {})
  }

  const next = [...list, task]
  if (next.length <= TASKS_MAX) return { list: next, task }

  // Make room by forgetting the oldest task that is already finished; an active one is never dropped.
  const oldestFinished = next.findIndex(isFinishedTask)
  if (oldestFinished < 0) {
    throw new Error(`The task list is full (${TASKS_MAX} active tasks); finish or cancel a task first.`)
  }
  next.splice(oldestFinished, 1)
  return { list: next, task }
}

