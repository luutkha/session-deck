// Office mode (D101, D102, D103): the Office task store's pure rules. The Tech Lead owns one list of tasks and moves
// each one through planning -> assigned -> in-progress -> review -> done; D102 adds where a task came from, its parent,
// its repo, the hold state, its last step (Retry) and the completion report; D103 adds the advisers consulted for it and
// the Tester's verdict. No IO here, only parsing the stored file, adding a task and patching one.
import { isRecord } from '../../shared/guards'
import type {
  OfficeTask,
  OfficeTaskCreateInput,
  OfficeTaskPatch
} from './officeContract'
import type {
  OfficeAdvisorRole,
  OfficeTaskOrigin,
  OfficeTaskReport,
  OfficeTaskStep,
  OfficeTaskStatus,
  OfficeTestResult
} from '../../shared/officeTypes'
import { isAdvisorRole } from '../../shared/officeTypes'

export const TASK_TITLE_MAX = 120
export const TASK_DESCRIPTION_MAX = 8000
export const TASK_NOTE_MAX = 1000
/** Only the newest notes survive: the log is for humans, not an audit trail. */
export const TASK_NOTES_MAX = 50
/** A ceiling so the file and the Tech Lead's prompt stay small; finished tasks make room first. */
export const TASKS_MAX = 300
/** D102: ids of a parent task or a repo stay short; a step prompt may be a whole brief. */
export const TASK_ID_MAX = 100
export const TASK_STEP_LABEL_MAX = 120
export const TASK_STEP_PROMPT_MAX = 20000
export const TASK_REPORT_SUMMARY_MAX = 500
/** D103: no office has this many advisers, so the cap only guards against a hand-edited file. */
export const TASK_CONSULTED_MAX = 20
/** D103: the Tester's verdict is evidence, not a report: a short paragraph is enough. */
export const TASK_TEST_SUMMARY_MAX = 2000

export const TASK_STATUSES: readonly OfficeTaskStatus[] = [
  'planning',
  'assigned',
  'in-progress',
  'pending-question',
  'review',
  'done',
  'cancelled'
]

export function isTaskStatus(value: unknown): value is OfficeTaskStatus {
  return typeof value === 'string' && TASK_STATUSES.includes(value as OfficeTaskStatus)
}

/** A task nobody works on any more: it may never go back to an active status. */
function isFinishedTask(task: OfficeTask): boolean {
  return task.status === 'done' || task.status === 'cancelled'
}

/** D102: 'user' is the default, so an old file (no origin) is still the person's own work. */
function parseOrigin(value: unknown): OfficeTaskOrigin {
  return value === 'techlead' ? 'techlead' : 'user'
}

/** A stored id (parent task, repo): trimmed and capped; empty means absent. */
function parseId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const id = value.trim().slice(0, TASK_ID_MAX)
  return id.length > 0 ? id : undefined
}

/** A stored hold status: never 'pending-question' (that would be a hold with no way back). */
function parseHeldFrom(value: unknown): OfficeTaskStatus | undefined {
  if (!isTaskStatus(value) || value === 'pending-question') return undefined
  return value
}

/** A stored Retry step, or undefined when any part of it is broken (the task itself stays). */
function parseStep(value: unknown): OfficeTaskStep | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.sessionId !== 'string' || typeof value.label !== 'string' || typeof value.prompt !== 'string') {
    return undefined
  }
  if (typeof value.at !== 'number' || !Number.isFinite(value.at)) return undefined
  const sessionId = value.sessionId.trim()
  const label = value.label.trim().slice(0, TASK_STEP_LABEL_MAX)
  if (sessionId.length === 0 || label.length === 0 || value.prompt.trim().length === 0) return undefined
  return { sessionId, label, prompt: value.prompt.slice(0, TASK_STEP_PROMPT_MAX), at: value.at }
}

/** A stored completion report, or undefined when it is broken (the task itself stays). */
function parseReport(value: unknown): OfficeTaskReport | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.summary !== 'string') return undefined
  if (typeof value.at !== 'number' || !Number.isFinite(value.at)) return undefined
  const summary = value.summary.trim().slice(0, TASK_REPORT_SUMMARY_MAX)
  if (summary.length === 0) return undefined
  return { summary, at: value.at, read: value.read === true }
}

/**
 * D103: the advisers stored for a task, in order and without repeats. An unknown role or a non-array is dropped
 * silently: the task is still useful without the list.
 */
function parseConsulted(value: unknown): readonly OfficeAdvisorRole[] | undefined {
  if (!Array.isArray(value)) return undefined
  const roles: OfficeAdvisorRole[] = []
  for (const entry of value) {
    if (!isAdvisorRole(entry) || roles.includes(entry)) continue
    roles.push(entry)
    if (roles.length === TASK_CONSULTED_MAX) break
  }
  return roles.length > 0 ? roles : undefined
}

