// Office mode (D101, D102, D103, D104, D105, D106): the Office task store's pure rules. The Tech Lead owns one list of
// tasks and moves each one through planning -> assigned -> in-progress -> review -> done; D102 adds where a task came
// from, its parent, its repo, the hold state, its last step (Retry) and the completion report; D103 adds the advisers
// consulted for it and the Tester's verdict; D104 adds the timeline, dependencies, the plan and the landing record;
// D105 adds the backlog, the pause, the priority, the imported issue, the review mark, the spend cap and the stale
// test; D106 adds the extra repos of a task that spans several. No IO here, only parsing the stored file, adding a task
// and patching one.
import { isRecord } from '../../shared/guards'
import type {
  OfficeTask,
  OfficeTaskCreateInput,
  OfficeTaskPatch
} from './officeContract'
import type {
  OfficeAdvisorRole,
  OfficeCommandRun,
  OfficeCriterionResult,
  OfficeFlowRoute,
  OfficeFlowStep,
  OfficeQueuedDeveloper,
  OfficeReviewFinding,
  OfficeReviewResult,
  OfficeTaskEvent,
  OfficeTaskIssue,
  OfficeTaskIntent,
  OfficeTaskLanded,
  OfficeTaskOrigin,
  OfficeTaskPaused,
  OfficeTaskPlan,
  OfficeTaskPr,
  OfficeTaskPriority,
  OfficeTaskReport,
  OfficeTaskRisk,
  OfficeTaskSize,
  OfficeTaskStep,
  OfficeTaskStatus,
  OfficeTaskStuck,
  OfficeTestResult
} from '../../shared/officeTypes'
import {
  isAdvisorRole,
  OFFICE_ACCEPTANCE_MAX,
  OFFICE_COMMAND_OUTPUT_MAX,
  OFFICE_CRITERION_MAX,
  OFFICE_DEVELOPER_AGENTS,
  OFFICE_EFFORTS,
  OFFICE_FLOW_NOTE_MAX,
  OFFICE_FLOW_STEPS_MAX,
  OFFICE_FLOW_STEP_KINDS,
  OFFICE_REVIEW_SEVERITIES,
  OFFICE_SCOPE_ITEM_MAX,
  OFFICE_SCOPE_MAX,
  OFFICE_TASK_SIZES
} from '../../shared/officeTypes'

export const TASK_TITLE_MAX = 120
export const TASK_DESCRIPTION_MAX = 8000
export const TASK_NOTE_MAX = 1000
/** Only the newest notes survive: the log is for humans, not an audit trail. */
export const TASK_NOTES_MAX = 50
/** A ceiling so the file and the Tech Lead's prompt stay small; finished tasks make room first. */
export const TASKS_MAX = 300
/** D102: ids of a parent task or a repo stay short; a step prompt may be a whole brief. */
export const TASK_ID_MAX = 100
/** D106: a task touches a handful of repos, not the whole workspace. */
export const TASK_REPO_IDS_MAX = 10
export const TASK_STEP_LABEL_MAX = 120
export const TASK_STEP_PROMPT_MAX = 20000
export const TASK_REPORT_SUMMARY_MAX = 500
/** D103: no office has this many advisers, so the cap only guards against a hand-edited file. */
export const TASK_CONSULTED_MAX = 20
/** D103: the Tester's verdict is evidence, not a report: a short paragraph is enough. */
export const TASK_TEST_SUMMARY_MAX = 2000
/** D120: a review summary may be a few paragraphs; each file note is one line. */
export const TASK_REVIEW_SUMMARY_MAX = 4000
export const TASK_REVIEW_FILE_PATH_MAX = 260
export const TASK_REVIEW_FILE_NOTE_MAX = 300
export const TASK_REVIEW_FILES_MAX = 50
/** D122: findings with a severity; the note is one line, the path is a file path. */
export const TASK_REVIEW_FINDINGS_MAX = 50
export const TASK_REVIEW_FINDING_NOTE_MAX = 500
/** D122: a stored risk check keeps a short list of plain reasons. */
export const TASK_RISK_REASONS_MAX = 20
export const TASK_RISK_REASON_MAX = 300
/** D120: one acceptance result or command run per criterion/command, with short evidence. */
export const TASK_CRITERION_NOTE_MAX = 300
export const TASK_COMMAND_MAX = 500
export const TASK_TEST_EVIDENCE_MAX = 20
/** D120: a PR link is a URL and its failing check names are short. */
export const TASK_PR_URL_MAX = 500
export const TASK_PR_FAILING_MAX = 20
/** D120: the newest brief file path; a path, not a document. */
export const TASK_BRIEF_PATH_MAX = 1000
/** D104: the timeline is for the person, not an audit trail, so the newest lines survive. */
export const TASK_EVENTS_MAX = 100
export const TASK_EVENT_TEXT_MAX = 300
/** D104: a plan may hold the Tech Lead's whole approach; the feedback is the person's short note. */
export const TASK_PLAN_TEXT_MAX = 20000
export const TASK_PLAN_FEEDBACK_MAX = 4000
export const TASK_LANDED_MESSAGE_MAX = 500
/** D104: a hand-edited file cannot make a task wait on an endless list (the tool refuses unknown ids anyway). */
export const TASK_DEPENDS_MAX = 20
/** D105: a GitHub issue link is a URL, not a paragraph. */
export const TASK_ISSUE_URL_MAX = 500
export const TASK_TICKET_ID_MAX = 80
const TASK_INTENTS: readonly OfficeTaskIntent[] = ['build', 'test']
const TASK_STUCK_MESSAGE_MAX = 500

