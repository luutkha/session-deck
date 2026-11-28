// Office mode (D101): the Office task store's pure rules. The Tech Lead owns one list of tasks and moves each one
// through planning -> assigned -> in-progress -> review -> done; no IO here, only parsing the stored file, adding a
// task and patching one (status, developer, note).
import { isRecord } from '../../shared/guards'
import type { OfficeTask, OfficeTaskStatus } from './officeContract'

export const TASK_TITLE_MAX = 120
export const TASK_DESCRIPTION_MAX = 8000
export const TASK_NOTE_MAX = 1000
/** Only the newest notes survive: the log is for humans, not an audit trail. */
export const TASK_NOTES_MAX = 50
/** A ceiling so the file and the Tech Lead's prompt stay small; finished tasks make room first. */
export const TASKS_MAX = 300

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

  return {
    id: id.trim(),
    title: title.trim().slice(0, TASK_TITLE_MAX),
    description: description.trim().slice(0, TASK_DESCRIPTION_MAX),
    status,
    ...(session.length > 0 ? { developerSession: session } : {}),
    notes,
    createdAt,
    updatedAt: safeUpdatedAt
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
  input: { readonly title: string; readonly description: string },
  id: string,
  now: number
): { readonly list: readonly OfficeTask[]; readonly task: OfficeTask } {
  if (typeof input.title !== 'string' || input.title.trim().length === 0) {
    throw new Error('A task needs a title.')
  }
  const description = typeof input.description === 'string' ? input.description : ''

  const task: OfficeTask = {
    id,
    title: input.title.trim().slice(0, TASK_TITLE_MAX),
    description: description.trim().slice(0, TASK_DESCRIPTION_MAX),
    status: 'planning',
    notes: [],
    createdAt: now,
    updatedAt: now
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
 * Applies the Tech Lead's patch: status, developer session and/or one note. A finished task cannot be reopened
 * (that would lose why it ended); a blank developer session clears the assignment.
 */
export function patchTask(
  list: readonly OfficeTask[],
  id: string,
  patch: { readonly status?: OfficeTaskStatus; readonly developerSession?: string; readonly note?: string },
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

  const task: OfficeTask = {
    id: current.id,
    title: current.title,
    description: current.description,
    status: patch.status ?? current.status,
    ...(developerSession !== undefined && developerSession.length > 0 ? { developerSession } : {}),
    notes,
    createdAt: current.createdAt,
    updatedAt: now
  }
  return { list: list.map((item) => (item.id === current.id ? task : item)), task }
}

/** The tasks a developer could pick up: everything not done or cancelled. */
export function activeTasks(list: readonly OfficeTask[]): readonly OfficeTask[] {
  return list.filter((task) => !isFinishedTask(task))
}
