// Office mode (D105, D106, D119, D120): the IPC guards of the New task form, the Jira import and the saved templates.

import { isRecord } from '../../../shared/guards'
import type { OfficeSubmitOptions, OfficeTaskPriority, OfficeTaskTemplate } from '../../../shared/officeTypes'
import { OFFICE_ACCEPTANCE_MAX, OFFICE_CRITERION_MAX, OFFICE_JIRA_IMPORT_MAX, OFFICE_JIRA_TICKET_RE } from '../../../shared/officeTypes'

// ---- D105: the backlog, priorities and the release notes range ---------------------------------------------------

/** The IPC guard for the New task form's extras: null is none, and only the known fields are accepted. */
export function asSubmitOptions(raw: unknown): OfficeSubmitOptions {
  if (raw === null || raw === undefined) return {}
  if (!isRecord(raw)) throw new Error('Task options must be an object.')
  const unknown = Object.keys(raw).filter(
    (key) =>
      key !== 'backlog' &&
      key !== 'priority' &&
      key !== 'repoIds' &&
      key !== 'ticketId' &&
      key !== 'intent' &&
      key !== 'testRef' &&
      key !== 'acceptance'
  )
  if (unknown.length > 0) throw new Error(`Unknown task options: ${unknown.join(', ')}.`)
  if (raw.backlog !== undefined && typeof raw.backlog !== 'boolean') {
    throw new Error('The backlog option must be true or false.')
  }
  const priority = raw.priority === undefined ? undefined : asTaskPriority(raw.priority)
  const repoIds = raw.repoIds === undefined ? undefined : asSubmitRepoIds(raw.repoIds)
  const ticketId = raw.ticketId === undefined ? undefined : asSubmitTicketId(raw.ticketId)
  const intent = raw.intent === undefined ? undefined : asSubmitIntent(raw.intent)
  const testRef = raw.testRef === undefined ? undefined : asSubmitTestRef(raw.testRef)
  const acceptance = raw.acceptance === undefined ? undefined : asAcceptance(raw.acceptance)
  return {
    ...(typeof raw.backlog === 'boolean' ? { backlog: raw.backlog } : {}),
    ...(priority !== undefined ? { priority } : {}),
    ...(repoIds !== undefined ? { repoIds } : {}),
    ...(ticketId !== undefined ? { ticketId } : {}),
    ...(intent !== undefined ? { intent } : {}),
    ...(testRef !== undefined ? { testRef } : {}),
    ...(acceptance !== undefined ? { acceptance } : {})
  }
}

/** D106: a task spans a handful of office repos; their ids are short keys, not text. */
const SUBMIT_REPO_IDS_MAX = 10
const SUBMIT_REPO_ID_MAX = 100
const SUBMIT_TICKET_ID_MAX = 80

/** D106: the repos the New task form picked: 1 to 10 ids, each short and non-empty, with no repeats. */
function asSubmitRepoIds(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) throw new Error('The task repos must be a list of 1 to 10 repo ids.')
  if (raw.length === 0 || raw.length > SUBMIT_REPO_IDS_MAX) {
    throw new Error(`The task repos must be a list of 1 to ${SUBMIT_REPO_IDS_MAX} repo ids.`)
  }
  const ids: string[] = []
  for (const entry of raw) {
    const id = typeof entry === 'string' ? entry.trim() : ''
    if (id.length === 0 || id.length > SUBMIT_REPO_ID_MAX) {
      throw new Error(`Every task repo id must be text of 1 to ${SUBMIT_REPO_ID_MAX} characters.`)
    }
    if (!ids.includes(id)) ids.push(id)
  }
  return ids
}

/** Optional external ticket id (for example SHGHL-1234). */
function asSubmitTicketId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') throw new Error('The ticket id must be text.')
  const id = raw.trim()
  if (id.length === 0) return undefined
  if (id.length > SUBMIT_TICKET_ID_MAX) {
    throw new Error(`The ticket id must be at most ${SUBMIT_TICKET_ID_MAX} characters.`)
  }
  return id
}

/** Optional routing intent for user-submitted tasks. */
function asSubmitIntent(raw: unknown): 'build' | 'test' {
  if (raw === 'build' || raw === 'test') return raw
  throw new Error('The task intent must be "build" or "test".')
}

/** D119: the branch, tag or commit a test-only task tests. A ref never contains whitespace. */
const SUBMIT_TEST_REF_MAX = 200

function asSubmitTestRef(raw: unknown): string | undefined {
  if (typeof raw !== 'string') throw new Error('The test ref must be text.')
  const ref = raw.trim()
  if (ref.length === 0) return undefined
  if (ref.length > SUBMIT_TEST_REF_MAX) {
    throw new Error(`The test ref must be at most ${SUBMIT_TEST_REF_MAX} characters.`)
  }
  if (/\s/.test(ref)) throw new Error('The test ref must not contain whitespace.')
  return ref
}

/**
 * D120: the acceptance criteria a New task form or Jarvis may pass: trimmed, empty lines dropped, at most
 * OFFICE_ACCEPTANCE_MAX items of OFFICE_CRITERION_MAX characters. Undefined when nothing criteria-like is left.
 */