export const TASK_STATUSES: readonly OfficeTaskStatus[] = [
  'backlog',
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

/**
 * A status a task can work in again: neither finished, nor a hold (a hold needs a question to come back from), nor the
 * backlog (only the person's Start puts a backlog task to work).
 */
function isActiveStatus(status: OfficeTaskStatus): boolean {
  return status !== 'done' && status !== 'cancelled' && status !== 'pending-question' && status !== 'backlog'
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

/** Optional external ticket id: trimmed and capped. */
function parseTicketId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const id = value.trim().slice(0, TASK_TICKET_ID_MAX)
  return id.length > 0 ? id : undefined
}

/** D119: the branch, tag or commit a test-only task tests: one git ref, no whitespace, capped. */
export const TASK_TEST_REF_MAX = 200
function parseTestRef(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const ref = value.trim()
  return ref.length > 0 && ref.length <= TASK_TEST_REF_MAX && !/\s/.test(ref) ? ref : undefined
}

/** Optional routing intent: build (default) or test. */
function parseIntent(value: unknown): OfficeTaskIntent | undefined {
  return typeof value === 'string' && TASK_INTENTS.includes(value as OfficeTaskIntent)
    ? (value as OfficeTaskIntent)
    : undefined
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

/** D120: the Tester's per-criterion results, oldest order kept, broken entries dropped one by one. */
function parseCriterionResults(value: unknown): readonly OfficeCriterionResult[] | undefined {
  if (!Array.isArray(value)) return undefined
  const results: OfficeCriterionResult[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    if (typeof entry.index !== 'number' || !Number.isInteger(entry.index) || entry.index < 0) continue
    if (typeof entry.pass !== 'boolean') continue
    if (typeof entry.note !== 'string') continue
    const note = entry.note.trim().slice(0, TASK_CRITERION_NOTE_MAX)
    results.push({ index: entry.index, pass: entry.pass, note })
    if (results.length >= TASK_TEST_EVIDENCE_MAX) break
  }
  return results.length > 0 ? results : undefined
}

/** D120: the commands the Tester ran, with their exit codes; broken entries are dropped one by one. */
function parseCommandRuns(value: unknown): readonly OfficeCommandRun[] | undefined {
  if (!Array.isArray(value)) return undefined
  const commands: OfficeCommandRun[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    if (typeof entry.command !== 'string') continue
    const command = entry.command.trim().slice(0, TASK_COMMAND_MAX)
    if (command.length === 0) continue
    if (typeof entry.exitCode !== 'number' || !Number.isInteger(entry.exitCode)) continue
    // D122: the output is the proof a pass rests on; a broken one is dropped, the command run stays.
    const output =
      typeof entry.output === 'string' && entry.output.length > 0
        ? entry.output.slice(-OFFICE_COMMAND_OUTPUT_MAX)
        : undefined
    commands.push({ command, exitCode: entry.exitCode, ...(output !== undefined ? { output } : {}) })
    if (commands.length >= TASK_TEST_EVIDENCE_MAX) break
  }
  return commands.length > 0 ? commands : undefined
}

/** D103: the Tester's stored verdict, or undefined when any part is broken (the task itself stays). */
function parseTest(value: unknown): OfficeTestResult | undefined {
  if (!isRecord(value)) return undefined
  if (value.verdict !== 'pass' && value.verdict !== 'fail') return undefined
  if (typeof value.summary !== 'string') return undefined
  if (typeof value.at !== 'number' || !Number.isFinite(value.at)) return undefined
  const summary = value.summary.trim().slice(0, TASK_TEST_SUMMARY_MAX)
  if (summary.length === 0) return undefined
  const criteria = parseCriterionResults(value.criteria)
  const commands = parseCommandRuns(value.commands)
  return {
    verdict: value.verdict,
    summary,
    at: value.at,
    ...(criteria !== undefined ? { criteria } : {}),
    ...(commands !== undefined ? { commands } : {})
  }
}

/** D120: acceptance criteria, trimmed and capped; empties are dropped. */
function parseAcceptance(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const criteria: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string') continue
    const criterion = entry.trim().slice(0, OFFICE_CRITERION_MAX)
    if (criterion.length === 0) continue
    criteria.push(criterion)
    if (criteria.length >= OFFICE_ACCEPTANCE_MAX) break
  }
  return criteria.length > 0 ? criteria : undefined
}

/** D120: the reviewer's per-file notes; broken entries are dropped one by one. */
function parseReviewFiles(
  value: unknown
): readonly { readonly path: string; readonly verdict: 'ok' | 'change'; readonly note: string }[] | undefined {
  if (!Array.isArray(value)) return undefined
  const files: { path: string; verdict: 'ok' | 'change'; note: string }[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    if (typeof entry.path !== 'string') continue
    const path = entry.path.trim().slice(0, TASK_REVIEW_FILE_PATH_MAX)
    if (path.length === 0) continue
    if (entry.verdict !== 'ok' && entry.verdict !== 'change') continue
    if (typeof entry.note !== 'string') continue
    const note = entry.note.trim().slice(0, TASK_REVIEW_FILE_NOTE_MAX)
    files.push({ path, verdict: entry.verdict, note })
    if (files.length >= TASK_REVIEW_FILES_MAX) break
  }
  return files.length > 0 ? files : undefined
}

/** D122: the reviewer's findings with their severity; broken entries are dropped one by one. */
function parseReviewFindings(value: unknown): readonly OfficeReviewFinding[] | undefined {
  if (!Array.isArray(value)) return undefined
  const findings: OfficeReviewFinding[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    if (typeof entry.path !== 'string') continue
    const path = entry.path.trim().slice(0, TASK_REVIEW_FILE_PATH_MAX)
    if (path.length === 0) continue
    if (!(OFFICE_REVIEW_SEVERITIES as readonly unknown[]).includes(entry.severity)) continue
    if (typeof entry.note !== 'string') continue
    const note = entry.note.trim().slice(0, TASK_REVIEW_FINDING_NOTE_MAX)
    findings.push({ path, severity: entry.severity as OfficeReviewFinding['severity'], note })
    if (findings.length >= TASK_REVIEW_FINDINGS_MAX) break
  }
  return findings.length > 0 ? findings : undefined
}

/** D120: the reviewer's stored verdict, or undefined when any part is broken (the task itself stays). */
function parseReview(value: unknown): OfficeReviewResult | undefined {
  if (!isRecord(value)) return undefined
  if (value.verdict !== 'approve' && value.verdict !== 'changes') return undefined
  if (typeof value.summary !== 'string') return undefined
  const summary = value.summary.trim().slice(0, TASK_REVIEW_SUMMARY_MAX)
  if (summary.length === 0) return undefined
  if (typeof value.at !== 'number' || !Number.isFinite(value.at)) return undefined
  if (!isAdvisorRole(value.by)) return undefined
  const files = parseReviewFiles(value.files)
  const findings = parseReviewFindings(value.findings)
  return {
    verdict: value.verdict,
    summary,
    at: value.at,
    by: value.by,
    ...(files !== undefined ? { files } : {}),
    ...(findings !== undefined ? { findings } : {})
  }
}

/** D120: the pull request Office opened, or undefined when any part is broken (the task itself stays). */
function parsePr(value: unknown): OfficeTaskPr | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.url !== 'string') return undefined
  const url = value.url.trim().slice(0, TASK_PR_URL_MAX)
  if (url.length === 0) return undefined
  const number = value.number
  if (typeof number !== 'number' || !Number.isInteger(number) || number <= 0) return undefined
  if (value.state !== 'open' && value.state !== 'merged' && value.state !== 'closed') return undefined
  if (value.checks !== 'pending' && value.checks !== 'pass' && value.checks !== 'fail' && value.checks !== 'none') {
    return undefined
  }
  if (typeof value.checkedAt !== 'number' || !Number.isFinite(value.checkedAt)) return undefined
  let failing: string[] | undefined
  if (Array.isArray(value.failing)) {
    failing = []
    for (const entry of value.failing) {
      if (typeof entry !== 'string') continue
      const name = entry.trim()
      if (name.length === 0) continue
      failing.push(name.slice(0, TASK_REVIEW_FILE_PATH_MAX))
      if (failing.length >= TASK_PR_FAILING_MAX) break
    }
    if (failing.length === 0) failing = undefined
  }
  return {
    url,
    number,
    state: value.state,
    checks: value.checks,
    ...(failing !== undefined ? { failing } : {}),
    checkedAt: value.checkedAt
  }
}

