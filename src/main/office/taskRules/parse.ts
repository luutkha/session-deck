// Office task parsing: the plain values of one stored task (D102, D105, D119, D121, D122).
// Every helper drops an invalid stored value instead of throwing, so a hand-edited file never breaks the app.

import { isRecord } from '../../../shared/guards'
import type {
  OfficeTaskEvent,
  OfficeTaskIntent,
  OfficeTaskIssue,
  OfficeTaskOrigin,
  OfficeTaskPriority,
  OfficeTaskSize,
  OfficeTaskStatus
} from '../../../shared/officeTypes'
import { OFFICE_SCOPE_ITEM_MAX, OFFICE_SCOPE_MAX, OFFICE_TASK_SIZES } from '../../../shared/officeTypes'
import { isTaskStatus } from './status'
import {
  TASK_BRIEF_PATH_MAX,
  TASK_DEPENDS_MAX,
  TASK_EVENTS_MAX,
  TASK_EVENT_TEXT_MAX,
  TASK_ID_MAX,
  TASK_INTENTS,
  TASK_ISSUE_URL_MAX,
  TASK_REPO_IDS_MAX,
  TASK_TEST_REF_MAX,
  TASK_TICKET_ID_MAX
} from './limits'

/** D102: 'user' is the default, so an old file (no origin) is still the person's own work. */
export function parseOrigin(value: unknown): OfficeTaskOrigin {
  return value === 'techlead' ? 'techlead' : 'user'
}

/** A stored id (parent task, repo): trimmed and capped; empty means absent. */
export function parseId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const id = value.trim().slice(0, TASK_ID_MAX)
  return id.length > 0 ? id : undefined
}

/** Optional external ticket id: trimmed and capped. */
export function parseTicketId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const id = value.trim().slice(0, TASK_TICKET_ID_MAX)
  return id.length > 0 ? id : undefined
}

export function parseTestRef(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const ref = value.trim()
  return ref.length > 0 && ref.length <= TASK_TEST_REF_MAX && !/\s/.test(ref) ? ref : undefined
}

/** Optional routing intent: build (default) or test. */
export function parseIntent(value: unknown): OfficeTaskIntent | undefined {
  return typeof value === 'string' && TASK_INTENTS.includes(value as OfficeTaskIntent)
    ? (value as OfficeTaskIntent)
    : undefined
}

/** A stored hold status: never 'pending-question' (that would be a hold with no way back). */
export function parseHeldFrom(value: unknown): OfficeTaskStatus | undefined {
  if (!isTaskStatus(value) || value === 'pending-question') return undefined
  return value
}

/** D120: a dispatch counter; a whole number of 1 or more. */
export function parseAttempt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) return undefined
  return value
}

/** D121: the id of a route of the person's flow (same shape asFlowPlan accepts), or undefined. */
export function parseFlowRouteId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const id = value.trim()
  return /^[a-z0-9][a-z0-9-]{0,39}$/.test(id) ? id : undefined
}

/** D121: an index into a route's steps; a whole number of 0 or more. */
export function parseFlowStep(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return undefined
  return value
}

/** D122: the plan version a copied route came from; absent in older tasks = 1. */
export function parseFlowVersion(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) return undefined
  return value
}

/** D122: the PM's size, or undefined when it is not one of S, M, L. */
export function parseSize(value: unknown): OfficeTaskSize | undefined {
  return typeof value === 'string' && (OFFICE_TASK_SIZES as readonly string[]).includes(value)
    ? (value as OfficeTaskSize)
    : undefined
}

/** D122: a sub-task's declared files, trimmed, unique and capped; broken entries are dropped one by one. */
export function parseScope(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string') continue
    const item = entry.trim().slice(0, OFFICE_SCOPE_ITEM_MAX)
    if (item.length === 0 || items.includes(item)) continue
    items.push(item)
    if (items.length >= OFFICE_SCOPE_MAX) break
  }
  return items.length > 0 ? items : undefined
}

