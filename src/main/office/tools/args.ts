// The Office MCP tools' argument parsing (D101, D102, D119, D120, D122): every tool validates what it is given and
// refuses bad input with a plain message, so the model can correct itself instead of guessing. Pure: no IO, no
// state, so the rules can be read (and tested) on their own.

import { isRecord } from '../../../shared/guards'
import type {
  OfficeAdvisorRole,
  OfficeCommandRun,
  OfficeCriterionResult,
  OfficeDeveloperAgent,
  OfficeFlowApprovalRef,
  OfficeReviewFinding,
  OfficeReviewResult,
  OfficeReviewSeverity,
  OfficeRole,
  OfficeTaskSize,
  OfficeTaskStatus
} from '../../../shared/officeTypes'
import {
  isAdvisorRole,
  OFFICE_ACCEPTANCE_MAX,
  OFFICE_COMMAND_OUTPUT_MAX,
  OFFICE_CRITERION_MAX,
  OFFICE_DEVELOPER_AGENTS,
  OFFICE_REVIEW_SEVERITIES,
  OFFICE_TASK_SIZES
} from '../../../shared/officeTypes'
import { validateScope } from '../../../shared/officeScope'
import { clip, optionalText, text } from '../../jarvis/toolArgs'
import type { OfficeTask, OfficeToolDeps } from '../officeContract'
import type { ReportStatus, TestVerdict } from './limits'
import {
  COMMAND_MAX,
  CRITERION_NOTE_MAX,
  LESSON_MAX,
  LESSONS_MAX,
  LOG_TEXT_MAX,
  REPORT_STATUSES,
  REVIEW_FILE_NOTE_MAX,
  REVIEW_FILE_PATH_MAX,
  REVIEW_FILES_MAX,
  REVIEW_FINDINGS_MAX,
  REVIEW_FINDING_NOTE_MAX,
  TASK_STATUSES,
  TEST_EVIDENCE_MAX,
  TEST_VERDICTS
} from './limits'

export function allowedText(allowed: readonly OfficeRole[]): string {
  return allowed.length === 0 ? 'no one' : allowed.join(', ')
}

/** D102: advisers exist dynamically (Tech Lead, the enabled built-ins, the user's custom roles), so list them as they are now. */
export function advisorList(roles: readonly OfficeAdvisorRole[]): string {
  return roles.length === 0 ? 'no advisers' : roles.join(', ')
}

/** The same list with the titles the person gave them: the model sees what the roles are called, not only their ids. */
export function advisorTitledList(roles: readonly OfficeAdvisorRole[], deps: OfficeToolDeps): string {
  return roles.length === 0
    ? 'no advisers are configured'
    : roles.map((role) => `${deps.template(role).title} (${role})`).join(', ')
}

/** D102: the enum is only a hint; validate against the advisers that exist now, because old sessions keep old schemas. */
export function advisorRoleArg(args: Readonly<Record<string, unknown>>, deps: OfficeToolDeps): OfficeAdvisorRole {
  const role = text(args, 'role').trim()
  const available = deps.advisorRoles()
  if (!isAdvisorRole(role)) {
    throw new Error(`"role" must be one of ${advisorList(available)}.`)
  }
  if (!available.includes(role)) {
    throw new Error(`${role} is not an adviser now; ask ${advisorList(available)}.`)
  }
  return role
}

export function reportStatusArg(args: Readonly<Record<string, unknown>>): ReportStatus {
  const status = text(args, 'status').trim()
  if (!(REPORT_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`"status" must be one of ${REPORT_STATUSES.join(', ')}.`)
  }
  return status as ReportStatus
}

export function taskStatusArg(args: Readonly<Record<string, unknown>>): OfficeTaskStatus {
  const status = text(args, 'status').trim()
  if (!(TASK_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`"status" must be one of ${TASK_STATUSES.join(', ')}.`)
  }
  return status as OfficeTaskStatus
}

export function testVerdictArg(args: Readonly<Record<string, unknown>>): TestVerdict {
  const verdict = text(args, 'verdict').trim()
  if (!(TEST_VERDICTS as readonly string[]).includes(verdict)) {
    throw new Error(`"verdict" must be one of ${TEST_VERDICTS.join(', ')}.`)
  }
  return verdict as TestVerdict
}

/** D119: an optional developer agent; absent = the Developer settings' agent (same as office_create_developer). */
export function developerAgentArg(args: Readonly<Record<string, unknown>>): OfficeDeveloperAgent | undefined {
  const raw = optionalText(args, 'agent')?.trim()
  if (raw === undefined) return undefined
  if (!(OFFICE_DEVELOPER_AGENTS as readonly string[]).includes(raw)) {
    throw new Error(`"agent" must be one of ${OFFICE_DEVELOPER_AGENTS.join(', ')}.`)
  }
  return raw as OfficeDeveloperAgent
}

