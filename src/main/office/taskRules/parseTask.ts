// Office task parsing: one stored task into a safe shape and the task list of the stored file (D101-D106).
// A broken entry is dropped one by one; parsing must never fail a whole file, so nothing here throws.

import { isRecord } from '../../../shared/guards'
import type { OfficeTask } from '../officeContract'
import { isAdvisorRole } from '../../../shared/officeTypes'
import {
  parseAttempt,
  parseBriefPath,
  parseBudgetUsd,
  parseDependsOn,
  parseEvents,
  parseFlowRouteId,
  parseFlowStep,
  parseFlowVersion,
  parseHeldFrom,
  parseId,
  parseIntent,
  parseIssue,
  parseOrigin,
  parsePriority,
  parseRepoIds,
  parseReviewed,
  parseScope,
  parseSize,
  parseSyncBase,
  parseTaskIds,
  parseTestRef,
  parseTicketId
} from './parse'
import {
  parseAcceptance,
  parseConsulted,
  parseLanded,
  parsePaused,
  parsePlan,
  parsePr,
  parseQueuedDeveloper,
  parseReport,
  parseReview,
  parseRisk,
  parseStuck,
  parseStep,
  parseTest
} from './parseRecords'
import { parseFlowRoute } from './parseFlow'
import { isFinishedTask, isTaskStatus } from './status'
import {
  TASK_DEPENDS_MAX,
  TASK_DESCRIPTION_MAX,
  TASK_NOTE_MAX,
  TASK_NOTES_MAX,
  TASK_TITLE_MAX,
  TASKS_MAX
} from './limits'