/** D122: task ids a task waits on for its scope (the same short id shape as a repo or parent). */
export function parseTaskIds(value: unknown, max: number): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const ids: string[] = []
  for (const entry of value) {
    const id = parseId(entry)
    if (id === undefined || ids.includes(id)) continue
    ids.push(id)
    if (ids.length >= max) break
  }
  return ids.length > 0 ? ids : undefined
}

/** D122: the base branch moved and the developer was told to merge it in, or undefined when broken. */
export function parseSyncBase(value: unknown): { readonly at: number; readonly base: string } | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.at !== 'number' || !Number.isFinite(value.at)) return undefined
  if (typeof value.base !== 'string' || value.base.trim().length === 0) return undefined
  return { at: value.at, base: value.base.trim().slice(0, TASK_ID_MAX) }
}

/** D120: the newest brief file path, or undefined when empty. */
export function parseBriefPath(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const path = value.trim().slice(0, TASK_BRIEF_PATH_MAX)
  return path.length > 0 ? path : undefined
}

/** D104: the stored timeline, oldest first, newest TASK_EVENTS_MAX kept; broken lines are dropped one by one. */
export function parseEvents(value: unknown): readonly OfficeTaskEvent[] | undefined {
  if (!Array.isArray(value)) return undefined
  const events: OfficeTaskEvent[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    if (typeof entry.at !== 'number' || !Number.isFinite(entry.at)) continue
    if (typeof entry.text !== 'string') continue
    const text = entry.text.trim().slice(0, TASK_EVENT_TEXT_MAX)
    if (text.length === 0) continue
    events.push({ at: entry.at, text })
  }
  return events.length > 0 ? events.slice(-TASK_EVENTS_MAX) : undefined
}

/** D104: the tasks this one waits on: stored ids, unique, never its own id; undefined when none is left. */
export function parseDependsOn(value: unknown, selfId: string): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const ids: string[] = []
  for (const entry of value) {
    const id = parseId(entry)
    if (id === undefined || id === selfId || ids.includes(id)) continue
    ids.push(id)
    if (ids.length === TASK_DEPENDS_MAX) break
  }
  return ids.length > 0 ? ids : undefined
}

/** D106: the repos a task spans, stored ids, unique and capped; the first one is repoId. */
export function parseRepoIds(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const ids: string[] = []
  for (const entry of value) {
    const id = parseId(entry)
    if (id === undefined || ids.includes(id)) continue
    ids.push(id)
    if (ids.length === TASK_REPO_IDS_MAX) break
  }
  return ids.length > 0 ? ids : undefined
}

/** D105: 0..3 as whole numbers; anything else is dropped (a task without a priority is fine). */
export function parsePriority(value: unknown): OfficeTaskPriority | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 3) return undefined
  return value as OfficeTaskPriority
}

/** D105: the imported GitHub issue: a positive whole number and an http(s) link of at most TASK_ISSUE_URL_MAX chars. */
export function parseIssue(value: unknown): OfficeTaskIssue | undefined {
  if (!isRecord(value)) return undefined
  const number = value.number
  if (typeof number !== 'number' || !Number.isInteger(number) || number <= 0) return undefined
  if (typeof value.url !== 'string') return undefined
  const url = value.url.trim()
  if (url.length === 0 || url.length > TASK_ISSUE_URL_MAX || !/^https?:\/\//i.test(url)) return undefined
  return { number, url }
}

/** D105: the moment the person marked the changes reviewed, or undefined when the time is broken. */
export function parseReviewed(value: unknown): { readonly at: number } | undefined {
  if (!isRecord(value) || typeof value.at !== 'number' || !Number.isFinite(value.at)) return undefined
  return { at: value.at }
}

/** D105: a USD amount may be 0 (no cap), never negative or infinite. */
export function parseBudgetUsd(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined
  return value
}