/** D120: acceptance criteria the Tester checks; blanks are dropped, long ones are refused. */
export function acceptanceArg(args: Readonly<Record<string, unknown>>): readonly string[] | undefined {
  const raw = args.acceptance
  if (raw === undefined || raw === null) return undefined
  if (!Array.isArray(raw)) throw new Error('"acceptance" must be a list of criteria.')
  if (raw.length > OFFICE_ACCEPTANCE_MAX) {
    throw new Error(`"acceptance" must have at most ${OFFICE_ACCEPTANCE_MAX} criteria.`)
  }
  const criteria: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') throw new Error('"acceptance" must be a list of criteria.')
    const criterion = item.trim()
    if (criterion.length === 0) continue
    if (criterion.length > OFFICE_CRITERION_MAX) {
      throw new Error(`Each acceptance criterion must be at most ${OFFICE_CRITERION_MAX} characters.`)
    }
    criteria.push(criterion)
  }
  return criteria.length > 0 ? criteria : undefined
}

/** D122: the PM's size at handoff; absent leaves the task's current size alone. */
export function sizeArg(args: Readonly<Record<string, unknown>>): OfficeTaskSize | undefined {
  const raw = optionalText(args, 'size')?.trim()
  if (raw === undefined || raw.length === 0) return undefined
  if (!(OFFICE_TASK_SIZES as readonly string[]).includes(raw)) {
    throw new Error(`"size" must be one of ${OFFICE_TASK_SIZES.join(', ')}.`)
  }
  return raw as OfficeTaskSize
}

/** D122: a sub-task's declared files (paths or globs), validated by officeScope.validateScope. */
export function scopeArg(args: Readonly<Record<string, unknown>>): readonly string[] | undefined {
  const raw = args.scope
  if (raw === undefined || raw === null) return undefined
  // An empty list means "not given" (the same as leaving it out), not a one-item error.
  if (Array.isArray(raw) && raw.length === 0) return undefined
  const items: string[] = []
  for (const path of validateScope(raw)) {
    if (!items.includes(path)) items.push(path)
  }
  return items.length > 0 ? items : undefined
}

/** D122: the reviewer's findings with their severity; only a blocking one makes the verdict "changes". */
export function reviewFindingsArg(args: Readonly<Record<string, unknown>>): readonly OfficeReviewFinding[] | undefined {
  const raw = args.findings
  if (raw === undefined || raw === null) return undefined
  if (!Array.isArray(raw)) throw new Error('"findings" must be a list of findings.')
  if (raw.length > REVIEW_FINDINGS_MAX) {
    throw new Error(`"findings" must have at most ${REVIEW_FINDINGS_MAX} entries.`)
  }
  const findings: OfficeReviewFinding[] = []
  for (const item of raw) {
    if (!isRecord(item)) throw new Error('Each finding needs a "path", a "severity" and a "note".')
    if (typeof item.path !== 'string' || item.path.trim().length === 0) {
      throw new Error('Each finding needs its "path".')
    }
    const path = item.path.trim()
    if (path.length > REVIEW_FILE_PATH_MAX) {
      throw new Error(`Each finding path must be at most ${REVIEW_FILE_PATH_MAX} characters.`)
    }
    if (typeof item.severity !== 'string' || !(OFFICE_REVIEW_SEVERITIES as readonly string[]).includes(item.severity)) {
      throw new Error(`Finding "${path}": "severity" must be one of ${OFFICE_REVIEW_SEVERITIES.join(', ')}.`)
    }
    if (typeof item.note !== 'string') throw new Error(`Finding "${path}": "note" must be text.`)
    const note = item.note.trim()
    if (note.length > REVIEW_FINDING_NOTE_MAX) {
      throw new Error(`Finding "${path}": "note" must be at most ${REVIEW_FINDING_NOTE_MAX} characters.`)
    }
    findings.push({ path, severity: item.severity as OfficeReviewSeverity, note })
  }
  return findings.length > 0 ? findings : undefined
}

/** D122: a flow approval reference from a question tool (task, step, attempt), or undefined when not given. */
export function flowRefArg(args: Readonly<Record<string, unknown>>): OfficeFlowApprovalRef | undefined {
  const raw = args.flow
  if (raw === undefined || raw === null) return undefined
  if (!isRecord(raw)) throw new Error('"flow" must be an object with task_id, step and attempt.')
  const taskId = typeof raw.task_id === 'string' ? raw.task_id.trim() : ''
  if (taskId.length === 0) throw new Error('"flow.task_id" is required.')
  const step = raw.step
  if (typeof step !== 'number' || !Number.isInteger(step) || step < 0) {
    throw new Error('"flow.step" must be a whole number of 0 or more.')
  }
  const attempt = raw.attempt
  if (typeof attempt !== 'number' || !Number.isInteger(attempt) || attempt < 1) {
    throw new Error('"flow.attempt" must be a whole number of 1 or more.')
  }
  return { taskId, step, attempt }
}