/** D103: the Tester's stored verdict, or undefined when any part is broken (the task itself stays). */
function parseTest(value: unknown): OfficeTestResult | undefined {
  if (!isRecord(value)) return undefined
  if (value.verdict !== 'pass' && value.verdict !== 'fail') return undefined
  if (typeof value.summary !== 'string') return undefined
  if (typeof value.at !== 'number' || !Number.isFinite(value.at)) return undefined
  const summary = value.summary.trim().slice(0, TASK_TEST_SUMMARY_MAX)
  if (summary.length === 0) return undefined
  return { verdict: value.verdict, summary, at: value.at }
}

/** One parsed stored entry, or null when it is broken: a bad entry is dropped, never the whole file. */
function parseTask(raw: unknown): OfficeTask | null {
  if (!isRecord(raw)) return null
  const { id, title, description, status, developerSession, createdAt, updatedAt } = raw

  if (typeof id !== 'string' || id.trim().length === 0) return null
  if (typeof title !== 'string' || title.trim().length === 0) return null
  if (typeof description !== 'string') return null
  if (!isTaskStatus(status)) return null
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return null
  if (developerSession !== undefined && developerSession !== null && typeof developerSession !== 'string') return null

  const storedNotes: string[] = []
  if (raw.notes !== undefined && raw.notes !== null) {
    if (!Array.isArray(raw.notes)) return null
    for (const note of raw.notes) {
      if (typeof note !== 'string') return null
      storedNotes.push(note)
    }
  }

  const notes = storedNotes
    .map((note) => note.trim().slice(0, TASK_NOTE_MAX))
    .filter((note) => note.length > 0)
    .slice(-TASK_NOTES_MAX)
  const session = typeof developerSession === 'string' ? developerSession.trim() : ''
  // An old file written before updatedAt existed is still usable: the creation time is the best guess.
  const safeUpdatedAt = typeof updatedAt === 'number' && Number.isFinite(updatedAt) ? updatedAt : createdAt

  const parentId = parseId(raw.parentId)
  const repoId = parseId(raw.repoId)
  const heldFrom = parseHeldFrom(raw.heldFrom)
  const lastStep = parseStep(raw.lastStep)
  const report = parseReport(raw.report)
  const consulted = parseConsulted(raw.consulted)
  const test = parseTest(raw.test)

  return {
    id: id.trim(),
    title: title.trim().slice(0, TASK_TITLE_MAX),
    description: description.trim().slice(0, TASK_DESCRIPTION_MAX),
    status,
    ...(session.length > 0 ? { developerSession: session } : {}),
    notes,
    createdAt,
    updatedAt: safeUpdatedAt,
    origin: parseOrigin(raw.origin),
    ...(parentId !== undefined ? { parentId } : {}),
    ...(repoId !== undefined ? { repoId } : {}),
    ...(heldFrom !== undefined ? { heldFrom } : {}),
    ...(lastStep !== undefined ? { lastStep } : {}),
    ...(report !== undefined ? { report } : {}),
    ...(consulted !== undefined ? { consulted } : {}),
    ...(test !== undefined ? { test } : {})
  }
}

/**
 * Trims an oversized parsed list to TASKS_MAX. Parsing must never fail a file, so when every task is active the
 * oldest one goes; adding a task refuses instead (see addTask) so an active task is never lost by the Tech Lead.
 */
function capParsedTasks(tasks: readonly OfficeTask[]): readonly OfficeTask[] {
  if (tasks.length <= TASKS_MAX) return tasks
  const next = [...tasks]
  while (next.length > TASKS_MAX) {
    const oldestFinished = next.findIndex(isFinishedTask)
    if (oldestFinished >= 0) next.splice(oldestFinished, 1)
    else next.shift()
  }
  return next
}

/**
 * The parsed JSON of the Office tasks file (`{ version: 1, tasks: [...] }`). Anything else is empty; broken entries
 * are dropped one by one.
 */
export function parseTasks(raw: unknown): readonly OfficeTask[] {
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.tasks)) return []
  const tasks = raw.tasks.map(parseTask).filter((task): task is OfficeTask => task !== null)
  return capParsedTasks(tasks)
}

/** The file text: versioned, readable, with a trailing newline so the file ends like every other one here. */
export function serializeTasks(tasks: readonly OfficeTask[]): string {
  return `${JSON.stringify({ version: 1, tasks }, null, 2)}\n`
}