export function asAcceptance(raw: unknown): readonly string[] | undefined {
  if (raw === null || raw === undefined) return undefined
  if (!Array.isArray(raw)) throw new Error('The acceptance criteria must be a list of text.')
  const criteria: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') throw new Error('Every acceptance criterion must be text.')
    const text = item.trim()
    if (text.length === 0) continue
    if (text.length > OFFICE_CRITERION_MAX) {
      throw new Error(`Every acceptance criterion must be at most ${OFFICE_CRITERION_MAX} characters.`)
    }
    criteria.push(text)
  }
  if (criteria.length > OFFICE_ACCEPTANCE_MAX) {
    throw new Error(`The acceptance criteria must be at most ${OFFICE_ACCEPTANCE_MAX} items.`)
  }
  return criteria.length > 0 ? criteria : undefined
}

/** D120: the Jira ids an import takes: 1..OFFICE_JIRA_IMPORT_MAX, each a ticket key like ABC-123, no repeats. */
export function asJiraTicketIds(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) throw new Error('The Jira ticket ids must be a list.')
  if (raw.length === 0 || raw.length > OFFICE_JIRA_IMPORT_MAX) {
    throw new Error(`Import 1 to ${OFFICE_JIRA_IMPORT_MAX} Jira tickets at a time.`)
  }
  const ids: string[] = []
  for (const item of raw) {
    const id = typeof item === 'string' ? item.trim() : ''
    if (!OFFICE_JIRA_TICKET_RE.test(id)) {
      throw new Error(`Invalid Jira ticket id "${id}": use a ticket key like ABC-123.`)
    }
    if (!ids.includes(id)) ids.push(id)
  }
  return ids
}

/** D105: 0 = none, 1 = low, 2 = normal, 3 = high; a fractional or larger value is a bug, not a priority. */
export function asTaskPriority(raw: unknown): OfficeTaskPriority {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > 3) {
    throw new Error('A task priority must be 0, 1, 2 or 3.')
  }
  return raw as OfficeTaskPriority
}

export const RELEASE_DAYS_MIN = 1
export const RELEASE_DAYS_MAX = 365

/** The release notes range: whole days, 1 to a year; anything else would build notes for no range or all of it. */
export function asReleaseDays(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < RELEASE_DAYS_MIN || raw > RELEASE_DAYS_MAX) {
    throw new Error(
      `The release notes range must be a whole number of days from ${RELEASE_DAYS_MIN} to ${RELEASE_DAYS_MAX}.`
    )
  }
  return raw
}

// ---- D105: saved task templates (<userData>/office/templates.json) -----------------------------------------------

/** The newest templates kept: a list long enough to be useful, short enough to read. */
export const TEMPLATES_MAX = 50
const TEMPLATE_ID_MAX = 100
const TEMPLATE_TITLE_MAX = 120
const TEMPLATE_DESCRIPTION_MAX = 8000
const TEMPLATE_REPO_ID_MAX = 100

/** One stored template, or null when it lacks what the New task form needs (an id and a title). */
function parseTaskTemplate(raw: unknown): OfficeTaskTemplate | null {
  if (!isRecord(raw)) return null
  if (typeof raw.id !== 'string' || raw.id.trim().length === 0 || raw.id.trim().length > TEMPLATE_ID_MAX) return null
  if (typeof raw.title !== 'string' || raw.title.trim().length === 0) return null
  if (typeof raw.description !== 'string') return null
  const repoId = typeof raw.repoId === 'string' ? raw.repoId.trim().slice(0, TEMPLATE_REPO_ID_MAX) : ''
  const priority =
    typeof raw.priority === 'number' && Number.isInteger(raw.priority) && raw.priority >= 0 && raw.priority <= 3
      ? (raw.priority as OfficeTaskPriority)
      : undefined
  return {
    id: raw.id.trim(),
    title: raw.title.trim().slice(0, TEMPLATE_TITLE_MAX),
    description: raw.description.trim().slice(0, TEMPLATE_DESCRIPTION_MAX),
    ...(repoId.length > 0 ? { repoId } : {}),
    ...(priority !== undefined ? { priority } : {})
  }
}

/**
 * The parsed templates file (`{ version: 1, templates: [...] }`). Broken entries are dropped one by one: a hand-edited
 * file must not stop the New task form from opening.
 */
export function parseTaskTemplates(raw: unknown): readonly OfficeTaskTemplate[] {
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.templates)) return []
  const templates: OfficeTaskTemplate[] = []
  for (const entry of raw.templates) {
    const template = parseTaskTemplate(entry)
    if (template !== null) templates.push(template)
  }
  return templates.slice(-TEMPLATES_MAX)
}

/** The file text: versioned, 2-space JSON, trailing newline (the shape of every Office file). */
export function serializeTaskTemplates(templates: readonly OfficeTaskTemplate[]): string {
  return `${JSON.stringify({ version: 1, templates: templates.slice(-TEMPLATES_MAX) }, null, 2)}\n`
}