/** D122: when the unanswered flow approval counts as a yes (ms epoch), or undefined when not given. */
export function expiresAtArg(args: Readonly<Record<string, unknown>>): number | undefined {
  const raw = args.expires_at
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw new Error('"expires_at" must be a time in milliseconds.')
  }
  return raw
}

/** D120: a report names the dispatch it answers; absent = the caller did not know it. */
export function attemptArg(args: Readonly<Record<string, unknown>>): number | undefined {
  const raw = args.attempt
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) {
    throw new Error('"attempt" must be a whole number of 1 or more.')
  }
  return raw
}

/** D120: a report for an older dispatch arrives after a newer assignment replaced it; the worker must stop. */
export function requireCurrentAttempt(task: OfficeTask, attempt: number | undefined): void {
  if (attempt === undefined || task.attempt === undefined || task.attempt === attempt) return
  throw new Error(
    `This report is for attempt ${attempt}, but task ${task.id} is on attempt ${task.attempt}: a newer assignment replaced yours. Stop and wait.`
  )
}

/** D120: the Tester's per-criterion results (index into the task's acceptance list). */
export function criterionResultsArg(args: Readonly<Record<string, unknown>>): readonly OfficeCriterionResult[] | undefined {
  const raw = args.criteria
  if (raw === undefined || raw === null) return undefined
  if (!Array.isArray(raw)) throw new Error('"criteria" must be a list of acceptance results.')
  if (raw.length > TEST_EVIDENCE_MAX) {
    throw new Error(`"criteria" must have at most ${TEST_EVIDENCE_MAX} results.`)
  }
  const results: OfficeCriterionResult[] = []
  for (const item of raw) {
    if (!isRecord(item)) throw new Error('Each criterion result needs an "index", "pass" and "note".')
    const index = item.index
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) {
      throw new Error('Each criterion result needs a 0-based whole-number "index".')
    }
    if (typeof item.pass !== 'boolean') throw new Error(`Criterion #${String(index)}: "pass" must be true or false.`)
    if (item.note !== undefined && item.note !== null && typeof item.note !== 'string') {
      throw new Error(`Criterion #${String(index)}: "note" must be text.`)
    }
    const note = typeof item.note === 'string' ? item.note.trim() : ''
    if (note.length > CRITERION_NOTE_MAX) {
      throw new Error(`Criterion #${String(index)}: "note" must be at most ${CRITERION_NOTE_MAX} characters.`)
    }
    results.push({ index, pass: item.pass, note })
  }
  return results.length > 0 ? results : undefined
}

/** D120: the commands the Tester ran and their exit codes. */
export function commandRunsArg(args: Readonly<Record<string, unknown>>): readonly OfficeCommandRun[] | undefined {
  const raw = args.commands
  if (raw === undefined || raw === null) return undefined
  if (!Array.isArray(raw)) throw new Error('"commands" must be a list of command results.')
  if (raw.length > TEST_EVIDENCE_MAX) {
    throw new Error(`"commands" must have at most ${TEST_EVIDENCE_MAX} entries.`)
  }
  const commands: OfficeCommandRun[] = []
  for (const item of raw) {
    if (!isRecord(item)) throw new Error('Each command result needs a "command" and an "exitCode".')
    if (typeof item.command !== 'string' || item.command.trim().length === 0) {
      throw new Error('Each command result needs its "command".')
    }
    const command = item.command.trim()
    if (command.length > COMMAND_MAX) {
      throw new Error(`Each command must be at most ${COMMAND_MAX} characters.`)
    }
    if (typeof item.exitCode !== 'number' || !Number.isInteger(item.exitCode)) {
      throw new Error(`Command "${clip(command, LOG_TEXT_MAX)}": "exitCode" must be a whole number.`)
    }
    if (item.output !== undefined && item.output !== null && typeof item.output !== 'string') {
      throw new Error(`Command "${clip(command, LOG_TEXT_MAX)}": "output" must be text.`)
    }
    // D122: the last lines are the proof; keep the tail so the newest failure stays readable.
    const output =
      typeof item.output === 'string' && item.output.length > 0
        ? item.output.slice(-OFFICE_COMMAND_OUTPUT_MAX)
        : undefined
    commands.push({ command, exitCode: item.exitCode, ...(output !== undefined ? { output } : {}) })
  }
  return commands.length > 0 ? commands : undefined
}

