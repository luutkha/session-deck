// Office mode (D102): the brief paths — a task handed to PM, the completion report written and read back.
// They are plain functions over injected dependencies, so the file rules can be tested without Electron.

import { errorMessage } from '../../../shared/guards'
import type { OfficeTask, OfficeTaskStore } from '../officeContract'
import { officeFileId } from '../officeLaunch'
import { reportSummary } from '../officeWiringLogic'
import type { OfficeSubmitTaskInput } from './types'

/** What handing a task to PM needs; injected so the body is testable without Electron or a real store. */
export interface OfficeSubmitTaskDeps extends OfficeBriefDeps {
  /** Starts (or revives) every adviser; the service reports its own failures, so this only has to resolve. */
  readonly ensureAdvisors: () => Promise<unknown>
  readonly tasks: Pick<OfficeTaskStore, 'create' | 'update'>
}

/** D105: the brief + send + failure note, shared by a new task and a backlog task the person starts. */
export interface OfficeBriefDeps {
  readonly tasks: Pick<OfficeTaskStore, 'update'>
  /** The PM session id, if one exists after advisers were ensured. */
  readonly findPm: () => string | undefined
  /** The brief for a stored task, built from the workflow (handoff targets, reviewer, repo). */
  readonly brief: (task: OfficeTask) => string
  /** D102: sends a step and records it as the task's last step (Retry sends it again). */
  readonly sendStep: (taskId: string, sessionId: string, label: string, text: string) => Promise<void>
}

/**
 * Sends a stored task's brief to PM and records it as the task's last step.
 *
 * A failed send is not hidden: the task keeps a note saying so and the caller (or the person) gets an error, because a
 * task the Tech Lead never saw must not look delivered.
 */
export async function sendBriefToPm(deps: OfficeBriefDeps, task: OfficeTask): Promise<void> {
  const pm = deps.findPm()
  if (pm === undefined) throw new Error('The PM session could not be started.')
  await deps.tasks.update(task.id, { note: 'Sent to PM' })
  try {
    await deps.sendStep(task.id, pm, 'Brief to PM', deps.brief(task))
  } catch (error) {
    await deps.tasks.update(task.id, { note: `Could not reach PM: ${errorMessage(error)}` })
    throw new Error(`Could not send the task to PM: ${errorMessage(error)}`)
  }
}

/**
 * Stores the person's task and hands it to PM.
 *
 * It stays 'planning' (the Tech Lead splits it itself; 'assigned' would mean a developer already owns it) and gets a
 * note so the task log shows where it went.
 */
export async function submitTaskToPm(
  deps: OfficeSubmitTaskDeps,
  input: OfficeSubmitTaskInput
): Promise<OfficeTask> {
  await deps.ensureAdvisors()
  // D106: a task may span several repos; repoId is always the first one (the store keeps the same order).
  const repoIds = input.repoIds ?? (input.repoId !== undefined ? [input.repoId] : [])
  const first = repoIds[0]
  const task = await deps.tasks.create({
    title: input.title,
    description: input.description,
    origin: 'user',
    ...(input.ticketId !== undefined ? { ticketId: input.ticketId } : {}),
    ...(input.intent !== undefined ? { intent: input.intent } : {}),
    ...(input.testRef !== undefined ? { testRef: input.testRef } : {}),
    ...(input.acceptance !== undefined ? { acceptance: input.acceptance } : {}),
    ...(first !== undefined ? { repoId: first } : {}),
    ...(repoIds.length > 1 ? { repoIds } : {}),
    ...(input.flowRouteId !== undefined ? { flowRouteId: input.flowRouteId } : {}),
    ...(input.flowRoute !== undefined ? { flowRoute: input.flowRoute } : {}),
    ...(input.flowVersion !== undefined ? { flowVersion: input.flowVersion } : {})
  })
  await sendBriefToPm(deps, task)
  return task
}

/** Backward-compatible alias kept for tests/importers that still reference the old symbol. */
export const sendBriefToTechLead = sendBriefToPm
/** Backward-compatible alias kept for tests/importers that still reference the old symbol. */
export const submitTaskToTechLead = submitTaskToPm

/** What saving and reading a completion report needs; injected so the file rule is tested without Electron. */
export interface OfficeReportDeps {
  readonly reportsDir: string
  readonly join: (...parts: string[]) => string
  readonly readFile: (path: string) => Promise<string | null>
  readonly writeFile: (path: string, text: string) => Promise<void>
  readonly mkdir: (path: string) => Promise<void>
  readonly tasks: Pick<OfficeTaskStore, 'get' | 'update'>
  readonly now: () => number
  /** Kept for callers; D145 no longer desktop-notifies on a completion report (Question hub only). */
  readonly notify: (title: string, body: string) => void
  /** Kept for callers; D145 no longer plays office-report on save. */
  readonly reportSound: () => boolean
  /** Kept for callers; D145 no longer plays office-report on save. */
  readonly playSound: (event: 'office-report') => void
  /** D119: a test-only PASS with a ticket raises the Jira confirm next. */
  readonly expectsJiraConfirm?: (task: OfficeTask) => boolean
}

/**
 * D102: writes the completion report to reports/<task id>.md and marks it unread on the task (the inbox dot).
 * D145: does not sound or desktop-notify — only the Question hub notifies the person. The summary is what the inbox
 * shows without reading the file; a report that is only headings falls back to the task title so the row is never blank.
 */
export async function saveTaskReport(deps: OfficeReportDeps, taskId: string, markdown: string): Promise<void> {
  const task = await deps.tasks.get(taskId)
  if (task === undefined) throw new Error(`No task with id ${taskId}.`)
  const text = markdown.trim()
  if (text.length === 0) throw new Error('A report needs its text.')
  await deps.mkdir(deps.reportsDir)
  await deps.writeFile(deps.join(deps.reportsDir, `${officeFileId(taskId)}.md`), `${text}\n`)
  await deps.tasks.update(taskId, {
    report: { summary: reportSummary(text) || task.title, at: deps.now(), read: false },
    note: 'Report ready'
  })
}

/** D102: the report's markdown, and the inbox dot goes away. A task without a report says so instead of failing. */
export async function readTaskReport(
  deps: Pick<OfficeReportDeps, 'reportsDir' | 'join' | 'readFile' | 'tasks'>,
  taskId: string
): Promise<string> {
  const text = await deps.readFile(deps.join(deps.reportsDir, `${officeFileId(taskId)}.md`))
  if (text === null) return 'No report for this task.'
  const task = await deps.tasks.get(taskId)
  if (task?.report !== undefined && !task.report.read) {
    await deps.tasks.update(taskId, { report: { ...task.report, read: true } })
  }
  return text
}