/** Adds one task at the end (newest) as 'planning' after validating and normalising what the Tech Lead gave. */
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
  const repoId = parseId(input.repoId)

  const task: OfficeTask = {
    id,
    title: input.title.trim().slice(0, TASK_TITLE_MAX),
    description: description.trim().slice(0, TASK_DESCRIPTION_MAX),
    status: 'planning',
    notes: [],
    createdAt: now,
    updatedAt: now,
    // The tool path makes sub-tasks; the person's New task form passes 'user'.
    origin: input.origin === 'user' ? 'user' : 'techlead',
    ...(parentId !== undefined ? { parentId } : {}),
    ...(repoId !== undefined ? { repoId } : {})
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

/**
 * Applies the Tech Lead's patch: status, developer session, hold state, last step, report, repo, one consulted adviser,
 * the Tester's verdict and/or one note. A finished task cannot be reopened (that would lose why it ended); a blank
 * developer session or repo clears it.
 */
export function patchTask(
  list: readonly OfficeTask[],
  id: string,
  patch: OfficeTaskPatch,
  now: number
): { readonly list: readonly OfficeTask[]; readonly task: OfficeTask } {
  const current = list.find((task) => task.id === id)
  if (current === undefined) throw new Error(`No task with id ${id}.`)

  if (patch.status !== undefined) {
    if (!isTaskStatus(patch.status)) throw new Error(`Unknown task status ${String(patch.status)}.`)
    if (isFinishedTask(current) && patch.status !== current.status) {
      throw new Error(`Task ${current.id} is ${current.status} and cannot be reopened.`)
    }
  }

  const note = typeof patch.note === 'string' ? patch.note.trim().slice(0, TASK_NOTE_MAX) : ''
  const notes = note.length > 0 ? [...current.notes, note].slice(-TASK_NOTES_MAX) : current.notes

  let developerSession = current.developerSession
  if (patch.developerSession !== undefined) {
    developerSession = typeof patch.developerSession === 'string' ? patch.developerSession.trim() : ''
  }

  let repoId = current.repoId
  if (patch.repoId !== undefined) {
    repoId = typeof patch.repoId === 'string' ? patch.repoId.trim().slice(0, TASK_ID_MAX) : ''
  }

  // D102: going on hold remembers where from, so answering every question can put the task back there.
  const status = patch.status ?? current.status
  let heldFrom = current.heldFrom
  if (patch.heldFrom !== undefined) {
    if (patch.heldFrom === null) {
      heldFrom = undefined
    } else if (!isTaskStatus(patch.heldFrom) || patch.heldFrom === 'pending-question') {
      throw new Error(`Cannot hold task ${current.id} from ${String(patch.heldFrom)}.`)
    } else {
      heldFrom = patch.heldFrom
    }
  } else if (patch.status === 'pending-question' && current.status !== 'pending-question') {
    heldFrom = current.status
  }

  let lastStep = current.lastStep
  if (patch.lastStep !== undefined) {
    lastStep = parseStep(patch.lastStep)
    if (lastStep === undefined) {
      throw new Error('A task step needs a session, a label, a prompt and a time.')
    }
  }

  let report = current.report
  if (patch.report !== undefined) {
    report = parseReport(patch.report)
    if (report === undefined) throw new Error('A task report needs a summary and a time.')
  }

  // D103: the task remembers who advised it, so the screen can show it; asking the same adviser twice adds nothing.
  let consulted = current.consulted
  if (patch.consulted !== undefined) {
    if (!isAdvisorRole(patch.consulted)) throw new Error(`Unknown adviser role ${String(patch.consulted)}.`)
    const roles = consulted ?? []
    consulted = roles.includes(patch.consulted) ? roles : [...roles, patch.consulted].slice(0, TASK_CONSULTED_MAX)
  }

  let test = current.test
  if (patch.test !== undefined) {
    test = parseTest(patch.test)
    if (test === undefined) throw new Error('A test result needs a verdict (pass or fail), a summary and a time.')
  }

  const task: OfficeTask = {
    id: current.id,
    title: current.title,
    description: current.description,
    status,
    ...(developerSession !== undefined && developerSession.length > 0 ? { developerSession } : {}),
    notes,
    createdAt: current.createdAt,
    updatedAt: now,
    origin: current.origin,
    ...(current.parentId !== undefined ? { parentId: current.parentId } : {}),
    ...(repoId !== undefined && repoId.length > 0 ? { repoId } : {}),
    ...(heldFrom !== undefined ? { heldFrom } : {}),
    ...(lastStep !== undefined ? { lastStep } : {}),
    ...(report !== undefined ? { report } : {}),
    ...(consulted !== undefined && consulted.length > 0 ? { consulted } : {}),
    ...(test !== undefined ? { test } : {})
  }
  return { list: list.map((item) => (item.id === current.id ? task : item)), task }
}

/** The tasks a developer could pick up: everything not done or cancelled. */
export function activeTasks(list: readonly OfficeTask[]): readonly OfficeTask[] {
  return list.filter((task) => !isFinishedTask(task))
}