/** D120: the reviewer's per-file notes. */
export function reviewFilesArg(
  args: Readonly<Record<string, unknown>>
): readonly { readonly path: string; readonly verdict: 'ok' | 'change'; readonly note: string }[] | undefined {
  const raw = args.files
  if (raw === undefined || raw === null) return undefined
  if (!Array.isArray(raw)) throw new Error('"files" must be a list of file notes.')
  if (raw.length > REVIEW_FILES_MAX) throw new Error(`"files" must have at most ${REVIEW_FILES_MAX} entries.`)
  const files: { path: string; verdict: 'ok' | 'change'; note: string }[] = []
  for (const item of raw) {
    if (!isRecord(item)) throw new Error('Each file needs a "path", a "verdict" and a "note".')
    if (typeof item.path !== 'string' || item.path.trim().length === 0) {
      throw new Error('Each file needs its "path".')
    }
    const path = item.path.trim()
    if (path.length > REVIEW_FILE_PATH_MAX) {
      throw new Error(`Each file path must be at most ${REVIEW_FILE_PATH_MAX} characters.`)
    }
    if (item.verdict !== 'ok' && item.verdict !== 'change') {
      throw new Error(`File "${path}": "verdict" must be ok or change.`)
    }
    if (typeof item.note !== 'string') throw new Error(`File "${path}": "note" must be text.`)
    const note = item.note.trim()
    if (note.length > REVIEW_FILE_NOTE_MAX) {
      throw new Error(`File "${path}": "note" must be at most ${REVIEW_FILE_NOTE_MAX} characters.`)
    }
    files.push({ path, verdict: item.verdict, note })
  }
  return files.length > 0 ? files : undefined
}

export type ReviewVerdict = OfficeReviewResult['verdict']

export function reviewVerdictArg(args: Readonly<Record<string, unknown>>): ReviewVerdict {
  const verdict = text(args, 'verdict').trim()
  if (verdict !== 'approve' && verdict !== 'changes') {
    throw new Error('"verdict" must be approve or changes.')
  }
  return verdict
}

/** D104: every dependency must exist, else the task could never be assigned and the Tech Lead would not know why. */
export async function dependsOnArg(
  args: Readonly<Record<string, unknown>>,
  deps: OfficeToolDeps
): Promise<readonly string[] | undefined> {
  const raw = args.depends_on
  if (raw === undefined || raw === null) return undefined
  if (!Array.isArray(raw)) throw new Error('"depends_on" must be a list of task ids.')
  if (raw.length === 0) return undefined
  const known = await deps.tasks.list()
  const ids: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || item.trim().length === 0) {
      throw new Error('"depends_on" must be a list of task ids.')
    }
    const id = item.trim()
    if (!known.some((task) => task.id === id)) throw new Error(`Unknown task id ${id} in depends_on.`)
    if (!ids.includes(id)) ids.push(id)
  }
  return ids
}

/** D104: short durable lessons; blanks are noise and are dropped. */
export function lessonsArg(args: Readonly<Record<string, unknown>>): readonly string[] {
  const raw = args.lessons
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw new Error('"lessons" must be a list of short strings.')
  if (raw.length > LESSONS_MAX) throw new Error(`"lessons" must have at most ${LESSONS_MAX} entries.`)
  const lessons: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') throw new Error('"lessons" must be a list of short strings.')
    const lesson = item.trim()
    if (lesson.length === 0) continue
    if (lesson.length > LESSON_MAX) throw new Error(`Each lesson must be at most ${LESSON_MAX} characters.`)
    lessons.push(lesson)
  }
  return lessons
}

export function repoIdsText(repos: readonly { readonly id: string }[]): string {
  return repos.length === 0 ? 'there are no repos' : repos.map((repo) => repo.id).join(', ')
}

/**
 * D106: every repo a task is about, as the Tech Lead named them. An unknown id is refused here (a task about a repo
 * the office does not have would fail at its first developer) and a repeated id is kept once.
 */
export function repoIdsArg(
  args: Readonly<Record<string, unknown>>,
  repos: readonly { readonly id: string }[]
): readonly string[] | undefined {
  const raw = args.repo_ids
  if (raw === undefined || raw === null) return undefined
  if (!Array.isArray(raw)) throw new Error('"repo_ids" must be a list of repo ids.')
  const ids: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || item.trim().length === 0) {
      throw new Error('"repo_ids" must be a list of repo ids.')
    }
    const id = item.trim()
    if (!repos.some((repo) => repo.id === id)) {
      throw new Error(`No repo with id ${id}; choose one of ${repoIdsText(repos)}.`)
    }
    if (!ids.includes(id)) ids.push(id)
  }
  return ids.length === 0 ? undefined : ids
}