/** D120: a developer queued for a free slot, or undefined when broken. */
function parseQueuedDeveloper(value: unknown): OfficeQueuedDeveloper | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.name !== 'string') return undefined
  const name = value.name.trim().slice(0, TASK_TITLE_MAX)
  if (name.length === 0) return undefined
  if (typeof value.at !== 'number' || !Number.isFinite(value.at)) return undefined
  const repoId = value.repoId === undefined ? undefined : parseId(value.repoId)
  const agent =
    typeof value.agent === 'string' && (OFFICE_DEVELOPER_AGENTS as readonly string[]).includes(value.agent)
      ? (value.agent as (typeof OFFICE_DEVELOPER_AGENTS)[number])
      : undefined
  return {
    name,
    at: value.at,
    ...(repoId !== undefined ? { repoId } : {}),
    ...(agent !== undefined ? { agent } : {})
  }
}

/** D120: a dispatch counter; a whole number of 1 or more. */
function parseAttempt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) return undefined
  return value
}

/** D121: the id of a route of the person's flow (same shape asFlowPlan accepts), or undefined. */
function parseFlowRouteId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const id = value.trim()
  return /^[a-z0-9][a-z0-9-]{0,39}$/.test(id) ? id : undefined
}

/** D121: an index into a route's steps; a whole number of 0 or more. */
function parseFlowStep(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return undefined
  return value
}

