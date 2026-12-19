// Office task parsing: the stored records of one task (D103, D104, D120, D122).
// A broken record is dropped alone; the task around it stays usable, which is why nothing here throws.

import { isRecord } from '../../../shared/guards'
import type {
  OfficeAdvisorRole,
  OfficeCommandRun,
  OfficeCriterionResult,
  OfficeQueuedDeveloper,
  OfficeReviewFinding,
  OfficeReviewResult,
  OfficeTaskLanded,
  OfficeTaskPaused,
  OfficeTaskPlan,
  OfficeTaskPr,
  OfficeTaskReport,
  OfficeTaskRisk,
  OfficeTaskStep,
  OfficeTaskStuck,
  OfficeTestResult
} from '../../../shared/officeTypes'
import {
  isAdvisorRole,
  OFFICE_ACCEPTANCE_MAX,
  OFFICE_COMMAND_OUTPUT_MAX,
  OFFICE_CRITERION_MAX,
  OFFICE_DEVELOPER_AGENTS,
  OFFICE_REVIEW_SEVERITIES
} from '../../../shared/officeTypes'
import { parseId } from './parse'
import {
  TASK_COMMAND_MAX,
  TASK_CONSULTED_MAX,
  TASK_CRITERION_NOTE_MAX,
  TASK_LANDED_MESSAGE_MAX,
  TASK_PLAN_FEEDBACK_MAX,
  TASK_PLAN_TEXT_MAX,
  TASK_PR_FAILING_MAX,
  TASK_PR_URL_MAX,
  TASK_REPORT_SUMMARY_MAX,
  TASK_REVIEW_FILE_NOTE_MAX,
  TASK_REVIEW_FILE_PATH_MAX,
  TASK_REVIEW_FILES_MAX,
  TASK_REVIEW_FINDING_NOTE_MAX,
  TASK_REVIEW_FINDINGS_MAX,
  TASK_REVIEW_SUMMARY_MAX,
  TASK_RISK_REASON_MAX,
  TASK_RISK_REASONS_MAX,
  TASK_STEP_LABEL_MAX,
  TASK_STEP_PROMPT_MAX,
  TASK_STUCK_MESSAGE_MAX,
  TASK_TEST_EVIDENCE_MAX,
  TASK_TEST_SUMMARY_MAX,
  TASK_TITLE_MAX
} from './limits'

/** A stored Retry step, or undefined when any part of it is broken (the task itself stays). */
export function parseStep(value: unknown): OfficeTaskStep | undefined {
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
export function parseReport(value: unknown): OfficeTaskReport | undefined {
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
export function parseConsulted(value: unknown): readonly OfficeAdvisorRole[] | undefined {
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
export function parseCriterionResults(value: unknown): readonly OfficeCriterionResult[] | undefined {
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
export function parseCommandRuns(value: unknown): readonly OfficeCommandRun[] | undefined {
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
export function parseTest(value: unknown): OfficeTestResult | undefined {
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
export function parseAcceptance(value: unknown): readonly string[] | undefined {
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
export function parseReviewFiles(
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
export function parseReviewFindings(value: unknown): readonly OfficeReviewFinding[] | undefined {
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
export function parseReview(value: unknown): OfficeReviewResult | undefined {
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
export function parsePr(value: unknown): OfficeTaskPr | undefined {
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
export function parseQueuedDeveloper(value: unknown): OfficeQueuedDeveloper | undefined {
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

/** D122: the latest risk check, or undefined when any part of it is broken. */
export function parseRisk(value: unknown): OfficeTaskRisk | undefined {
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

/** D104: the stored plan, or undefined when any part is broken (a broken plan is dropped, the task stays). */
export function parsePlan(value: unknown): OfficeTaskPlan | undefined {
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
export function parseLanded(value: unknown): OfficeTaskLanded | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.message !== 'string') return undefined
  const message = value.message.trim().slice(0, TASK_LANDED_MESSAGE_MAX)
  if (message.length === 0) return undefined
  if (typeof value.at !== 'number' || !Number.isFinite(value.at)) return undefined
  return { at: value.at, message }
}

/** D105: the stored pause, or undefined when the reason or the time is broken (the task itself stays). */
export function parsePaused(value: unknown): OfficeTaskPaused | undefined {
  if (!isRecord(value)) return undefined
  if (value.reason !== 'restart' && value.reason !== 'quota' && value.reason !== 'budget') return undefined
  if (typeof value.at !== 'number' || !Number.isFinite(value.at)) return undefined
  // D120/D144: a budget pause keeps which cap it hit (the day resume needs it); it used to be dropped on read.
  const scope = value.reason === 'budget' && (value.scope === 'task' || value.scope === 'day') ? value.scope : undefined
  return { reason: value.reason, at: value.at, ...(scope !== undefined ? { scope } : {}) }
}

/** Adviser handoff stuck metadata, or undefined when broken. */
export function parseStuck(value: unknown): OfficeTaskStuck | undefined {
  if (!isRecord(value)) return undefined
  if (!isAdvisorRole(value.role)) return undefined
  if (typeof value.message !== 'string') return undefined
  if (typeof value.at !== 'number' || !Number.isFinite(value.at)) return undefined
  if (typeof value.count !== 'number' || !Number.isInteger(value.count) || value.count < 1) return undefined
  const message = value.message.trim().slice(0, TASK_STUCK_MESSAGE_MAX)
  if (message.length === 0) return undefined
  return { role: value.role, message, at: value.at, count: value.count }
}