/** One parsed stored entry, or null when it is broken: a bad entry is dropped, never the whole file. */
function parseTask(raw: unknown): OfficeTask | null {
  if (!isRecord(raw)) return null
  const { id, title, description, status, developerSession, testerSession, createdAt, updatedAt } = raw

  if (typeof id !== 'string' || id.trim().length === 0) return null
  if (typeof title !== 'string' || title.trim().length === 0) return null
  if (typeof description !== 'string') return null
  if (!isTaskStatus(status)) return null
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return null
  if (developerSession !== undefined && developerSession !== null && typeof developerSession !== 'string') return null
  if (testerSession !== undefined && testerSession !== null && typeof testerSession !== 'string') return null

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
  const tester = typeof testerSession === 'string' ? testerSession.trim() : ''
  // An old file written before updatedAt existed is still usable: the creation time is the best guess.
  const safeUpdatedAt = typeof updatedAt === 'number' && Number.isFinite(updatedAt) ? updatedAt : createdAt

  const parentId = parseId(raw.parentId)
  const ticketId = parseTicketId(raw.ticketId)
  const testRef = parseTestRef(raw.testRef)
  const intent = parseIntent(raw.intent)
  const ownerRole =
    typeof raw.ownerRole === 'string' && isAdvisorRole(raw.ownerRole) ? raw.ownerRole : undefined
  // D106: repoIds says what the task spans, so its first id is the one repoId shows (they never disagree).
  const storedRepoIds = parseRepoIds(raw.repoIds)
  const repoId = storedRepoIds !== undefined ? storedRepoIds[0] : parseId(raw.repoId)
  // One repo needs no list: repoId already says it.
  const repoIds = storedRepoIds !== undefined && storedRepoIds.length > 1 ? storedRepoIds : undefined
  const heldFrom = parseHeldFrom(raw.heldFrom)
  const lastStep = parseStep(raw.lastStep)
  const report = parseReport(raw.report)
  const consulted = parseConsulted(raw.consulted)
  const test = parseTest(raw.test)
  // D104: the timeline, dependencies, plan and merge record are optional: an old file without them stays valid.
  const taskId = id.trim()
  const events = parseEvents(raw.events)
  const dependsOn = parseDependsOn(raw.dependsOn, taskId)
  const plan = parsePlan(raw.plan)
  const landed = parseLanded(raw.landed)
  // D105: the pause, priority, issue, review mark, own cap and stale-test flag are optional too.
  // A finished task is never paused: its status already says nobody will continue it.
  const paused = status === 'done' || status === 'cancelled' ? undefined : parsePaused(raw.paused)
  const priority = parsePriority(raw.priority)
  const issue = parseIssue(raw.issue)
  const reviewed = parseReviewed(raw.reviewed)
  const budgetUsd = parseBudgetUsd(raw.budgetUsd)
  const testStale = raw.testStale === true
  const stuck = parseStuck(raw.stuck)
  // D120: the quality, review, PR and dispatch fields are optional too.
  const acceptance = parseAcceptance(raw.acceptance)
  const review = parseReview(raw.review)
  const pr = parsePr(raw.pr)
  const attempt = parseAttempt(raw.attempt)
  const queuedDeveloper = parseQueuedDeveloper(raw.queuedDeveloper)
  const briefPath = parseBriefPath(raw.briefPath)
  const budgetWarned = raw.budgetWarned === true
  // D121: the person's flow route the task follows and the step in progress are optional too.
  const flowRouteId = parseFlowRouteId(raw.flowRouteId)
  const flowStep = parseFlowStep(raw.flowStep)
  // D122: the copied route, size, scope, risk and cost fields are optional; a broken one is dropped alone.
  const flowRoute = parseFlowRoute(raw.flowRoute)
  const flowVersion = parseFlowVersion(raw.flowVersion)
  const size = parseSize(raw.size)
  const scope = parseScope(raw.scope)
  const scopeWait = parseTaskIds(raw.scopeWait, TASK_DEPENDS_MAX)
  const risk = parseRisk(raw.risk)
  const syncBase = parseSyncBase(raw.syncBase)
  const adviserCostUsd = parseBudgetUsd(raw.adviserCostUsd)

  return {
    id: taskId,
    title: title.trim().slice(0, TASK_TITLE_MAX),
    description: description.trim().slice(0, TASK_DESCRIPTION_MAX),
    status,
    ...(session.length > 0 ? { developerSession: session } : {}),
    ...(tester.length > 0 ? { testerSession: tester } : {}),
    ...(ticketId !== undefined ? { ticketId } : {}),
    ...(testRef !== undefined ? { testRef } : {}),
    ...(intent !== undefined ? { intent } : {}),
    ...(ownerRole !== undefined ? { ownerRole } : {}),
    notes,
    createdAt,
    updatedAt: safeUpdatedAt,
    origin: parseOrigin(raw.origin),
    ...(parentId !== undefined ? { parentId } : {}),
    ...(repoId !== undefined ? { repoId } : {}),
    ...(repoIds !== undefined ? { repoIds } : {}),
    ...(heldFrom !== undefined ? { heldFrom } : {}),
    ...(lastStep !== undefined ? { lastStep } : {}),
    ...(report !== undefined ? { report } : {}),
    ...(consulted !== undefined ? { consulted } : {}),
    ...(test !== undefined ? { test } : {}),
    ...(events !== undefined ? { events } : {}),
    ...(dependsOn !== undefined ? { dependsOn } : {}),
    ...(plan !== undefined ? { plan } : {}),
    ...(landed !== undefined ? { landed } : {}),
    ...(paused !== undefined ? { paused } : {}),
    ...(priority !== undefined ? { priority } : {}),
    ...(issue !== undefined ? { issue } : {}),
    ...(reviewed !== undefined ? { reviewed } : {}),
    ...(budgetUsd !== undefined ? { budgetUsd } : {}),
    ...(testStale ? { testStale } : {}),
    ...(stuck !== undefined ? { stuck } : {}),
    ...(acceptance !== undefined ? { acceptance } : {}),
    ...(review !== undefined ? { review } : {}),
    ...(pr !== undefined ? { pr } : {}),
    ...(attempt !== undefined ? { attempt } : {}),
    ...(queuedDeveloper !== undefined ? { queuedDeveloper } : {}),
    ...(briefPath !== undefined ? { briefPath } : {}),
    ...(budgetWarned ? { budgetWarned } : {}),
    ...(flowRouteId !== undefined ? { flowRouteId } : {}),
    ...(flowStep !== undefined ? { flowStep } : {}),
    ...(flowRoute !== undefined ? { flowRoute } : {}),
    ...(flowVersion !== undefined ? { flowVersion } : {}),
    ...(size !== undefined ? { size } : {}),
    ...(scope !== undefined ? { scope } : {}),
    ...(scopeWait !== undefined ? { scopeWait } : {}),
    ...(risk !== undefined ? { risk } : {}),
    ...(syncBase !== undefined ? { syncBase } : {}),
    ...(adviserCostUsd !== undefined ? { adviserCostUsd } : {})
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