/** D122: the plan version a copied route came from; absent in older tasks = 1. */
function parseFlowVersion(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) return undefined
  return value
}

/** D122: a route step from a copied route; broken parts are dropped where they are optional. */
function parseFlowRouteStep(value: unknown): OfficeFlowStep | undefined {
  if (!isRecord(value)) return undefined
  if (!(OFFICE_FLOW_STEP_KINDS as readonly unknown[]).includes(value.kind)) return undefined
  if (value.role !== undefined && !isAdvisorRole(value.role)) return undefined
  if (value.landMode !== undefined && value.landMode !== 'merge' && value.landMode !== 'pr') return undefined
  if (value.when !== undefined && value.when !== 'always' && value.when !== 'risky') return undefined
  if (
    value.timeoutMinutes !== undefined &&
    (typeof value.timeoutMinutes !== 'number' ||
      !Number.isInteger(value.timeoutMinutes) ||
      value.timeoutMinutes < 1 ||
      value.timeoutMinutes > 10080)
  ) {
    return undefined
  }
  if (value.effort !== undefined && !(OFFICE_EFFORTS as readonly unknown[]).includes(value.effort)) return undefined
  if (value.model !== undefined && typeof value.model !== 'string') return undefined
  if (value.note !== undefined && typeof value.note !== 'string') return undefined
  const note = typeof value.note === 'string' ? value.note.trim().slice(0, OFFICE_FLOW_NOTE_MAX) : ''
  return {
    kind: value.kind as OfficeFlowStep['kind'],
    ...(value.role !== undefined ? { role: value.role } : {}),
    ...(value.landMode !== undefined ? { landMode: value.landMode } : {}),
    ...(note.length > 0 ? { note } : {}),
    ...(value.when !== undefined ? { when: value.when } : {}),
    ...(value.timeoutMinutes !== undefined ? { timeoutMinutes: value.timeoutMinutes } : {}),
    ...(value.model !== undefined ? { model: value.model } : {}),
    ...(value.effort !== undefined ? { effort: value.effort } : {})
  } as OfficeFlowStep
}

/** D122: the route copied onto a task at submit, or undefined when it is broken (the task keeps flowRouteId). */
function parseFlowRoute(value: unknown): OfficeFlowRoute | undefined {
  if (!isRecord(value)) return undefined
  const id = parseFlowRouteId(value.id)
  if (id === undefined || typeof value.name !== 'string' || value.name.trim().length === 0) return undefined
  if (!isRecord(value.match)) return undefined
  const intent = value.match.intent === undefined ? undefined : parseIntent(value.match.intent)
  if (value.match.intent !== undefined && intent === undefined) return undefined
  let keywords: string[] | undefined
  if (value.match.keywords !== undefined) {
    if (!Array.isArray(value.match.keywords) || value.match.keywords.length > 20) return undefined
    keywords = []
    for (const entry of value.match.keywords) {
      if (typeof entry !== 'string') return undefined
      const keyword = entry.trim().toLowerCase()
      if (keyword.length === 0 || keyword.length > 40) return undefined
      keywords.push(keyword)
    }
  }
  if (!Array.isArray(value.steps) || value.steps.length === 0 || value.steps.length > OFFICE_FLOW_STEPS_MAX) {
    return undefined
  }
  const steps: OfficeFlowStep[] = []
  for (const entry of value.steps) {
    const step = parseFlowRouteStep(entry)
    if (step === undefined) return undefined
    steps.push(step)
  }
  return {
    id,
    name: value.name.trim().slice(0, 60),
    match: {
      ...(intent !== undefined ? { intent } : {}),
      ...(keywords !== undefined && keywords.length > 0 ? { keywords } : {})
    },
    steps
  }
}

/** D122: the PM's size, or undefined when it is not one of S, M, L. */
function parseSize(value: unknown): OfficeTaskSize | undefined {
  return typeof value === 'string' && (OFFICE_TASK_SIZES as readonly string[]).includes(value)
    ? (value as OfficeTaskSize)
    : undefined
}

/** D122: a sub-task's declared files, trimmed, unique and capped; broken entries are dropped one by one. */
function parseScope(value: unknown): readonly string[] | undefined {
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
function parseTaskIds(value: unknown, max: number): readonly string[] | undefined {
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

/** D122: the latest risk check, or undefined when any part of it is broken. */
function parseRisk(value: unknown): OfficeTaskRisk | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.risky !== 'boolean') return undefined
  if (typeof value.at !== 'number' || !Number.isFinite(value.at)) return undefined
  if (!Array.isArray(value.reasons)) return undefined
  const reasons: string[] = []
  for (const entry of value.reasons) {
    if (typeof entry !== 'string') continue
    const reason = entry.trim().slice(0, TASK_RISK_REASON_MAX)
    if (reason.length === 0) continue
    reasons.push(reason)
    if (reasons.length >= TASK_RISK_REASONS_MAX) break
  }
  return { risky: value.risky, reasons, at: value.at }
}

/** D122: the base branch moved and the developer was told to merge it in, or undefined when broken. */
function parseSyncBase(value: unknown): { readonly at: number; readonly base: string } | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.at !== 'number' || !Number.isFinite(value.at)) return undefined
  if (typeof value.base !== 'string' || value.base.trim().length === 0) return undefined
  return { at: value.at, base: value.base.trim().slice(0, TASK_ID_MAX) }
}

/** D120: the newest brief file path, or undefined when empty. */
function parseBriefPath(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const path = value.trim().slice(0, TASK_BRIEF_PATH_MAX)
  return path.length > 0 ? path : undefined
}

/** D104: the stored timeline, oldest first, newest TASK_EVENTS_MAX kept; broken lines are dropped one by one. */
function parseEvents(value: unknown): readonly OfficeTaskEvent[] | undefined {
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
function parseDependsOn(value: unknown, selfId: string): readonly string[] | undefined {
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
function parseRepoIds(value: unknown): readonly string[] | undefined {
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

/** D104: the stored plan, or undefined when any part is broken (a broken plan is dropped, the task stays). */
function parsePlan(value: unknown): OfficeTaskPlan | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.text !== 'string') return undefined
  const text = value.text.trim().slice(0, TASK_PLAN_TEXT_MAX)
  if (text.length === 0) return undefined
  if (typeof value.at !== 'number' || !Number.isFinite(value.at)) return undefined
  if (value.status !== 'waiting' && value.status !== 'approved' && value.status !== 'changes-requested') return undefined
  if (value.feedback !== undefined && value.feedback !== null && typeof value.feedback !== 'string') return undefined
  const feedback = typeof value.feedback === 'string' ? value.feedback.trim().slice(0, TASK_PLAN_FEEDBACK_MAX) : ''
  return { text, at: value.at, status: value.status, ...(feedback.length > 0 ? { feedback } : {}) }
}

/** D104: the stored merge record, or undefined when it is broken (the task itself stays). */
function parseLanded(value: unknown): OfficeTaskLanded | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.message !== 'string') return undefined
  const message = value.message.trim().slice(0, TASK_LANDED_MESSAGE_MAX)
  if (message.length === 0) return undefined
  if (typeof value.at !== 'number' || !Number.isFinite(value.at)) return undefined
  return { at: value.at, message }
}

/** D105: the stored pause, or undefined when the reason or the time is broken (the task itself stays). */
function parsePaused(value: unknown): OfficeTaskPaused | undefined {
  if (!isRecord(value)) return undefined
  if (value.reason !== 'restart' && value.reason !== 'quota' && value.reason !== 'budget') return undefined
  if (typeof value.at !== 'number' || !Number.isFinite(value.at)) return undefined
  // D120/D144: a budget pause keeps which cap it hit (the day resume needs it); it used to be dropped on read.
  const scope = value.reason === 'budget' && (value.scope === 'task' || value.scope === 'day') ? value.scope : undefined
  return { reason: value.reason, at: value.at, ...(scope !== undefined ? { scope } : {}) }
}

/** D105: 0..3 as whole numbers; anything else is dropped (a task without a priority is fine). */
function parsePriority(value: unknown): OfficeTaskPriority | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 3) return undefined
  return value as OfficeTaskPriority
}

/** D105: the imported GitHub issue: a positive whole number and an http(s) link of at most TASK_ISSUE_URL_MAX chars. */
function parseIssue(value: unknown): OfficeTaskIssue | undefined {
  if (!isRecord(value)) return undefined
  const number = value.number
  if (typeof number !== 'number' || !Number.isInteger(number) || number <= 0) return undefined
  if (typeof value.url !== 'string') return undefined
  const url = value.url.trim()
  if (url.length === 0 || url.length > TASK_ISSUE_URL_MAX || !/^https?:\/\//i.test(url)) return undefined
  return { number, url }
}

/** D105: the moment the person marked the changes reviewed, or undefined when the time is broken. */
function parseReviewed(value: unknown): { readonly at: number } | undefined {
  if (!isRecord(value) || typeof value.at !== 'number' || !Number.isFinite(value.at)) return undefined
  return { at: value.at }
}

/** D105: a USD amount may be 0 (no cap), never negative or infinite. */
function parseBudgetUsd(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined
  return value
}

/** Adviser handoff stuck metadata, or undefined when broken. */
function parseStuck(value: unknown): OfficeTaskStuck | undefined {
  if (!isRecord(value)) return undefined
  if (!isAdvisorRole(value.role)) return undefined
  if (typeof value.message !== 'string') return undefined
  if (typeof value.at !== 'number' || !Number.isFinite(value.at)) return undefined
  if (typeof value.count !== 'number' || !Number.isInteger(value.count) || value.count < 1) return undefined
  const message = value.message.trim().slice(0, TASK_STUCK_MESSAGE_MAX)
  if (message.length === 0) return undefined
  return { role: value.role, message, at: value.at, count: value.count }
}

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

/**
 * Applies the Tech Lead's patch: status, developer session, hold state, last step, report, repo, one consulted adviser,
 * the Tester's verdict, the plan, the landing record and/or one note. A finished task cannot change status; D104 adds
 * reopening, which only works on a cancelled task and only with an active status. A blank developer session or repo
 * clears it. D105 adds the pause, priority, review mark and spend cap, and lets the Test stale mark be set or cleared.
 * D106: repoIds are set on create only; patching repoId leaves them alone.
 */
export function patchTask(
  list: readonly OfficeTask[],
  id: string,
  patch: OfficeTaskPatch,
  now: number
): { readonly list: readonly OfficeTask[]; readonly task: OfficeTask } {
  const current = list.find((task) => task.id === id)
  if (current === undefined) throw new Error(`No task with id ${id}.`)

  const reopening = patch.reopen === true
  if (patch.status !== undefined && !isTaskStatus(patch.status)) {
    throw new Error(`Unknown task status ${String(patch.status)}.`)
  }
  // D105: only a new task starts in the backlog; nothing moves back into it once it is being worked on.
  if (patch.status === 'backlog' && current.status !== 'backlog') {
    throw new Error(`Task ${current.id} cannot move into the backlog; only a new task starts there.`)
  }
  if (reopening) {
    // D104: reopening is the one way back, and only for work the person cancelled by mistake.
    if (current.status === 'done') throw new Error(`Task ${current.id} is done and cannot be reopened.`)
    if (current.status !== 'cancelled') {
      throw new Error(`Task ${current.id} is ${current.status}; only a cancelled task can be reopened.`)
    }
    if (patch.status === undefined) throw new Error(`Reopening task ${current.id} needs the status to go back to.`)
    if (!isActiveStatus(patch.status)) throw new Error(`Task ${current.id} cannot be reopened as ${patch.status}.`)
  } else if (patch.status !== undefined && isFinishedTask(current) && patch.status !== current.status) {
    throw new Error(`Task ${current.id} is ${current.status} and cannot be reopened.`)
  }

  // D105: a backlog task's text can still change (a GitHub issue re-import); once work started it is the brief.
  if ((patch.title !== undefined || patch.description !== undefined) && current.status !== 'backlog') {
    throw new Error(`Task ${current.id} is ${current.status}; only a backlog task's title and description can change.`)
  }
  if (patch.title !== undefined && (typeof patch.title !== 'string' || patch.title.trim().length === 0)) {
    throw new Error('A task needs a title.')
  }
  const title = patch.title !== undefined ? patch.title.trim().slice(0, TASK_TITLE_MAX) : current.title
  const description =
    patch.description !== undefined ? String(patch.description).trim().slice(0, TASK_DESCRIPTION_MAX) : current.description

  const note = typeof patch.note === 'string' ? patch.note.trim().slice(0, TASK_NOTE_MAX) : ''
  const notes = note.length > 0 ? [...current.notes, note].slice(-TASK_NOTES_MAX) : current.notes

  // D102: going on hold remembers where from, so answering every question can put the task back there.
  const status = patch.status ?? current.status

  let developerSession = current.developerSession
  if (patch.developerSession !== undefined) {
    developerSession = typeof patch.developerSession === 'string' ? patch.developerSession.trim() : ''
  }
  let testerSession = current.testerSession
  if (patch.testerSession !== undefined) {
    testerSession = typeof patch.testerSession === 'string' ? patch.testerSession.trim() : ''
  }
  let ownerRole = current.ownerRole
  if (patch.ownerRole !== undefined) {
    if (patch.ownerRole === null) {
      ownerRole = undefined
    } else if (!isAdvisorRole(patch.ownerRole)) {
      throw new Error(`Unknown owner role ${String(patch.ownerRole)}.`)
    } else {
      ownerRole = patch.ownerRole
    }
  }
  if (status === 'done' || status === 'cancelled') ownerRole = undefined

  let intent = current.intent
  if (patch.intent !== undefined) {
    if (patch.intent !== 'build' && patch.intent !== 'test') {
      throw new Error(`Unknown intent ${String(patch.intent)}.`)
    }
    intent = patch.intent
  }

  let repoId = current.repoId
  if (patch.repoId !== undefined) {
    repoId = typeof patch.repoId === 'string' ? patch.repoId.trim().slice(0, TASK_ID_MAX) : ''
  }

  // D105: a backlog task waits for the person: it can only start (planning) or be cancelled, never jump ahead.
  if (current.status === 'backlog' && status !== 'backlog' && status !== 'planning' && status !== 'cancelled') {
    throw new Error(`A backlog task can only start (planning) or be cancelled, not move to ${status}.`)
  }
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

  // D105: patching false removes the stale mark; a new verdict means the Tester looked at the code again.
  let testStale = current.testStale
  if (patch.testStale !== undefined) testStale = patch.testStale === true ? true : undefined
  if (patch.test !== undefined) testStale = undefined

  let plan = current.plan
  if (patch.plan !== undefined) {
    plan = parsePlan(patch.plan)
    if (plan === undefined) {
      throw new Error('A task plan needs its text, a time and a status (waiting, approved or changes-requested).')
    }
  }

  let landed = current.landed
  if (patch.landed !== undefined) {
    landed = parseLanded(patch.landed)
    if (landed === undefined) throw new Error('A landing record needs the merge message and a time.')
  }

  // D105: a pause says why nobody works on the task; clearing it is a resume, and the timeline names both.
  let paused = current.paused
  let pauseEvent: string | undefined
  if (patch.paused !== undefined) {
    if (patch.paused === null) {
      if (paused !== undefined) pauseEvent = 'Resumed'
      paused = undefined
    } else {
      const next = parsePaused(patch.paused)
      if (next === undefined) throw new Error('A pause needs a reason (restart, quota or budget) and a time.')
      paused = next
      pauseEvent = `Paused: ${next.reason}`
    }
  }
  // A finished task is never paused: nobody would ever continue it, so the status change ends the pause on its own.
  if (status === 'done' || status === 'cancelled') {
    if (paused !== undefined) pauseEvent = undefined
    paused = undefined
  }

  let stuck = current.stuck
  if (patch.stuck !== undefined) {
    if (patch.stuck === null) {
      stuck = undefined
    } else {
      const next = parseStuck(patch.stuck)
      if (next === undefined) throw new Error('A stuck marker needs role, message, time and count.')
      stuck = next
    }
  }
  if (status === 'done' || status === 'cancelled') stuck = undefined

  let priority = current.priority
  if (patch.priority !== undefined) {
    priority = parsePriority(patch.priority)
    if (priority === undefined) throw new Error('A task priority must be 0, 1, 2 or 3.')
  }

  let reviewed = current.reviewed
  if (patch.reviewed !== undefined) {
    reviewed = parseReviewed(patch.reviewed)
    if (reviewed === undefined) throw new Error('A review mark needs the time it was made.')
  }

  let budgetUsd = current.budgetUsd
  if (patch.budgetUsd !== undefined) {
    budgetUsd = parseBudgetUsd(patch.budgetUsd)
    if (budgetUsd === undefined) throw new Error('A task budget must be a number of USD, 0 or more.')
  }

  // D120: acceptance criteria, the review, the PR, the dispatch counter and the queue are patched by the tools.
  let acceptance = current.acceptance
  if (patch.acceptance !== undefined) acceptance = parseAcceptance(patch.acceptance)

  let review = current.review
  if (patch.review !== undefined) {
    review = parseReview(patch.review)
    if (review === undefined) {
      throw new Error('A review needs a verdict (approve or changes), a summary, a time and an adviser role.')
    }
  }

  let pr = current.pr
  if (patch.pr !== undefined) {
    if (patch.pr === null) {
      pr = undefined
    } else {
      pr = parsePr(patch.pr)
      if (pr === undefined) throw new Error('A PR needs a url, a number, a state, its checks and a checked time.')
    }
  }

  let attempt = current.attempt
  if (patch.attempt !== undefined) {
    attempt = parseAttempt(patch.attempt)
    if (attempt === undefined) throw new Error('A task attempt must be a whole number of 1 or more.')
  }

  let queuedDeveloper = current.queuedDeveloper
  if (patch.queuedDeveloper !== undefined) {
    if (patch.queuedDeveloper === null) {
      queuedDeveloper = undefined
    } else {
      queuedDeveloper = parseQueuedDeveloper(patch.queuedDeveloper)
      if (queuedDeveloper === undefined) throw new Error('A queued developer needs a name and a time.')
    }
  }

  let briefPath = current.briefPath
  if (patch.briefPath !== undefined) {
    briefPath = patch.briefPath === null ? undefined : parseBriefPath(patch.briefPath)
  }

  let budgetWarned = current.budgetWarned
  if (patch.budgetWarned !== undefined) budgetWarned = patch.budgetWarned === true ? true : undefined
  // D121: the flow route and the step in progress are patched by the wiring at submit and on every move.
  let flowRouteId = current.flowRouteId
  if (patch.flowRouteId !== undefined) {
    flowRouteId = patch.flowRouteId === null ? undefined : parseFlowRouteId(patch.flowRouteId)
  }
  let flowStep = current.flowStep
  if (patch.flowStep !== undefined) flowStep = parseFlowStep(patch.flowStep)
  // D122: the copied route, its plan version, size, scope, scope waits, risk, base sync and adviser cost are patched
  // by the flow wiring and the PM's tools; null clears each field whose patch type allows it.
  let flowRoute = current.flowRoute
  if (patch.flowRoute !== undefined) {
    if (patch.flowRoute === null) {
      flowRoute = undefined
    } else {
      flowRoute = parseFlowRoute(patch.flowRoute)
      if (flowRoute === undefined) throw new Error('A flow route needs an id, a name, a match and its steps.')
    }
  }
  let flowVersion = current.flowVersion
  if (patch.flowVersion !== undefined) {
    if (patch.flowVersion === null) {
      flowVersion = undefined
    } else {
      flowVersion = parseFlowVersion(patch.flowVersion)
      if (flowVersion === undefined) throw new Error('A flow version must be a whole number of 1 or more.')
    }
  }
  let size = current.size
  if (patch.size !== undefined) {
    size = parseSize(patch.size)
    if (size === undefined) throw new Error('A task size must be S, M or L.')
  }
  let scope = current.scope
  if (patch.scope !== undefined) scope = parseScope(patch.scope)
  let scopeWait = current.scopeWait
  if (patch.scopeWait !== undefined) {
    scopeWait = patch.scopeWait === null ? undefined : parseTaskIds(patch.scopeWait, TASK_DEPENDS_MAX)
  }
  let risk = current.risk
  if (patch.risk !== undefined) {
    if (patch.risk === null) {
      risk = undefined
    } else {
      risk = parseRisk(patch.risk)
      if (risk === undefined) throw new Error('A risk check needs whether it is risky, its reasons and a time.')
    }
  }
  let syncBase = current.syncBase
  if (patch.syncBase !== undefined) {
    syncBase = patch.syncBase === null ? undefined : parseSyncBase(patch.syncBase)
    if (patch.syncBase !== null && syncBase === undefined) {
      throw new Error('A base sync needs a time and the base branch.')
    }
  }
  let adviserCostUsd = current.adviserCostUsd
  if (patch.adviserCostUsd !== undefined) {
    adviserCostUsd = parseBudgetUsd(patch.adviserCostUsd)
    if (adviserCostUsd === undefined) throw new Error('The adviser cost must be a number of USD, 0 or more.')
  }
  if (status === 'done' || status === 'cancelled') queuedDeveloper = undefined

  // D104: the timeline records every status change and every note, so the drawer can tell the task's story.
  const timeline = [...(current.events ?? [])]
  if (status !== current.status) {
    timeline.push({
      at: now,
      text: reopening ? `Reopened: cancelled → ${status}` : `Status: ${current.status} → ${status}`
    })
  }
  if (pauseEvent !== undefined) timeline.push({ at: now, text: pauseEvent })
  if (note.length > 0) timeline.push({ at: now, text: note.slice(0, TASK_EVENT_TEXT_MAX) })
  const events = timeline.slice(-TASK_EVENTS_MAX)

  const task: OfficeTask = {
    id: current.id,
    title,
    description,
    status,
    ...(developerSession !== undefined && developerSession.length > 0 ? { developerSession } : {}),
    ...(testerSession !== undefined && testerSession.length > 0 ? { testerSession } : {}),
    notes,
    createdAt: current.createdAt,
    updatedAt: now,
    origin: current.origin,
    ...(current.parentId !== undefined ? { parentId: current.parentId } : {}),
    ...(current.ticketId !== undefined ? { ticketId: current.ticketId } : {}),
    ...(current.testRef !== undefined ? { testRef: current.testRef } : {}),
    ...(intent !== undefined ? { intent } : {}),
    ...(ownerRole !== undefined ? { ownerRole } : {}),
    ...(repoId !== undefined && repoId.length > 0 ? { repoId } : {}),
    // D106: a patch of repoId changes which repo the task shows, not the list it spans.
    ...(current.repoIds !== undefined ? { repoIds: current.repoIds } : {}),
    ...(heldFrom !== undefined ? { heldFrom } : {}),
    ...(lastStep !== undefined ? { lastStep } : {}),
    ...(report !== undefined ? { report } : {}),
    ...(consulted !== undefined && consulted.length > 0 ? { consulted } : {}),
    ...(test !== undefined ? { test } : {}),
    ...(events.length > 0 ? { events } : {}),
    ...(current.dependsOn !== undefined ? { dependsOn: current.dependsOn } : {}),
    ...(plan !== undefined ? { plan } : {}),
    ...(landed !== undefined ? { landed } : {}),
    ...(paused !== undefined ? { paused } : {}),
    ...(stuck !== undefined ? { stuck } : {}),
    ...(priority !== undefined ? { priority } : {}),
    ...(current.issue !== undefined ? { issue: current.issue } : {}),
    ...(reviewed !== undefined ? { reviewed } : {}),
    ...(budgetUsd !== undefined ? { budgetUsd } : {}),
    ...(testStale ? { testStale } : {}),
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
  return { list: list.map((item) => (item.id === current.id ? task : item)), task }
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
