// Office mode (D101, D102, D103): the MCP tools an Office session gets, selected by the caller's role. Every role may
// ask the advisers its template allows and list the tasks (recording on the task who was consulted); a developer reports
// on its own task; only the Tech Lead creates, assigns and controls tasks, runs developers, requests a test and raises
// questions for the real person; the Tester reports its verdict. All IO comes from OfficeToolDeps, so the tools are
// tested with fakes.
import { errorMessage, isRecord } from '../../shared/guards'
import type {
  OfficeAdvisorRole,
  OfficeCommandRun,
  OfficeCriterionResult,
  OfficeDeveloperAgent,
  OfficeFlowApprovalRef,
  OfficeQuestion,
  OfficeQuestionKind,
  OfficeQuestionOption,
  OfficeReviewFinding,
  OfficeReviewResult,
  OfficeReviewSeverity,
  OfficeRole,
  OfficeTaskSize
} from '../../shared/officeTypes'
import {
  isAdvisorRole,
  OFFICE_ACCEPTANCE_MAX,
  OFFICE_COMMAND_OUTPUT_MAX,
  OFFICE_CRITERION_MAX,
  OFFICE_DEVELOPER_AGENTS,
  OFFICE_QUESTION_KINDS,
  OFFICE_REVIEW_SEVERITIES,
  OFFICE_SCOPE_ITEM_MAX,
  OFFICE_SCOPE_MAX,
  OFFICE_TASK_SIZES
} from '../../shared/officeTypes'
import { validateScope } from '../../shared/officeScope'
import type { McpTool } from '../jarvis/mcpProtocol'
import { clip, optionalText, schema, text } from '../jarvis/toolArgs'
import type { OfficeCaller, OfficeQuestionDraft, OfficeTask, OfficeTaskStatus, OfficeToolDeps } from './officeContract'

/** What a developer may report. "done" and "blocked" are mapped: only the Tech Lead closes a task. */
const REPORT_STATUSES = ['in-progress', 'review', 'done', 'blocked'] as const
type ReportStatus = (typeof REPORT_STATUSES)[number]

/** What the Tech Lead may set directly. "pending-question" is set by office_raise_question, never by hand. */
const TASK_STATUSES: readonly OfficeTaskStatus[] = ['planning', 'assigned', 'in-progress', 'review', 'done', 'cancelled']

/** D102: one raise call carries a whole task's questions; more than this would not fit one Question hub card. */
const QUESTION_BATCH_MAX = 10

/** D102: the report is markdown kept in reports/<id>.md; the cap keeps a runaway model from filling the disk. */
const REPORT_MARKDOWN_MAX = 20000

/** A parent in one of these states needs no hold: it is finished or already waiting for the person. */
const PARENT_HOLD_SKIP: readonly OfficeTaskStatus[] = ['done', 'cancelled', 'pending-question']

/** D104: the plan is markdown; the cap keeps a runaway model from filling the task file. */
const PLAN_MARKDOWN_MAX = 20000
/** D123: the PM's extra line on a nudge is a sentence, not a second brief. */
const NUDGE_MESSAGE_MAX = 500
/** D104: durable lessons are short lines, a few of them, not a second report. */
const LESSON_MAX = 300
const LESSONS_MAX = 10

/**
 * The closing sentence of every assignment. It is the only place a developer learns how to talk to the office, so it
 * names both tools and forbids going to the user.
 */
const REPORT_INSTRUCTION =
  'Report progress and the result with the office_report tool; ask the Tech Lead with office_ask when blocked, never the user.'

const LIST_TITLE_MAX = 120
const LIST_TEXT_MAX = 120
const ANSWER_TEXT_MAX = 1500
const NOTE_QUESTION_MAX = 200
const LOG_TEXT_MAX = 80

/** D103: the consulted note names the adviser and enough of the question to recognise it, not the whole prompt. */
const CONSULT_NOTE_MAX = 120
const TEST_INTENT_BLOCKED_ADVISERS: readonly OfficeAdvisorRole[] = ['ba', 'sa', 'dba']
/** D103: the developer's last reports are the context the Tester needs, not the whole log. */
const TEST_RECENT_NOTES = 3
/** The acceptance summary the Tester writes; the cap keeps one runaway report out of the task file. */
const TEST_SUMMARY_MAX = 8000
/** D103: what the task keeps of the summary; the note is shorter still, it is one log line. */
const TEST_SUMMARY_SAVED_MAX = 2000
const TEST_NOTE_MAX = 300
const TEST_VERDICTS = ['pass', 'fail'] as const
type TestVerdict = (typeof TEST_VERDICTS)[number]

/** D120: an ask waits this long, then the asker carries on and the answer arrives in its session. */
export const ASK_WAIT_MS = 60_000
let askWaitMs = ASK_WAIT_MS
/** D120: tests shorten the wait; production keeps the 60 s contract. */
export function setAskWaitMs(ms: number = ASK_WAIT_MS): void {
  askWaitMs = ms
}

/** D120: the reviewer writes a few paragraphs; each file gets a one-line note. */
const REVIEW_SUMMARY_MAX = 4000
const REVIEW_FILE_PATH_MAX = 260
const REVIEW_FILE_NOTE_MAX = 300
const REVIEW_FILES_MAX = 50
/** D122: findings carry a severity; only a blocking one sends the work back. */
const REVIEW_FINDINGS_MAX = 50
const REVIEW_FINDING_NOTE_MAX = 500
/** D120: the Tester's evidence per criterion and per command. */
const CRITERION_NOTE_MAX = 300
const COMMAND_MAX = 500
const TEST_EVIDENCE_MAX = 20

/** What the Tester is asked to do after the evidence has been laid out for it. */
const TEST_INSTRUCTION =
  'Find how this project runs its tests, run the relevant ones (and the full suite and the build when the change is broad), check every acceptance criterion, try the edge cases. Do not edit code or commit. Then call office_test_report with verdict pass or fail, the commands you ran and the failures.'

function allowedText(allowed: readonly OfficeRole[]): string {
  return allowed.length === 0 ? 'no one' : allowed.join(', ')
}

/** D102: advisers exist dynamically (Tech Lead, the enabled built-ins, the user's custom roles), so list them as they are now. */
function advisorList(roles: readonly OfficeAdvisorRole[]): string {
  return roles.length === 0 ? 'no advisers' : roles.join(', ')
}

/** The same list with the titles the person gave them: the model sees what the roles are called, not only their ids. */
function advisorTitledList(roles: readonly OfficeAdvisorRole[], deps: OfficeToolDeps): string {
  return roles.length === 0
    ? 'no advisers are configured'
    : roles.map((role) => `${deps.template(role).title} (${role})`).join(', ')
}

/** D102: the enum is only a hint; validate against the advisers that exist now, because old sessions keep old schemas. */
function advisorRoleArg(args: Readonly<Record<string, unknown>>, deps: OfficeToolDeps): OfficeAdvisorRole {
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

function reportStatusArg(args: Readonly<Record<string, unknown>>): ReportStatus {
  const status = text(args, 'status').trim()
  if (!(REPORT_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`"status" must be one of ${REPORT_STATUSES.join(', ')}.`)
  }
  return status as ReportStatus
}

function taskStatusArg(args: Readonly<Record<string, unknown>>): OfficeTaskStatus {
  const status = text(args, 'status').trim()
  if (!(TASK_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`"status" must be one of ${TASK_STATUSES.join(', ')}.`)
  }
  return status as OfficeTaskStatus
}

function testVerdictArg(args: Readonly<Record<string, unknown>>): TestVerdict {
  const verdict = text(args, 'verdict').trim()
  if (!(TEST_VERDICTS as readonly string[]).includes(verdict)) {
    throw new Error(`"verdict" must be one of ${TEST_VERDICTS.join(', ')}.`)
  }
  return verdict as TestVerdict
}

/** D119: an optional developer agent; absent = the Developer settings' agent (same as office_create_developer). */
function developerAgentArg(args: Readonly<Record<string, unknown>>): OfficeDeveloperAgent | undefined {
  const raw = optionalText(args, 'agent')?.trim()
  if (raw === undefined) return undefined
  if (!(OFFICE_DEVELOPER_AGENTS as readonly string[]).includes(raw)) {
    throw new Error(`"agent" must be one of ${OFFICE_DEVELOPER_AGENTS.join(', ')}.`)
  }
  return raw as OfficeDeveloperAgent
}

/** D120: acceptance criteria the Tester checks; blanks are dropped, long ones are refused. */
function acceptanceArg(args: Readonly<Record<string, unknown>>): readonly string[] | undefined {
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
function sizeArg(args: Readonly<Record<string, unknown>>): OfficeTaskSize | undefined {
  const raw = optionalText(args, 'size')?.trim()
  if (raw === undefined || raw.length === 0) return undefined
  if (!(OFFICE_TASK_SIZES as readonly string[]).includes(raw)) {
    throw new Error(`"size" must be one of ${OFFICE_TASK_SIZES.join(', ')}.`)
  }
  return raw as OfficeTaskSize
}

/** D122: a sub-task's declared files (paths or globs), validated by officeScope.validateScope. */
function scopeArg(args: Readonly<Record<string, unknown>>): readonly string[] | undefined {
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
function reviewFindingsArg(args: Readonly<Record<string, unknown>>): readonly OfficeReviewFinding[] | undefined {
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
function flowRefArg(args: Readonly<Record<string, unknown>>): OfficeFlowApprovalRef | undefined {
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
function expiresAtArg(args: Readonly<Record<string, unknown>>): number | undefined {
  const raw = args.expires_at
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw new Error('"expires_at" must be a time in milliseconds.')
  }
  return raw
}

/** D120: a report names the dispatch it answers; absent = the caller did not know it. */
function attemptArg(args: Readonly<Record<string, unknown>>): number | undefined {
  const raw = args.attempt
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) {
    throw new Error('"attempt" must be a whole number of 1 or more.')
  }
  return raw
}

/** D120: a report for an older dispatch arrives after a newer assignment replaced it; the worker must stop. */
function requireCurrentAttempt(task: OfficeTask, attempt: number | undefined): void {
  if (attempt === undefined || task.attempt === undefined || task.attempt === attempt) return
  throw new Error(
    `This report is for attempt ${attempt}, but task ${task.id} is on attempt ${task.attempt}: a newer assignment replaced yours. Stop and wait.`
  )
}

/** D120: the Tester's per-criterion results (index into the task's acceptance list). */
function criterionResultsArg(args: Readonly<Record<string, unknown>>): readonly OfficeCriterionResult[] | undefined {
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
function commandRunsArg(args: Readonly<Record<string, unknown>>): readonly OfficeCommandRun[] | undefined {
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
function reviewFilesArg(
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

type ReviewVerdict = OfficeReviewResult['verdict']

function reviewVerdictArg(args: Readonly<Record<string, unknown>>): ReviewVerdict {
  const verdict = text(args, 'verdict').trim()
  if (verdict !== 'approve' && verdict !== 'changes') {
    throw new Error('"verdict" must be approve or changes.')
  }
  return verdict
}

/** D104: every dependency must exist, else the task could never be assigned and the Tech Lead would not know why. */
async function dependsOnArg(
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
function lessonsArg(args: Readonly<Record<string, unknown>>): readonly string[] {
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

/** Reads the task first so a failed tool call gives the model one plain message instead of a store/format mix. */
async function requireTask(deps: OfficeToolDeps, taskId: string): Promise<OfficeTask> {
  const task = await deps.tasks.get(taskId)
  if (task === undefined) throw new Error(`No task with id ${taskId}.`)
  return task
}

/**
 * D104: the dependencies not done yet. A missing id counts as blocking too, so a task deleted by hand cannot unblock
 * work by accident.
 */
function blockedBy(task: OfficeTask, list: readonly OfficeTask[]): readonly string[] {
  if (task.dependsOn === undefined || task.dependsOn.length === 0) return []
  return task.dependsOn.filter((id) => list.find((candidate) => candidate.id === id)?.status !== 'done')
}

/**
 * D104: with plan approval on, the work needs a plan the person approved: the task's own, or its parent's (the Tech Lead
 * plans the user task once and then splits it into sub-tasks that carry no plan of their own).
 */
async function needsPlanApproval(deps: OfficeToolDeps, task: OfficeTask): Promise<boolean> {
  if (task.plan?.status === 'approved') return false
  if (task.parentId === undefined) return true
  const parent = await deps.tasks.get(task.parentId)
  return parent?.plan?.status !== 'approved'
}

/** The developer's display name when it is known, else its session id: the line must still identify who works on it. */
function developerNameOf(names: ReadonlyMap<string, string>, sessionId: string): string {
  return names.get(sessionId) ?? sessionId
}

/** D102: a task is on hold while any open question names it, or while its parent waits for the person. */
async function taskIsOnHold(deps: OfficeToolDeps, task: OfficeTask): Promise<boolean> {
  // The hub may have been given the task id or its title when the question was raised, so check both.
  if (await deps.questions.isTaskPending(task.id)) return true
  if (await deps.questions.isTaskPending(task.title)) return true
  if (task.parentId === undefined) return false

  const parent = await deps.tasks.get(task.parentId)
  if (parent === undefined) return false
  return (await deps.questions.isTaskPending(parent.id)) || (await deps.questions.isTaskPending(parent.title))
}

/**
 * D105: only the person starts a backlog task and only the person continues a paused one (app restart, quota, budget).
 * A sub-task also waits behind a paused parent, so the Tech Lead cannot route work around the person.
 */
async function requireTaskStartable(deps: OfficeToolDeps, task: OfficeTask): Promise<void> {
  if (task.status === 'backlog') throw new Error(`Task ${task.id} is in the backlog; the person starts it.`)
  if (task.paused !== undefined) {
    throw new Error(`Task ${task.id} is paused (${task.paused.reason}): the person must press Continue first.`)
  }
  if (task.parentId === undefined) return
  const parent = await deps.tasks.get(task.parentId)
  if (parent?.paused !== undefined) {
    throw new Error(`Task ${parent.id} is paused (${parent.paused.reason}): the person must press Continue first.`)
  }
}

/** D102: the review is recorded as a task note that starts with "Reviewed by <role>". */
function hasReviewNote(notes: readonly string[]): boolean {
  return notes.some((note) => note.split(/\r?\n/).some((line) => line.trimStart().startsWith('Reviewed by')))
}

function repoIdsText(repos: readonly { readonly id: string }[]): string {
  return repos.length === 0 ? 'there are no repos' : repos.map((repo) => repo.id).join(', ')
}

/**
 * D106: every repo a task is about, as the Tech Lead named them. An unknown id is refused here (a task about a repo
 * the office does not have would fail at its first developer) and a repeated id is kept once.
 */
function repoIdsArg(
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

/** D106: the repos a task is about, whether it was saved with several (repoIds) or only with its first one. */
function taskRepos(task: OfficeTask): readonly string[] {
  if (task.repoIds !== undefined) return task.repoIds
  return task.repoId === undefined ? [] : [task.repoId]
}

function taskLine(
  names: ReadonlyMap<string, string>,
  task: OfficeTask,
  onHold: boolean,
  blocked: readonly string[]
): string {
  const parts = [`- ${task.id}: ${task.status}, "${clip(task.title, LIST_TITLE_MAX)}"`]
  // D105: a priority says why a backlog task stands where it does; the rest says why nobody works on it.
  if (task.priority !== undefined && task.priority > 0) parts.push(`priority ${task.priority}`)
  if (task.issue !== undefined) parts.push(`issue #${task.issue.number}`)
  if (task.parentId !== undefined) parts.push(`parent ${task.parentId}`)
  // D106: a task across several repos says so; one repo is already implied by the developer's worktree.
  if (task.repoIds !== undefined && task.repoIds.length > 1) parts.push(`repos ${task.repoIds.join(', ')}`)
  if (onHold) parts.push('on hold')
  if (task.paused !== undefined) parts.push(`paused: ${task.paused.reason}`)
  // D104: the person can see why a task cannot start yet, without opening it.
  if (blocked.length > 0) parts.push(`blocked by ${blocked.join(', ')}`)
  if (task.developerSession !== undefined) parts.push(`developer ${developerNameOf(names, task.developerSession)}`)
  if (task.plan !== undefined) parts.push(`plan: ${task.plan.status}`)
  // D103: the person can see whether the work was tested and who the Tech Lead asked, without opening the task.
  if (task.test !== undefined) parts.push(`tested ${task.test.verdict}`)
  // D105: another merge landed after the verdict, so that pass no longer covers this branch.
  if (task.testStale === true) parts.push('test stale')
  if (task.ownerRole !== undefined) parts.push(`owner ${task.ownerRole}`)
  if (task.consulted !== undefined && task.consulted.length > 0) parts.push(`consulted: ${task.consulted.join(', ')}`)
  return parts.join(', ')
}

/** The assignment prompt: everything a developer needs to start, and how to report back. */
function assignmentPrompt(task: OfficeTask, instructions: string | undefined, attempt: number): string {
  const lines = [`[Office] Task ${task.id} (attempt ${attempt}): ${task.title}`, '', task.description]
  if (instructions !== undefined) lines.push('', 'Instructions:', instructions)
  lines.push('', REPORT_INSTRUCTION)
  // D120: a report names its dispatch, so a later assignment can tell an old report from a current one.
  lines.push(`This is attempt ${attempt}: pass attempt ${attempt} to office_report with every report.`)
  // D105: a pause is the person's call, so the developer must not spend more without it.
  lines.push('If the office pauses this task (budget, usage limit or an app restart), stop and wait for the person.')
  return lines.join('\n')
}

/**
 * The test request: the task, where the work is and what the developer reported, so the Tester can run the project's
 * own commands in the right folder instead of asking back.
 */
function testRequestPrompt(
  task: OfficeTask,
  folder: string,
  instructions: string | undefined,
  attempt: number
): string {
  const lines = [
    `[Office] Test task ${task.id}: ${task.title}`,
    '',
    task.description,
    '',
    `Developer folder: ${folder}`
  ]
  const recent = task.notes.slice(-TEST_RECENT_NOTES)
  if (recent.length > 0) lines.push('', 'Recent reports from the developer:', ...recent.map((note) => `- ${note}`))
  if (instructions !== undefined) lines.push('', 'Instructions:', instructions)
  lines.push('', TEST_INSTRUCTION)
  // D120: the verdict names its dispatch, so a stale Tester cannot close a newer assignment.
  lines.push(`This is attempt ${attempt}: pass attempt ${attempt} to office_test_report with the verdict.`)
  return lines.join('\n')
}

/** The latest answered question for one task (by answer time, not by raise order). */
function latestAnswerFor(questions: readonly OfficeQuestion[], taskId: string): OfficeQuestion | undefined {
  const wanted = taskId.trim().toLowerCase()
  let latest: OfficeQuestion | undefined
  for (const question of questions) {
    if (question.status !== 'answered' || question.task.trim().toLowerCase() !== wanted) continue
    if (latest === undefined || (question.answeredAt ?? 0) >= (latest.answeredAt ?? 0)) latest = question
  }
  return latest
}

function questionOptionsArg(raw: unknown, number: number): readonly OfficeQuestionOption[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(`Question ${number}: "options" must be a non-empty list.`)
  }
  const options: OfficeQuestionOption[] = []
  for (const item of raw) {
    if (!isRecord(item)) throw new Error(`Question ${number}: each option needs an "id" and a "label".`)
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    const label = typeof item.label === 'string' ? item.label.trim() : ''
    if (id.length === 0 || label.length === 0) {
      throw new Error(`Question ${number}: each option needs an "id" and a "label".`)
    }
    if (options.some((option) => option.id === id)) {
      throw new Error(`Question ${number}: option id "${id}" is used twice.`)
    }
    if (item.description !== undefined && item.description !== null && typeof item.description !== 'string') {
      throw new Error(`Question ${number}: an option "description" must be text.`)
    }
    const description = typeof item.description === 'string' ? item.description.trim() : ''
    options.push({ id, label, ...(description.length > 0 ? { description } : {}) })
  }
  return options
}

/** One question of the batch, validated into the hub's draft shape (allow_other -> allowOther). */
function questionDraftArg(raw: unknown, number: number): OfficeQuestionDraft {
  if (!isRecord(raw)) throw new Error(`Question ${number} must be an object with "text" and "kind".`)
  const questionText = typeof raw.text === 'string' ? raw.text.trim() : ''
  if (questionText.length === 0) throw new Error(`Question ${number} needs its "text".`)

  const rawKind = raw.kind
  if (typeof rawKind !== 'string' || !(OFFICE_QUESTION_KINDS as readonly string[]).includes(rawKind)) {
    throw new Error(`Question ${number}: "kind" must be one of ${OFFICE_QUESTION_KINDS.join(', ')}.`)
  }
  const kind = rawKind as OfficeQuestionKind
  const needsChoices = kind === 'single' || kind === 'multi'
  const options = raw.options === undefined || raw.options === null ? undefined : questionOptionsArg(raw.options, number)
  if (needsChoices && options === undefined) {
    throw new Error(`Question ${number}: kind "${kind}" needs options to choose from.`)
  }

  const recommended = typeof raw.recommended === 'string' ? raw.recommended.trim() : ''
  if (recommended.length > 0 && options !== undefined && !options.some((option) => option.id === recommended)) {
    throw new Error(`Question ${number}: "recommended" must be one of its option ids.`)
  }
  if (raw.allow_other !== undefined && raw.allow_other !== null && typeof raw.allow_other !== 'boolean') {
    throw new Error(`Question ${number}: "allow_other" must be true or false.`)
  }

  return {
    text: questionText,
    kind,
    ...(options !== undefined ? { options } : {}),
    ...(recommended.length > 0 ? { recommended } : {}),
    // D145: the person always gets a free-text answer path for single/multi (allow_other ignored when false).
    ...(needsChoices ? { allowOther: true } : typeof raw.allow_other === 'boolean' ? { allowOther: raw.allow_other } : {})
  }
}

/** D102: the new batch shape, plus the old single `question` string so sessions launched before it still work. */
function questionDraftsArg(args: Readonly<Record<string, unknown>>): readonly OfficeQuestionDraft[] {
  const raw = args.questions
  if (raw === undefined || raw === null) {
    const single = optionalText(args, 'question')?.trim()
    if (single === undefined) {
      throw new Error('"questions" is required: send 1 to 10 questions (or the older single "question").')
    }
    return [{ text: single, kind: 'text' }]
  }
  if (!Array.isArray(raw)) throw new Error('"questions" must be a list of questions.')
  if (raw.length < 1 || raw.length > QUESTION_BATCH_MAX) {
    throw new Error(`"questions" must have between 1 and ${QUESTION_BATCH_MAX} questions.`)
  }
  return raw.map((item, index) => questionDraftArg(item, index + 1))
}

/**
 * PM ownership transfer: wakes the target, records ownerRole, and sends a real brief (not Q&A).
 * Tester handoffs go to the ticket-bound Tester session (with a repo worktree when the task has a repo).
 */
function handoffTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  const advisors = deps.advisorRoles()
  const titled = advisorTitledList(advisors, deps)
  return {
    name: 'office_handoff',
    description: `Hands a task to exactly one owner (${titled}). Use this instead of office_ask when you are transferring ownership: it records the owner, clears stuck state, and types a brief into that role's session. Prefer techlead for implementation and tester for testing-only work. One task starts with one owner. Optional "size" (S, M or L) records how big you judged the task and is named in the handoff text.`,
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task to hand off.' },
        role: { type: 'string', enum: [...advisors], description: 'The first owner role.' },
        expected: { type: 'string', description: 'The outcome this owner must produce.' },
        constraints: { type: 'string', description: 'Limits, ticket context, and what not to do (optional).' },
        size: {
          type: 'string',
          enum: [...OFFICE_TASK_SIZES],
          description: 'How big the task is: S, M or L (optional).'
        }
      },
      ['task_id', 'role', 'expected']
    ),
    run: async (args) => {
      if (caller.role !== 'pm') {
        throw new Error('Only the Project Manager may use office_handoff.')
      }
      const taskId = text(args, 'task_id').trim()
      const expected = text(args, 'expected').trim()
      const constraints = optionalText(args, 'constraints')?.trim() ?? ''
      const size = sizeArg(args)
      const ownerRole = advisorRoleArg(args, deps)
      if (ownerRole === 'pm') {
        throw new Error('You cannot hand a task to yourself; choose techlead, tester, ba, sa, dba or another adviser.')
      }
      const task = await requireTask(deps, taskId)
      if (task.status === 'done' || task.status === 'cancelled' || task.status === 'backlog') {
        throw new Error(`Task ${task.id} is ${task.status}; there is nothing to hand off.`)
      }
      await requireTaskStartable(deps, task)
      // D119: handing work to a new owner while the person's answers are open would route around their decision.
      if (await taskIsOnHold(deps, task)) {
        throw new Error(`Task ${task.id} is on hold until the real person answers; hand it off after the answers.`)
      }
      if (!deps.advisorRoles().includes(ownerRole)) {
        throw new Error(`${ownerRole} is not an adviser now; hand off to ${advisorList(deps.advisorRoles())}.`)
      }

      const toTester = ownerRole === 'tester'
      const target = toTester ? await deps.ensureTester(task) : await deps.ensureAdvisor(ownerRole)
      const refreshed = (await deps.tasks.get(task.id)) ?? task
      const nextIntent = toTester || refreshed.intent === 'test' ? 'test' : refreshed.intent
      const briefTask: OfficeTask = {
        ...refreshed,
        ownerRole,
        testerSession: toTester ? target.sessionId : refreshed.testerSession,
        ...(nextIntent !== undefined ? { intent: nextIntent } : {})
      }
      const brief = deps.handoffBrief(briefTask, ownerRole, expected, constraints)
      const label = `Handoff to ${deps.template(ownerRole).title}`

      const updated = await deps.tasks.update(task.id, {
        ownerRole,
        stuck: null,
        status: 'in-progress',
        ...(toTester ? { intent: 'test', testerSession: target.sessionId } : {}),
        ...(size !== undefined ? { size } : {}),
        note: `Handed to ${deps.template(ownerRole).title}${toTester ? ' for testing' : ''}: ${clip(expected, CONSULT_NOTE_MAX)}`
      })
      await deps.sendStep(updated.id, target.sessionId, label, brief)
      deps.log('office_handoff', `${caller.role} → ${ownerRole} for ${updated.id}`, updated.id)
      const sizeNote = size !== undefined ? ` Size: ${size}.` : ''
      return `Handed task ${updated.id} to ${deps.template(ownerRole).title} (session ${target.sessionId}).${sizeNote}`
    }
  }
}

/**
 * D123: the PM's nudge: one status check to the task's current owner (the developer reports, an adviser continues or
 * names its blocker). Refuses a finished task; a task with nobody to nudge gets the wiring's own clear error.
 */
function nudgeTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_nudge',
    description:
      'Sends the current owner of one task a status check (a nudge): a developer reports where it is, an adviser continues or names what blocks it. PM only. Use it on a task that has no progress or is stuck. "message" adds one line about what the owner should look at (optional).',
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task to nudge.' },
        message: { type: 'string', description: 'One line for the owner about what to look at (optional).' }
      },
      ['task_id']
    ),
    run: async (args) => {
      if (caller.role !== 'pm') throw new Error('Only the Project Manager may use office_nudge.')
      const taskId = text(args, 'task_id').trim()
      const rawMessage = optionalText(args, 'message')?.trim() ?? ''
      if (rawMessage.length > NUDGE_MESSAGE_MAX) {
        throw new Error(`"message" must be at most ${NUDGE_MESSAGE_MAX} characters.`)
      }
      const task = await requireTask(deps, taskId)
      if (task.status === 'done' || task.status === 'cancelled') {
        throw new Error(`Task ${task.id} is ${task.status}; there is nothing to nudge.`)
      }
      await deps.nudgeTask(task.id, rawMessage.length > 0 ? rawMessage : undefined)
      deps.log('office_nudge', `${caller.role} nudged the owner of ${task.id}`, task.id)
      const owner = task.ownerRole ?? 'pm'
      return `Nudged the owner (${owner}) of task ${task.id}: ${clip(task.title, LIST_TITLE_MAX)}`
    }
  }
}

/**
 * D119: the adviser never answered (timed out, still busy, or cut by the usage limit). A retry or a reroute cannot
 * change that, so the asker is told and continues without it.
 */
function adviserWasBusy(message: string): boolean {
  const detail = message.toLowerCase()
  return detail.includes('did not finish') || detail.includes('busy') || detail.includes('usage limit')
}

/** D119: one retry on the same adviser for a transient failure; a busy adviser is not retried. */
async function askWithRetry(
  deps: OfficeToolDeps,
  role: OfficeAdvisorRole,
  from: OfficeRole,
  question: string,
  opts: { readonly taskId?: string } | undefined
): Promise<string> {
  try {
    return await deps.askRole(role, from, question, opts)
  } catch (firstError) {
    if (adviserWasBusy(errorMessage(firstError))) throw firstError
    return deps.askRole(role, from, question, opts)
  }
}

/** The answer arrived in time, or the wait ran out; the late answer keeps running in the background. */
function settleWithin<T>(
  promise: Promise<T>,
  ms: number
): Promise<{ readonly timedOut: false; readonly value: T } | { readonly timedOut: true }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve({ timedOut: true }), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve({ timedOut: false, value })
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

/** D120: the task keeps the failure for the person, exactly like an in-time failure. */
async function recordAskStuck(
  deps: OfficeToolDeps,
  task: OfficeTask | undefined,
  role: OfficeAdvisorRole,
  error: unknown
): Promise<void> {
  if (task === undefined) return
  const nextCount = (task.stuck?.count ?? 0) + 1
  const detail = clip(errorMessage(error), CONSULT_NOTE_MAX)
  const escalation =
    nextCount >= 2
      ? ` Auto-escalation armed after ${String(nextCount)} failures: use task action "reroute" to send it back to PM.`
      : ''
  await deps.tasks.update(task.id, {
    stuck: { role, message: detail, at: Date.now(), count: nextCount },
    note: `Adviser ${deps.template(role).title} did not respond: ${detail}.${escalation}`.trim()
  })
}

/** The person's task view only needs the fact and a hint of the question; the store adds the role once. */
async function recordConsulted(
  deps: OfficeToolDeps,
  task: OfficeTask | undefined,
  role: OfficeAdvisorRole,
  question: string
): Promise<void> {
  if (task === undefined) return
  await deps.tasks.update(task.id, {
    consulted: role,
    stuck: null,
    note: `Consulted ${deps.template(role).title}: ${clip(question, CONSULT_NOTE_MAX)}`
  })
}

function askTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  const advisors = deps.advisorRoles()
  const titled = advisorTitledList(advisors, deps)
  return {
    name: 'office_ask',
    description: `Asks one of the office advisers (${titled}) a question. It waits up to 60 seconds for the answer and returns it when it comes. If the adviser is still working after that, carry on: the answer is typed into your session later as "[Office] Answer from <title> ...". Use it when you need a decision or information from another role before you can continue. Your role's template lists which roles you may ask; asking yourself or a role outside that list fails. The answer is prefixed with the adviser's title. Consult only the advisers a task needs, not all of them; pass task_id so the task records who was consulted and the person can see why. The asked role can read the task with office_get_task.`,
    inputSchema: schema(
      {
        role: { type: 'string', enum: [...advisors], description: 'The adviser role to ask.' },
        question: { type: 'string', description: 'The question, with the context the adviser needs to answer it.' },
        task_id: {
          type: 'string',
          description:
            'The task this question is for (optional for most roles; required when role is tester). The task records who was consulted; for tester it also selects the ticket-bound Tester · <ticket> session.'
        }
      },
      ['role', 'question']
    ),
    run: async (args) => {
      const role = advisorRoleArg(args, deps)
      const question = text(args, 'question').trim()
      const taskId = optionalText(args, 'task_id')?.trim()
      const allowed = deps.template(caller.role).mayAsk
      if (role === caller.role) {
        throw new Error(`You cannot ask yourself (${caller.role}); ask ${allowedText(allowed)} instead.`)
      }
      if (!allowed.includes(role)) {
        throw new Error(`${caller.role} may not ask ${role}; ask ${allowedText(allowed)} instead.`)
      }

      // Read the task before asking: a successful answer should not be lost to a lookup done afterwards.
      const task = taskId === undefined ? undefined : await deps.tasks.get(taskId)
      if (
        task?.intent === 'test' &&
        TEST_INTENT_BLOCKED_ADVISERS.includes(role) &&
        caller.role !== 'tester' &&
        caller.role !== 'techlead'
      ) {
        throw new Error(
          `Task ${task.id} is test-only: ask tester or techlead first, and ask ${role} only for a concrete blocker.`
        )
      }
      if (role === 'tester' && (taskId === undefined || taskId.length === 0)) {
        throw new Error('Asking the Tester requires task_id so the ticket-bound Tester session is used.')
      }
      const askOpts = taskId !== undefined ? { taskId } : undefined
      // D119: the adviser can read the task itself with office_get_task, so the ask carries the id it names.
      const askedQuestion = taskId !== undefined ? `Task ${taskId}: ${question}` : question
      deps.log('office_ask', `${caller.role} asks ${role}: ${clip(question, LOG_TEXT_MAX)}`, taskId)
      const title = deps.template(role).title
      const attempt = askWithRetry(deps, role, caller.role, askedQuestion, askOpts)

      let answer: string
      try {
        const settled = await settleWithin(attempt, askWaitMs)
        if (settled.timedOut) {
          // D120: the asker carries on; the answer is typed into its session when it comes.
          const taskSuffix = task === undefined ? '' : ` (task ${task.id})`
          void attempt.then(
            async (lateAnswer) => {
              try {
                await deps.sendPrompt(
                  caller.sessionId,
                  `[Office] Answer from ${title}${taskSuffix}: ${lateAnswer.trim()}`
                )
              } catch {
                // The session may be gone; the task note still records the answer.
              }
              await recordConsulted(deps, task, role, question).catch(() => undefined)
            },
            async (lateError) => {
              const detail = clip(errorMessage(lateError), CONSULT_NOTE_MAX)
              try {
                await deps.sendPrompt(
                  caller.sessionId,
                  `[Office] ${title} could not answer: ${detail}. Continue without it or ask another role.`
                )
              } catch {
                // The session may be gone; the stuck mark still records the failure.
              }
              await recordAskStuck(deps, task, role, lateError).catch(() => undefined)
            }
          )
          return `${title} is still working on it; carry on. Its answer will be typed into your session as "[Office] Answer from ${title} ...".`
        }
        answer = settled.value
      } catch (error) {
        // D119: an adviser that never answered is told, not rerouted; the asker asks another role itself.
        if (adviserWasBusy(errorMessage(error))) {
          deps.log('office_ask', `${role} busy for ${caller.role}`, taskId)
          return `${title} is busy and did not answer within the wait. Continue without it, ask another role, or try again later.`
        }
        await recordAskStuck(deps, task, role, error)
        throw new Error(`${errorMessage(error)} Ask another role with office_ask, or tell the PM.`)
      }
      await recordConsulted(deps, task, role, question)
      return `${title} answers: ${answer.trim()}`
    }
  }
}

/**
 * D117: whether this Tester may take over `task.testerSession` (ticket-name match, unbound, or dead bind).
 * Prevents a random shared Tester from stealing another ticket's work unless the bind is gone.
 */
function testerMayClaim(caller: OfficeCaller, task: OfficeTask, deps: OfficeToolDeps): boolean {
  if (caller.role !== 'tester') return false
  // Unbound (or already ours): any Tester may claim / continue — Tech Lead request-test path starts unbound.
  if (task.testerSession === undefined || task.testerSession === caller.sessionId) return true
  if (deps.testerSessionExists?.(task.testerSession) === false) return true
  const name = (caller.sessionName ?? '').toLowerCase()
  if (name.length === 0) return false
  const ticket = task.ticketId?.trim().toLowerCase()
  if (ticket !== undefined && ticket.length > 0 && name.includes(ticket)) return true
  return name.includes(task.id.toLowerCase())
}

/**
 * D117: rebinds `testerSession` to the calling Tester when allowed, so hub answers and reports use the live session.
 *
 * @param {OfficeCaller} caller - the MCP caller
 * @param {OfficeTask} task - the task being reported on or resumed
 * @param {OfficeToolDeps} deps - task store and optional session existence check
 * @returns {Promise<OfficeTask>} - the task after any rebind
 * @throws {Error} - when another live Tester still owns the task and this caller may not claim it
 */
async function ensureCallerOwnsTesterTask(
  caller: OfficeCaller,
  task: OfficeTask,
  deps: OfficeToolDeps
): Promise<OfficeTask> {
  if (caller.role !== 'tester') return task
  if (task.testerSession === caller.sessionId) return task
  if (!testerMayClaim(caller, task, deps)) {
    const bound = task.testerSession ?? 'none'
    throw new Error(
      `Task ${task.id} is bound to another Tester session (${bound}), not yours (${caller.sessionId}). ` +
        `Use the ticket Tester session (name includes ${task.ticketId?.trim() || task.id}), or call office_resume_task from that session to reclaim it.`
    )
  }
  const previous = task.testerSession
  // Rebind only — do not flip ownerRole/intent (a Tech Lead request-test must stay non–test-only).
  // First bind is silent (no task note); a rebound from another session is logged on the task.
  const updated = await deps.tasks.update(task.id, {
    testerSession: caller.sessionId,
    ...(previous !== undefined
      ? { note: `Tester session rebound from ${previous} to ${caller.sessionId}` }
      : {})
  })
  deps.log(
    'office_tester_claim',
    `${caller.sessionId} claimed ${task.id}${previous !== undefined ? ` from ${previous}` : ''}`,
    task.id
  )
  return updated
}

function listTasksTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_list_tasks',
    description:
      'Lists the office tasks in one line each: id, status, title, priority, parent task, the repos of a task that spans several, whether it is on hold, its pause and its reason, its GitHub issue, whether the test is stale, and the developer working on it. Backlog tasks are listed too, so you can read what the person saved for later. Use it to see what the office is doing; it reads the shared task store, so it is the same for every role.',
    inputSchema: schema({}),
    run: async () => {
      const tasks = await deps.tasks.list()
      deps.log('office_list_tasks', `${caller.role} listed ${tasks.length} tasks`)
      if (tasks.length === 0) return 'No tasks.'
      const names = new Map(deps.listDevelopers().map((developer) => [developer.sessionId, developer.name]))
      const lines: string[] = []
      for (const task of tasks) {
        lines.push(taskLine(names, task, await taskIsOnHold(deps, task), blockedBy(task, tasks)))
      }
      return lines.join('\n')
    }
  }
}

function getTaskTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_get_task',
    description:
      'Reads one task in full, read-only: id, title, status, intent, ticket, the branch or commit a test-only task tests, the repos by name, the owner role, the parent, the whole description, the last 10 notes, the Tester verdict, the acceptance criteria and their latest results, the review verdict, the PR (url, state, checks), the plan status and the report summary. Use it for the task you are asked about (office_ask names it), or before deciding the next step. Works for every role.',
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task id to read.' }
      },
      ['task_id']
    ),
    run: async (args) => {
      const task = await requireTask(deps, text(args, 'task_id').trim())
      deps.log('office_get_task', `${caller.role} read ${task.id}`, task.id)
      const repos = taskRepos(task)
      const repoNames = repos.map((id) => deps.repos().find((repo) => repo.id === id)?.name ?? id)
      const notes = task.notes.slice(-10)
      const lines = [
        `Task ${task.id}: ${task.title}`,
        `Status: ${task.status}`,
        `Intent: ${task.intent ?? 'none'}`,
        `Ticket: ${task.ticketId ?? 'none'}`,
        `Test ref: ${task.testRef ?? 'none'}`,
        `Repos: ${repoNames.length === 0 ? 'none' : repoNames.join(', ')}`,
        `Owner: ${task.ownerRole ?? 'none'}`,
        `Parent: ${task.parentId ?? 'none'}`,
        // D121: the tool knows the route id, not its name, so the line stays short.
        ...(task.flowRouteId !== undefined
          ? [`Flow: ${task.flowRouteId} step ${String((task.flowStep ?? 0) + 1)}`]
          : []),
        'Description:',
        task.description,
        `Last notes (${notes.length} of ${task.notes.length}):`,
        ...(notes.length === 0 ? ['- none'] : notes.map((note) => `- ${note}`)),
        `Test: ${task.test === undefined ? 'none' : `${task.test.verdict} — ${task.test.summary}`}`,
        `Plan: ${task.plan?.status ?? 'none'}`,
        `Report: ${task.report?.summary ?? 'none'}`
      ]
      // D120: the criteria, their last results, the review and the PR are what the person checks before a close.
      if (task.acceptance !== undefined && task.acceptance.length > 0) {
        lines.push('Acceptance:', ...task.acceptance.map((criterion, index) => `- ${String(index + 1)}. ${criterion}`))
      }
      if (task.test?.criteria !== undefined && task.test.criteria.length > 0) {
        lines.push(
          'Criteria results:',
          ...task.test.criteria.map(
            (result) => `- #${String(result.index)} ${result.pass ? 'pass' : 'fail'}${result.note.length > 0 ? `: ${result.note}` : ''}`
          )
        )
      }
      if (task.review !== undefined) {
        lines.push(`Review: ${task.review.verdict} by ${task.review.by} — ${task.review.summary}`)
      }
      if (task.pr !== undefined) {
        const failing = task.pr.failing === undefined ? '' : ` (failing: ${task.pr.failing.join(', ')})`
        lines.push(`PR: ${task.pr.url}, ${task.pr.state}, checks ${task.pr.checks}${failing}`)
      }
      return lines.join('\n')
    }
  }
}

/**
 * D119: an adviser that owns a task through a handoff reports back to the PM. "done" records the deliverable and puts the
 * task back with the PM in planning, so one owner is chosen again; "blocked" marks it stuck for the PM.
 */
async function adviserReport(
  deps: OfficeToolDeps,
  role: OfficeAdvisorRole,
  task: OfficeTask,
  status: ReportStatus,
  message: string
): Promise<string> {
  const title = deps.template(role).title
  const pm = deps.pmSession()
  if (status === 'done') {
    const updated = await deps.tasks.update(task.id, {
      ownerRole: 'pm',
      status: 'planning',
      stuck: null,
      note: message
    })
    if (pm !== undefined) {
      await deps.sendStep(
        task.id,
        pm,
        `${title} finished ${task.id}`,
        `[Office] ${title} finished its part of task ${task.id}: ${message}. Decide the next owner with office_handoff, or close it.`
      )
    }
    deps.log('office_report', `${role} done ${task.id}`, task.id)
    return pm === undefined
      ? `Task ${updated.id} is back with the PM in planning.`
      : `Task ${updated.id} is back with the PM in planning; the PM was told.`
  }
  if (status === 'blocked') {
    const updated = await deps.tasks.update(task.id, {
      status: 'in-progress',
      note: `BLOCKED: ${message}`,
      stuck: { role, message: clip(message, CONSULT_NOTE_MAX), at: Date.now(), count: (task.stuck?.count ?? 0) + 1 }
    })
    if (pm !== undefined) {
      await deps.sendStep(
        task.id,
        pm,
        `${title} is blocked on ${task.id}`,
        `[Office] ${title} is blocked on task ${task.id}: ${message}. Decide how to unblock it, choose another owner with office_handoff, or close it.`
      )
    }
    deps.log('office_report', `${role} blocked ${task.id}`, task.id)
    return pm === undefined
      ? `Task ${updated.id} is now in-progress and marked stuck.`
      : `Task ${updated.id} is now in-progress and marked stuck; the PM was told.`
  }
  // Any other progress: the adviser keeps the task and the PM hears where it stands.
  const updated = await deps.tasks.update(task.id, { status, note: message, stuck: null })
  if (pm !== undefined) {
    await deps.sendStep(
      task.id,
      pm,
      `${title} reported ${status}`,
      `[Office] ${title} reported on ${task.id}: ${status} - ${message}`
    )
  }
  deps.log('office_report', `${role} ${status} ${task.id}`, task.id)
  return pm === undefined
    ? `Task ${updated.id} is now ${updated.status}.`
    : `Task ${updated.id} is now ${updated.status}; the PM was told.`
}

function reportTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_report',
    description: `Reports progress on the task assigned to you. status is one of ${REPORT_STATUSES.join(', ')}. "done" is recorded as "review" because only the Tech Lead (or a test-only pass) closes a task; "blocked" is recorded as "in-progress" with a "BLOCKED: " note and a stuck mark — it does NOT put the task in Waiting for you or the Question hub. If the real person must decide, call office_raise_question after (or instead of) blocked; never ask them in your session. The message is added to the task notes and sent to the Tech Lead (or PM for Tester-owned work). The developer or ticket-bound Tester for the task may report. Fails while the task or its parent is on hold for the real person's answers. A task paused for its budget still takes the report, and the answer tells you to stop and wait. An adviser that owns a task through a handoff may report too: "done" records the deliverable and gives the task back to the PM in planning, "blocked" marks it stuck, and the PM is told both times.`,
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task id you were assigned.' },
        status: { type: 'string', enum: [...REPORT_STATUSES], description: 'Your progress on the task.' },
        message: { type: 'string', description: 'What you changed, what you tested, and what is still missing or blocking you.' },
        attempt: {
          type: 'integer',
          minimum: 1,
          description: 'The dispatch attempt named in your assignment (optional; a newer assignment makes this report stale).'
        }
      },
      ['task_id', 'status', 'message']
    ),
    run: async (args) => {
      const taskId = text(args, 'task_id').trim()
      const status = reportStatusArg(args)
      const message = text(args, 'message').trim()
      const attempt = attemptArg(args)
      let task = await requireTask(deps, taskId)
      if (caller.role === 'tester') {
        task = await ensureCallerOwnsTesterTask(caller, task, deps)
      }
      requireCurrentAttempt(task, attempt)
      const isDeveloper = task.developerSession === caller.sessionId
      const isTester = task.testerSession === caller.sessionId && caller.role === 'tester'
      // D119: an adviser may own the task after a handoff; it reports back to the PM, never as a developer or Tester.
      const adviserRole = isAdvisorRole(caller.role) ? caller.role : undefined
      const isAdviserOwner =
        !isDeveloper && !isTester && adviserRole !== undefined && task.ownerRole === adviserRole
      if (!isDeveloper && !isTester && !isAdviserOwner) {
        throw new Error(`Task ${task.id} is not assigned to you (session ${caller.sessionId}).`)
      }
      // The assignee must stop, not keep changing the code while the person decides.
      if (await taskIsOnHold(deps, task)) {
        throw new Error(`Task ${task.id} is on hold until the real person answers; wait for the Tech Lead.`)
      }
      if (isAdviserOwner && adviserRole !== undefined) {
        return adviserReport(deps, adviserRole, task, status, message)
      }

      // blocked still keeps the assignee working; done waits for review.
      const nextStatus: OfficeTaskStatus = status === 'done' ? 'review' : status === 'blocked' ? 'in-progress' : status
      const note = status === 'blocked' ? `BLOCKED: ${message}` : message
      const updated = await deps.tasks.update(task.id, {
        status: nextStatus,
        note,
        ...(status === 'blocked'
          ? {
              stuck: {
                role: isTester ? 'tester' : (task.ownerRole ?? 'techlead'),
                message: clip(message, CONSULT_NOTE_MAX),
                at: Date.now(),
                count: (task.stuck?.count ?? 0) + 1
              }
            }
          : { stuck: null })
      })

      deps.log('office_report', `${caller.sessionId} ${status} ${task.id}`, task.id)
      const notifySession = isTester ? deps.pmSession() ?? deps.techLeadSession() : deps.techLeadSession()
      const who =
        deps.listDevelopers().find((candidate) => candidate.sessionId === caller.sessionId)?.name ??
        (isTester ? deps.template('tester').title : caller.sessionId)
      // D120: the app's flow may send a developer's done straight to the Tester; when it did, the Tech Lead is not woken.
      let flowText = ''
      let flowHandled = false
      if (isDeveloper && status === 'done' && deps.flowEvent !== undefined) {
        try {
          const outcome = await deps.flowEvent({ kind: 'developer-done', taskId: task.id, by: who, message })
          if (outcome.handled) {
            flowHandled = true
            flowText = outcome.text
          }
        } catch {
          // A broken flow must not lose the report; fall back to telling the Tech Lead.
        }
      }
      if (!flowHandled && notifySession !== undefined) {
        await deps.sendStep(
          task.id,
          notifySession,
          `${who} reported ${status}`,
          `[Office] ${who} reported on ${task.id}: ${status} - ${message}`
        )
      }
      if (flowHandled) {
        return `Task ${task.id} is now ${updated.status}.${flowText.length > 0 ? ` ${flowText}` : ''}`
      }
      // D105: the report still counts (it is the evidence of what was spent), but a budget pause means no more work.
      const pausedNote =
        task.paused?.reason === 'budget' ? ' The task is paused: the budget was reached; stop and wait.' : ''
      const blockedHubHint =
        status === 'blocked'
          ? ' IMPORTANT: office_report blocked does NOT reach the Question hub. Ask ba/techlead with office_ask first; only if they cannot unblock you (or it is truly person-only), call office_raise_question. Never ask the real person in your session.'
          : ''
      return notifySession === undefined
        ? `Task ${task.id} is now ${updated.status}.${pausedNote}${blockedHubHint}`
        : `Task ${task.id} is now ${updated.status}; the office was told.${pausedNote}${blockedHubHint}`
    }
  }
}

function createTaskTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_create_task',
    description:
      'Creates a developer task with a title and a description (goal, acceptance criteria, files or area it touches). It starts in "planning"; assign it with office_assign when a developer is ready. Optionally name the parent task this sub-task belongs to, the repo it is about (repo_id; the parent\'s repo is used by default) or every repo it spans (repo_ids; repo_id, when given, must be one of them and comes first), the tasks it depends on, the acceptance criteria the Tester must check (acceptance), and the files the sub-task will touch (scope: paths or globs, up to 20); a sub-task without a repo_id or repo_ids inherits its parent\'s repos, and the task cannot be assigned until its dependencies are done. Returns the new task id.',
    inputSchema: schema(
      {
        title: { type: 'string', description: 'Short task title.' },
        description: { type: 'string', description: 'What to build, its acceptance criteria and what it touches.' },
        parent_id: { type: 'string', description: 'The user task this sub-task belongs to (optional).' },
        repo_id: { type: 'string', description: 'The repo id the task is about (optional; defaults to the parent\'s repo).' },
        repo_ids: {
          type: 'array',
          description:
            'Every repo id the task spans when it needs several (optional; repo_id, when given, must be one of them and comes first). Each developer then needs a repo_id of its own.',
          items: { type: 'string' }
        },
        depends_on: {
          type: 'array',
          description: 'Task ids that must be done before this one may be assigned (optional).',
          items: { type: 'string' }
        },
        acceptance: {
          type: 'array',
          maxItems: OFFICE_ACCEPTANCE_MAX,
          description: `The acceptance criteria the Tester checks (optional; up to ${OFFICE_ACCEPTANCE_MAX}, ${OFFICE_CRITERION_MAX} characters each).`,
          items: { type: 'string' }
        },
        scope: {
          type: 'array',
          maxItems: OFFICE_SCOPE_MAX,
          description: `The files this sub-task will touch (optional; up to ${OFFICE_SCOPE_MAX} paths or globs, ${OFFICE_SCOPE_ITEM_MAX} characters each).`,
          items: { type: 'string' }
        }
      },
      ['title', 'description']
    ),
    run: async (args) => {
      const title = text(args, 'title').trim()
      const description = text(args, 'description').trim()
      const parentId = optionalText(args, 'parent_id')?.trim()
      const requestedRepoId = optionalText(args, 'repo_id')?.trim()
      const dependsOn = await dependsOnArg(args, deps)
      const acceptance = acceptanceArg(args)
      const scope = scopeArg(args)
      const parent = parentId === undefined ? undefined : await requireTask(deps, parentId)
      const repos = deps.repos()
      const requestedRepoIds = repoIdsArg(args, repos)

      if (requestedRepoId !== undefined && !repos.some((repo) => repo.id === requestedRepoId)) {
        throw new Error(`No repo with id ${requestedRepoId}; choose one of ${repoIdsText(repos)}.`)
      }
      if (requestedRepoId !== undefined && requestedRepoIds !== undefined && !requestedRepoIds.includes(requestedRepoId)) {
        throw new Error(`repo_id ${requestedRepoId} must be one of repo_ids (${requestedRepoIds.join(', ')}).`)
      }

      // D106: a task may span several repos; repoId stays the first so every older reader keeps its repo.
      let repoIds = requestedRepoIds
      if (repoIds !== undefined && requestedRepoId !== undefined) {
        repoIds = [requestedRepoId, ...repoIds.filter((id) => id !== requestedRepoId)]
      }
      let repoId = requestedRepoId ?? repoIds?.[0]
      // A sub-task works on its parent's repos unless the Tech Lead names its own.
      if (repoId === undefined && repoIds === undefined) {
        repoId = parent?.repoId ?? parent?.repoIds?.[0]
        repoIds = parent?.repoIds
      }

      const task = await deps.tasks.create({
        title,
        description,
        origin: 'techlead',
        ...(parentId !== undefined ? { parentId } : {}),
        ...(repoId !== undefined ? { repoId } : {}),
        ...(repoIds !== undefined ? { repoIds } : {}),
        ...(dependsOn !== undefined ? { dependsOn } : {}),
        ...(acceptance !== undefined ? { acceptance } : {}),
        ...(scope !== undefined ? { scope } : {})
      })
      deps.log('office_create_task', `${caller.role} created ${task.id}: ${clip(title, LOG_TEXT_MAX)}`, task.id)
      const blocked = blockedBy(task, await deps.tasks.list())
      return blocked.length === 0
        ? `Created task ${task.id} (${task.status}).`
        : `Created task ${task.id} (${task.status}); blocked by ${blocked.length}: ${blocked.join(', ')}.`
    }
  }
}

interface DeveloperCreation {
  readonly developer: { readonly sessionId: string; readonly name: string }
  /** The repo name (or id) the developer branches from, when it has one. */
  readonly repoLabel?: string
  /** True when the service gave it a new worktree of a repo (no existing worktree was named). */
  readonly newWorktree: boolean
}

/** D120: everything resolved before a developer exists, so a full-slot queue can keep the same name/repo/agent. */
interface DeveloperTarget {
  /** The name the Tech Lead asked for (the queued developer keeps this). */
  readonly name: string
  /** The session name with the ticket and task suffix. */
  readonly developerName: string
  readonly task?: OfficeTask
  readonly worktreeId?: string
  readonly cwd?: string
  readonly repoId?: string
  readonly agent?: OfficeDeveloperAgent
}

/**
 * D119: the shared checks of office_create_developer and office_assign_developer (plan approval, backlog, pause, the
 * one-repo-per-developer rule), and the name suffix. Resolving it apart lets a full-slot queue record the same target.
 */
async function resolveDeveloperTarget(
  deps: OfficeToolDeps,
  args: Readonly<Record<string, unknown>>
): Promise<DeveloperTarget> {
  const name = text(args, 'name').trim()
  const worktreeId = optionalText(args, 'worktree_id')?.trim()
  const cwd = optionalText(args, 'cwd')?.trim()
  const taskId = optionalText(args, 'task_id')?.trim()
  const agent = developerAgentArg(args)
  const approvePlan = deps.approvePlan()
  const repos = deps.repos()
  if (approvePlan && taskId === undefined) {
    throw new Error('"task_id" is required while the person approves plans: send the plan with office_submit_plan and wait.')
  }

  let repoId = optionalText(args, 'repo_id')?.trim()
  let task: OfficeTask | undefined
  if (repoId !== undefined && !repos.some((repo) => repo.id === repoId)) {
    throw new Error(`No repo with id ${repoId}; choose one of ${repoIdsText(repos)}.`)
  }
  if (taskId !== undefined) {
    task = await requireTask(deps, taskId)
    // D105: creating the developer is starting the work, so the person's backlog and pause hold here too.
    await requireTaskStartable(deps, task)
    if (approvePlan && (await needsPlanApproval(deps, task))) {
      throw new Error(`Task ${task.id} waits for the person's approval of the plan: send it with office_submit_plan and wait.`)
    }
    // D106: a task across several repos gets one developer per repo, so it must say which one this one works in.
    if (repoId !== undefined && task.repoIds !== undefined && !task.repoIds.includes(repoId)) {
      throw new Error(`Repo ${repoId} is not one of task ${task.id}'s repositories (${task.repoIds.join(', ')}).`)
    }
    if (repoId === undefined) {
      const wanted = taskRepos(task)
      if (wanted.length > 1) {
        throw new Error(
          `Task ${task.id} spans several repositories (${wanted.join(', ')}): pass repo_id to say which one this developer works in.`
        )
      }
      repoId = wanted[0]
    }
  }
  // One repo is not a choice: a developer must still be able to start without the Tech Lead naming it.
  if (repoId === undefined && repos.length === 1) repoId = repos[0].id

  const developerName =
    task === undefined
      ? name
      : task.ticketId?.trim().length
        ? `${name} · ${task.ticketId.trim()} · ${task.id}`
        : `${name} · ${task.id}`
  return {
    name,
    developerName,
    ...(task !== undefined ? { task } : {}),
    ...(worktreeId !== undefined ? { worktreeId } : {}),
    ...(cwd !== undefined ? { cwd } : {}),
    ...(repoId !== undefined ? { repoId } : {}),
    ...(agent !== undefined ? { agent } : {})
  }
}

/** Creates the session for a resolved target; both developer tools share this last step. */
async function createDeveloperFromTarget(
  caller: OfficeCaller,
  deps: OfficeToolDeps,
  target: DeveloperTarget,
  tool: 'office_create_developer' | 'office_assign_developer'
): Promise<DeveloperCreation> {
  const repos = deps.repos()
  const developer = await deps.createDeveloper({
    name: target.developerName,
    ...(target.worktreeId !== undefined ? { worktreeId: target.worktreeId } : {}),
    ...(target.repoId !== undefined ? { repoId: target.repoId } : {}),
    ...(target.cwd !== undefined ? { cwd: target.cwd } : {}),
    ...(target.agent !== undefined ? { agent: target.agent } : {}),
    ...(target.task !== undefined ? { taskId: target.task.id } : {})
  })
  deps.log(tool, `${caller.role} created ${developer.name} (${developer.sessionId})`, target.task?.id)
  const repo = target.repoId === undefined ? undefined : repos.find((candidate) => candidate.id === target.repoId)
  return {
    developer,
    ...(target.repoId !== undefined ? { repoLabel: repo?.name ?? target.repoId } : {}),
    newWorktree: target.repoId !== undefined && target.worktreeId === undefined
  }
}

/**
 * D119: the shared body of office_create_developer and office_assign_developer. Both run the same checks (plan approval,
 * backlog, pause, the one-repo-per-developer rule), the same name suffix and the same worktree notice.
 */
async function createDeveloperForCaller(
  caller: OfficeCaller,
  deps: OfficeToolDeps,
  args: Readonly<Record<string, unknown>>,
  tool: 'office_create_developer' | 'office_assign_developer'
): Promise<DeveloperCreation> {
  return createDeveloperFromTarget(caller, deps, await resolveDeveloperTarget(deps, args), tool)
}

/** The creation result line, with the new-worktree notice when the developer got one. */
function developerCreatedLine(created: DeveloperCreation): string {
  const worktree =
    created.newWorktree && created.repoLabel !== undefined
      ? ` It has a new worktree of ${created.repoLabel} and its own branch.`
      : ''
  return `Developer ${created.developer.name} created (session ${created.developer.sessionId}).${worktree}`
}

function createDeveloperTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_create_developer',
    description:
      'Creates a developer session (a Claude Code or OpenCode session that implements tasks). Give a repo id (or a task id whose repo is known) and it gets its own NEW worktree of that repo on its own branch; give a worktree id to run it in an existing worktree instead (that wins), or a cwd for its folder. When the task spans several repos (repo_ids), repo_id is required and must be one of them: one developer works in one repo. With plan approval on, name the task with task_id and it must have the person\'s approved plan first (office_submit_plan). A task_id that is in the backlog, paused (app restart, quota, budget) or a sub-task of a paused task is refused: the person starts and continues those. Returns the session id; use office_assign to give it a task, or office_assign_developer to create and assign in one call.',
    inputSchema: schema(
      {
        name: { type: 'string', description: 'Name for the developer, e.g. "Alice".' },
        repo_id: {
          type: 'string',
          description: 'Repo to branch a new worktree from (optional; defaults to the task\'s repo, else the only repo; required when the task spans several).'
        },
        task_id: {
          type: 'string',
          description: 'The task it will work on, when its repo should be used; required while plan approval is on (optional otherwise).'
        },
        worktree_id: { type: 'string', description: 'Existing worktree the developer works in (optional; wins over repo_id).' },
        cwd: { type: 'string', description: 'Folder the developer starts in (optional).' }
      },
      ['name']
    ),
    run: async (args) => {
      // D120: a new session must wait for a free slot; queued work is started by the app.
      if (deps.developerSlotFree?.() === false) {
        throw new Error(
          'All developer slots are busy. Use office_assign_developer to queue the work; the app starts it when a developer frees up.'
        )
      }
      return developerCreatedLine(await createDeveloperForCaller(caller, deps, args, 'office_create_developer'))
    }
  }
}

function listReposTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_list_repos',
    description:
      'Lists the office repos in one line each: id, name and path. Use the id as repo_id in office_create_task and office_create_developer; a developer with a repo gets its own new worktree of it.',
    inputSchema: schema({}),
    run: async () => {
      const repos = deps.repos()
      deps.log('office_list_repos', `${caller.role} listed ${repos.length} repos`)
      if (repos.length === 0) return 'No repos.'
      return repos.map((repo) => `- ${repo.id}: ${repo.name}, ${repo.path}`).join('\n')
    }
  }
}

function listDevelopersTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_list_developers',
    description:
      'Lists the developer sessions with their name, runtime state and current task id (or "no task"). Use it to see who is idle before you assign work.',
    inputSchema: schema({}),
    run: async () => {
      const developers = deps.listDevelopers()
      deps.log('office_list_developers', `${caller.role} listed ${developers.length} developers`)
      if (developers.length === 0) return 'No developers.'
      return developers
        .map((developer) => {
          const state = developer.state.trim().length > 0 ? developer.state.trim() : 'unknown'
          return `- ${clip(developer.name, LIST_TEXT_MAX)}: ${state}, ${developer.taskId === undefined ? 'no task' : `task ${developer.taskId}`}`
        })
        .join('\n')
    }
  }
}

/** The checks every assignment makes, so office_assign and office_assign_developer refuse exactly the same work. */
async function requireAssignable(deps: OfficeToolDeps, task: OfficeTask): Promise<void> {
  // D105: the backlog and a pause both wait for the person, and a sub-task waits behind its parent.
  await requireTaskStartable(deps, task)
  // The hub may have been given either the task id or its title when the question was raised, so check both.
  if (await taskIsOnHold(deps, task)) {
    throw new Error(`Task ${task.id} is pending the real person's answer; resume it with office_resume_task before assigning it.`)
  }
  const blocked = blockedBy(task, await deps.tasks.list())
  if (blocked.length > 0) {
    throw new Error(`Task ${task.id} is blocked by ${blocked.join(', ')}: finish those first.`)
  }
  if (deps.approvePlan() && (await needsPlanApproval(deps, task))) {
    throw new Error(`Task ${task.id} waits for the person's approval of the plan: send it with office_submit_plan and wait.`)
  }
}

/** Marks the task assigned and sends the brief; shared by office_assign and office_assign_developer. */
async function assignTaskToDeveloper(
  caller: OfficeCaller,
  deps: OfficeToolDeps,
  task: OfficeTask,
  developer: { readonly sessionId: string; readonly name: string },
  instructions: string | undefined,
  tool: 'office_assign' | 'office_assign_developer',
  acceptance?: readonly string[]
): Promise<OfficeTask> {
  // D120: each dispatch gets a number, so a report from an older dispatch can be told apart.
  const attempt = (task.attempt ?? 0) + 1
  const updated = await deps.tasks.update(task.id, {
    status: 'assigned',
    developerSession: developer.sessionId,
    attempt,
    queuedDeveloper: null,
    ...(acceptance !== undefined ? { acceptance } : {})
  })
  await deps.sendStep(
    task.id,
    developer.sessionId,
    `Assignment to ${developer.name}`,
    assignmentPrompt(updated, instructions, attempt)
  )
  deps.log(tool, `${caller.role} assigned ${task.id} to ${developer.name} (attempt ${attempt})`, task.id)
  return updated
}

function assignTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_assign',
    description:
      'Assigns a task to a developer by name or session id and sends it the full brief: task id, title, description and your instructions, plus how to report back. The task must not be on hold for an answer from the real person, and neither may its parent; answer that with the Question hub first. A backlog task is the person\'s to start ("Task X is in the backlog; the person starts it.") and a paused task is theirs to continue (app restart, quota, budget), and so is a sub-task whose parent is paused: both are refused here. It must not be blocked by unfinished tasks, and with plan approval on the person must have approved its plan (and its parent\'s) first. Fails when the name matches no single developer.',
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task id to assign.' },
        developer: { type: 'string', description: 'Developer name or session id; must match exactly one developer.' },
        instructions: { type: 'string', description: 'What this developer should do first, in your words (optional).' }
      },
      ['task_id', 'developer']
    ),
    run: async (args) => {
      const taskId = text(args, 'task_id').trim()
      const nameOrId = text(args, 'developer').trim()
      const instructions = optionalText(args, 'instructions')?.trim()
      const developer = deps.findDeveloper(nameOrId)
      if (developer === undefined) throw new Error(`No single developer matches '${nameOrId}'.`)

      const task = await requireTask(deps, taskId)
      await requireAssignable(deps, task)
      await assignTaskToDeveloper(caller, deps, task, developer, instructions, 'office_assign')
      return `Assigned task ${task.id} to ${developer.name} (session ${developer.sessionId}).`
    }
  }
}

function assignDeveloperTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_assign_developer',
    description:
      'Creates a developer and assigns a task to it in ONE call. Give the task and a name; repo_id, instructions and agent are optional. It runs every check of office_create_developer (plan approval, backlog, pause, one developer per repo when the task spans several) and of office_assign (task and parent not on hold, not blocked by unfinished tasks, approved plan), so a refused task leaves no developer behind. If the developer was created but the assignment could not be sent, the answer says so with the developer\'s name; use office_assign to finish it. office_create_developer and office_assign still work separately.',
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task to assign.' },
        name: { type: 'string', description: 'Name for the developer, e.g. "Alice".' },
        repo_id: {
          type: 'string',
          description: 'Repo to branch a new worktree from (optional; defaults to the task\'s repo, else the only repo; required when the task spans several).'
        },
        instructions: { type: 'string', description: 'What this developer should do first, in your words (optional).' },
        agent: {
          type: 'string',
          enum: [...OFFICE_DEVELOPER_AGENTS],
          description: 'The agent the developer runs on (optional; defaults to the Developer settings).'
        },
        acceptance: {
          type: 'array',
          maxItems: OFFICE_ACCEPTANCE_MAX,
          description: `The acceptance criteria the Tester checks (optional; up to ${OFFICE_ACCEPTANCE_MAX}, ${OFFICE_CRITERION_MAX} characters each). Replaces the task's criteria when given.`,
          items: { type: 'string' }
        }
      },
      ['task_id', 'name']
    ),
    run: async (args) => {
      const taskId = text(args, 'task_id').trim()
      const instructions = optionalText(args, 'instructions')?.trim()
      const acceptance = acceptanceArg(args)
      const task = await requireTask(deps, taskId)
      // Validate the assignment before a developer exists: a refusal must not leave an idle session behind.
      await requireAssignable(deps, task)
      // D120: resolve everything the created session would use, so the queue records the same target.
      const target = await resolveDeveloperTarget(deps, args)
      if (deps.developerSlotFree?.() === false) {
        const queued = await deps.tasks.update(task.id, {
          status: 'assigned',
          queuedDeveloper: {
            name: target.name,
            ...(target.repoId !== undefined ? { repoId: target.repoId } : {}),
            ...(target.agent !== undefined ? { agent: target.agent } : {}),
            at: Date.now()
          },
          note: 'Queued: waiting for a free developer slot'
        })
        deps.log('office_assign_developer', `${caller.role} queued ${queued.id} for ${target.name}`, queued.id)
        return `Task ${queued.id} is queued for ${target.name}: all developer slots are busy. The app starts it when a developer frees up.`
      }
      const created = await createDeveloperFromTarget(caller, deps, target, 'office_assign_developer')
      try {
        const updated = await assignTaskToDeveloper(
          caller,
          deps,
          task,
          created.developer,
          instructions,
          'office_assign_developer',
          acceptance
        )
        return `${developerCreatedLine(created)} Assigned task ${updated.id} to ${created.developer.name}.`
      } catch (error) {
        return `Developer ${created.developer.name} (session ${created.developer.sessionId}) was created, but assigning task ${task.id} failed: ${errorMessage(error)}. Use office_assign with "${created.developer.name}" to finish it.`
      }
    }
  }
}

function requestTestTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_request_test',
    description:
      'Asks the Tester to test a task a developer worked on: it receives the task, its acceptance criteria, the developer\'s folder and its latest reports, runs the project\'s tests there and reports a pass/fail verdict with office_test_report. The task must have a developer and must not be on hold for the real person. Use it before closing the task when the workflow requires a passing test, and whenever the change deserves a real check.',
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task to test.' },
        instructions: { type: 'string', description: 'What the Tester should focus on, in your words (optional).' }
      },
      ['task_id']
    ),
    run: async (args) => {
      const taskId = text(args, 'task_id').trim()
      const instructions = optionalText(args, 'instructions')?.trim()
      const task = await requireTask(deps, taskId)
      if (task.developerSession === undefined) {
        throw new Error(`Task ${task.id} has no developer work to test yet.`)
      }
      // Same hold as office_assign: the person's answer may change what is being tested.
      if (await taskIsOnHold(deps, task)) {
        throw new Error(
          `Task ${task.id} is pending the real person's answer; resume it with office_resume_task before requesting a test.`
        )
      }

      // A rejection here is the real reason (e.g. the Tester is switched off), so it is passed on as it is.
      const tester = await deps.ensureTester(task)
      const folder = deps.developerFolder(task.developerSession)
      if (folder === undefined) throw new Error("The developer's folder is not known.")

      // D120: the test request is a dispatch too, so its verdict names the attempt.
      const attempt = (task.attempt ?? 0) + 1
      await deps.sendStep(
        task.id,
        tester.sessionId,
        'Test request to Tester',
        testRequestPrompt(task, folder, instructions, attempt)
      )
      await deps.tasks.update(task.id, {
        note: 'Test requested from the Tester',
        attempt,
        ...(tester.created ? { testerSession: tester.sessionId } : {})
      })
      deps.log('office_request_test', `${caller.role} asked ${tester.name} to test ${task.id} (attempt ${attempt})`, task.id)
      return `Asked ${tester.name} to test task ${task.id}; the verdict will arrive with office_test_report.`
    }
  }
}

/**
 * Builds the Reports-inbox markdown for a Tester verdict. Keeps an existing heading; otherwise adds a QA title line.
 */
function qaReportMarkdown(
  task: { readonly title: string; readonly ticketId?: string },
  label: string,
  summary: string
): string {
  const trimmed = summary.trim()
  if (trimmed.startsWith('#')) return trimmed
  const subject = task.ticketId?.trim().length ? task.ticketId.trim() : task.title
  return `# QA ${subject}: ${label}\n\n${trimmed}`
}

function testReportTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_test_report',
    description:
      'Reports the Tester\'s verdict on a task: "pass" or "fail" plus the evidence (what you ran and what happened). Each command may carry its output (the last lines it printed, kept to the last 2000 characters); a PASS on a task with a repo needs at least one command with a non-empty output as proof. The verdict is saved on the task and the Tech Lead (or PM for test-only) is told what to do next. For a test-only task you own, the summary is also written to the Reports inbox; a PASS with a ticket id auto-raises a Question-hub confirm asking whether to post the Jira QA comment (never ask that in your session). A failed verdict means the developer should fix it and the task be tested again. Use the exact commands you ran and the real failures; never edit code or commit.',
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task you tested.' },
        verdict: { type: 'string', enum: [...TEST_VERDICTS], description: 'pass when every acceptance criterion holds, otherwise fail.' },
        summary: {
          type: 'string',
          description: `The evidence: commands run, what passed, what failed (test name, message, how to reproduce). Up to ${TEST_SUMMARY_MAX} characters.`
        },
        attempt: {
          type: 'integer',
          minimum: 1,
          description: 'The dispatch attempt named in the test request (optional; a newer request makes this verdict stale).'
        },
        criteria: {
          type: 'array',
          maxItems: TEST_EVIDENCE_MAX,
          description: `One result per acceptance criterion (optional; up to ${TEST_EVIDENCE_MAX}). A pass needs every criterion present and passing.`,
          items: {
            type: 'object',
            properties: {
              index: { type: 'integer', minimum: 0, description: '0-based index into the task acceptance list.' },
              pass: { type: 'boolean', description: 'Whether the criterion held.' },
              note: { type: 'string', description: `Short evidence (up to ${CRITERION_NOTE_MAX} characters).` }
            },
            required: ['index', 'pass'],
            additionalProperties: false
          }
        },
        commands: {
          type: 'array',
          maxItems: TEST_EVIDENCE_MAX,
          description: `The commands you ran and their exit codes (optional; up to ${TEST_EVIDENCE_MAX}). A pass on a task with a repo needs at least one command output.`,
          items: {
            type: 'object',
            properties: {
              command: { type: 'string', description: `The exact command (up to ${COMMAND_MAX} characters).` },
              exitCode: { type: 'integer', description: 'Its exit code.' },
              output: {
                type: 'string',
                description: `The last lines the command printed (optional; kept to the last ${OFFICE_COMMAND_OUTPUT_MAX} characters).`
              }
            },
            required: ['command', 'exitCode'],
            additionalProperties: false
          }
        }
      },
      ['task_id', 'verdict', 'summary']
    ),
    run: async (args) => {
      const taskId = text(args, 'task_id').trim()
      const verdict = testVerdictArg(args)
      const summary = text(args, 'summary').trim()
      if (summary.length > TEST_SUMMARY_MAX) {
        throw new Error(`"summary" must be at most ${TEST_SUMMARY_MAX} characters.`)
      }
      const attempt = attemptArg(args)
      const criteria = criterionResultsArg(args)
      const commands = commandRunsArg(args)
      let task = await requireTask(deps, taskId)
      task = await ensureCallerOwnsTesterTask(caller, task, deps)
      if (task.testerSession !== undefined && task.testerSession !== caller.sessionId) {
        throw new Error(`Task ${task.id} is bound to another Tester session.`)
      }
      requireCurrentAttempt(task, attempt)
      // D122: a pass on a task with a repo must rest on real command output, not only a summary.
      if (verdict === 'pass' && task.repoId !== undefined) {
        const withOutput = (commands ?? []).some((run) => run.output !== undefined && run.output.trim().length > 0)
        if (!withOutput) {
          throw new Error(
            'A pass on a task with a repo needs the output of at least one command as proof: rerun the tests and call office_test_report again with commands[].output filled in.'
          )
        }
      }
      // D120: a pass must cover every criterion the task named; a missing or failing one is not a pass.
      const acceptance = task.acceptance ?? []
      if (verdict === 'pass' && acceptance.length > 0) {
        const results = criteria ?? []
        const missing = acceptance
          .map((_, index) => index)
          .filter((index) => !results.some((result) => result.index === index && result.pass))
        if (missing.length > 0) {
          throw new Error(
            `A pass needs every acceptance criterion passing: missing/failing ${missing.map((index) => `#${String(index)}`).join(', ')}.`
          )
        }
      }
      const label = verdict === 'pass' ? 'PASS' : 'FAIL'
      const testOnlyOwned = task.intent === 'test' && task.ownerRole === 'tester'
      const ticketId = task.ticketId?.trim()
      // D120: absent = Jira is on (old configs keep D114); false = no Jira guide, so no go question.
      const jiraOn = deps.jiraEnabled === undefined ? true : deps.jiraEnabled() !== false
      const askJiraGo =
        testOnlyOwned && verdict === 'pass' && ticketId !== undefined && ticketId.length > 0 && jiraOn
      let updated = await deps.tasks.update(task.id, {
        test: {
          verdict,
          summary: summary.slice(0, TEST_SUMMARY_SAVED_MAX),
          at: Date.now(),
          ...(criteria !== undefined ? { criteria } : {}),
          ...(commands !== undefined ? { commands } : {})
        },
        note: `Tested by Tester: ${label} — ${clip(summary, TEST_NOTE_MAX)}`,
        // Test-only: pass → review (or pending-question after the Jira go ask); fail stays in progress for a retest.
        ...(testOnlyOwned
          ? {
              status: verdict === 'pass' ? 'review' : 'in-progress',
              ...(verdict === 'pass' ? { stuck: null } : {})
            }
          : {})
      })

      // D114: test-only verdicts land in the Reports inbox so the person sees the evidence without a Tech Lead close.
      let reportSaved = false
      if (testOnlyOwned) {
        try {
          await deps.saveReport(task.id, qaReportMarkdown(task, label, summary))
          reportSaved = true
          const refreshed = await deps.tasks.get(task.id)
          if (refreshed !== undefined) updated = refreshed
        } catch {
          // A failed inbox write must not drop the verdict itself.
        }
      }

      // D121: the person's flow may take a test-only PASS on itself. The verdict and the inbox write are saved by now,
      // so a handled flow skips the Jira-go question and the no-Jira close below.
      let flowText = ''
      let flowHandled = false
      if (testOnlyOwned && verdict === 'pass' && deps.flowEvent !== undefined) {
        try {
          const outcome = await deps.flowEvent({ kind: 'test-verdict', taskId: task.id, verdict, summary })
          if (outcome.handled) {
            flowHandled = true
            flowText = outcome.text
          }
        } catch {
          // A broken flow must not lose the verdict; fall back to the D114/D120 logic.
        }
      }

      let jiraHubNote = ''
      if (!flowHandled && askJiraGo && ticketId !== undefined) {
        try {
          const raised = await deps.questions.raiseBatch({
            task: task.id,
            askedBy: caller.role,
            context: `Tester filed PASS for ${ticketId}. The QA report is in the Reports inbox. Posting a Jira QA comment needs your go.`,
            questions: [
              {
                text: `Post the QA comment to Jira for ${ticketId}?`,
                kind: 'confirm',
                recommended: 'yes'
              }
            ]
          })
          const questionId = raised[0]?.id ?? 'question'
          updated = await deps.tasks.update(task.id, {
            status: 'pending-question',
            note: `Question ${questionId} raised to the Question hub: Post the QA comment to Jira for ${ticketId}?`
          })
          const parent = task.parentId === undefined ? undefined : await deps.tasks.get(task.parentId)
          if (parent !== undefined && !PARENT_HOLD_SKIP.includes(parent.status)) {
            await deps.tasks.update(parent.id, {
              status: 'pending-question',
              note: `On hold: sub-task ${task.id} waits for your answers`
            })
          }
          jiraHubNote =
            ' Question hub is waiting for go to post the Jira QA comment — do not ask in your session; when the answer is yes, post with your QA Jira recipes; when no, leave it unposted.'
        } catch {
          jiraHubNote =
            ' Could not raise the Jira go question; call office_raise_question with kind confirm yourself.'
        }
      }

      // D120: with no Jira guide a test-only PASS needs no go question, so a saved report closes the task at once.
      let closedNoJira = false
      if (!flowHandled && testOnlyOwned && verdict === 'pass' && !jiraOn && reportSaved) {
        updated = await deps.tasks.update(task.id, {
          status: 'done',
          note: 'Closed: test-only PASS, report in the Reports inbox'
        })
        closedNoJira = true
      }

      deps.log('office_test_report', `${caller.role} reported ${label} on ${task.id}`, task.id)
      // D120: the app's flow may send a build task's verdict on by itself; when it did, the Tech Lead is not woken.
      if (!testOnlyOwned && deps.flowEvent !== undefined) {
        try {
          const outcome = await deps.flowEvent({ kind: 'test-verdict', taskId: task.id, verdict, summary })
          if (outcome.handled) {
            flowHandled = true
            flowText = outcome.text
          }
        } catch {
          // A broken flow must not lose the verdict; fall back to telling the Tech Lead.
        }
      }
      const notifySession = testOnlyOwned
        ? deps.pmSession() ?? deps.techLeadSession()
        : deps.techLeadSession()
      let told = false
      if (!flowHandled && !closedNoJira && notifySession !== undefined) {
        const next =
          verdict === 'fail'
            ? testOnlyOwned
              ? 'Retest after the fix, or re-route if this needs a developer.'
              : 'Send the failures to the developer and request a new test after the fix.'
            : askJiraGo
              ? 'PASS is in the Reports inbox; Waiting for you on whether to post the Jira QA comment.'
              : testOnlyOwned
                ? reportSaved
                  ? 'Test-only PASS is in the Reports inbox and in review; close it when you are satisfied.'
                  : 'Test-only task is in review; close it when you are satisfied.'
                : 'You may close the task when everything else is done.'
        try {
          await deps.sendStep(
            task.id,
            notifySession,
            'Tester verdict',
            `[Office] Tester verdict on ${task.id}: ${label}\n${summary}\n${next}`
          )
          told = true
        } catch {
          // A failed send must not fail the report.
        }
      }
      const hubBits = [
        reportSaved ? ' Reports inbox updated.' : '',
        closedNoJira ? ' Test-only PASS closed the task; the report is in the Reports inbox.' : '',
        jiraHubNote,
        !askJiraGo && !closedNoJira && testOnlyOwned && verdict === 'pass'
          ? ' Any other human decision still needs office_raise_question.'
          : ''
      ].join('')
      if (flowHandled) {
        return `Recorded task ${updated.id}: ${label}.${flowText.length > 0 ? ` ${flowText}` : ''}`
      }
      return told
        ? `Recorded task ${updated.id}: ${label}. The office was told.${hubBits}`
        : `Recorded task ${updated.id}: ${label}.${hubBits}`
    }
  }
}

/** Statuses the PM may set: close or cancel after review; everything else stays with Tech Lead. */
const PM_TASK_STATUSES: readonly OfficeTaskStatus[] = ['done', 'cancelled']

/**
 * D120: the workflow reviewer records its verdict on the developer's diff. Only that adviser gets the tool (see
 * withReviewTool); the verdict also satisfies office_set_task_status's reviewer gate.
 */
function reviewReportTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_review_report',
    description:
      'Records your review of the developer\'s diff for a task: verdict "approve" or "changes", a summary of what you checked, and optionally a verdict and note per file. You may also list "findings" (path, severity blocking/should/minor, note): with findings, the effective verdict is "changes" only when at least one finding is blocking, whatever verdict you passed. Use it only when your role is the workflow reviewer; the task must have a developer, must not be done/cancelled and must not be on hold. An approve satisfies the reviewer requirement for office_set_task_status. The app may act on the verdict by itself (send changes back to the developer); otherwise the Tech Lead is told. Click the diff in your session first; never edit the code.',
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task whose developer diff you reviewed.' },
        verdict: { type: 'string', enum: ['approve', 'changes'], description: 'approve, or changes when the developer must fix it.' },
        summary: { type: 'string', description: `What you checked and why (up to ${REVIEW_SUMMARY_MAX} characters).` },
        files: {
          type: 'array',
          maxItems: REVIEW_FILES_MAX,
          description: `Per-file notes (optional; up to ${REVIEW_FILES_MAX}).`,
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: `The file path (up to ${REVIEW_FILE_PATH_MAX} characters).` },
              verdict: { type: 'string', enum: ['ok', 'change'], description: 'ok, or change when this file needs work.' },
              note: { type: 'string', description: `One line on the file (up to ${REVIEW_FILE_NOTE_MAX} characters).` }
            },
            required: ['path', 'verdict', 'note'],
            additionalProperties: false
          }
        },
        findings: {
          type: 'array',
          maxItems: REVIEW_FINDINGS_MAX,
          description: `Findings with a severity (optional; up to ${REVIEW_FINDINGS_MAX}). Only a blocking one makes the verdict "changes".`,
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: `The file path (up to ${REVIEW_FILE_PATH_MAX} characters).` },
              severity: {
                type: 'string',
                enum: [...OFFICE_REVIEW_SEVERITIES],
                description: 'blocking sends the work back; should and minor are notes.'
              },
              note: { type: 'string', description: `One line on the finding (up to ${REVIEW_FINDING_NOTE_MAX} characters).` }
            },
            required: ['path', 'severity', 'note'],
            additionalProperties: false
          }
        }
      },
      ['task_id', 'verdict', 'summary']
    ),
    run: async (args) => {
      const reviewer = deps.reviewer()
      const by = isAdvisorRole(caller.role) ? caller.role : undefined
      // D121: the flow's review steps are listed too; absent means only the workflow reviewer may review.
      const reviewerRoles = deps.reviewerRoles?.()
      const mayReview =
        by !== undefined &&
        (reviewerRoles !== undefined ? reviewerRoles.includes(by) : reviewer !== '' && by === reviewer)
      if (!mayReview || by === undefined) {
        throw new Error(
          `Only the workflow reviewer may record a review${reviewer === '' ? ' (none is set)' : ` (${reviewer})`}.`
        )
      }
      const taskId = text(args, 'task_id').trim()
      const verdict = reviewVerdictArg(args)
      const summary = text(args, 'summary').trim()
      if (summary.length > REVIEW_SUMMARY_MAX) {
        throw new Error(`"summary" must be at most ${REVIEW_SUMMARY_MAX} characters.`)
      }
      const files = reviewFilesArg(args)
      const findings = reviewFindingsArg(args)
      // D122: with findings, only a blocking one sends the work back; without them the passed verdict stands.
      const effective: ReviewVerdict =
        findings === undefined
          ? verdict
          : findings.some((finding) => finding.severity === 'blocking')
            ? 'changes'
            : 'approve'
      const task = await requireTask(deps, taskId)
      // D121: the person's flow decides which adviser reviews now; any other listed reviewer waits its turn.
      const expected = deps.expectedReviewer?.(task) ?? (reviewer === '' ? undefined : reviewer)
      if (expected !== undefined && by !== expected) {
        throw new Error(`Task ${task.id} waits for ${deps.template(expected).title}'s review, not yours.`)
      }
      if (task.developerSession === undefined) {
        throw new Error(`Task ${task.id} has no developer work to review yet.`)
      }
      if (task.status === 'done' || task.status === 'cancelled') {
        throw new Error(`Task ${task.id} is ${task.status}; there is nothing to review.`)
      }
      if (await taskIsOnHold(deps, task)) {
        throw new Error(`Task ${task.id} is on hold until the real person answers; review it after the answers.`)
      }
      const label = effective === 'approve' ? 'APPROVE' : 'CHANGES'
      const updated = await deps.tasks.update(task.id, {
        review: {
          verdict: effective,
          summary,
          at: Date.now(),
          by,
          ...(files !== undefined ? { files } : {}),
          ...(findings !== undefined ? { findings } : {})
        },
        note: `Reviewed by ${deps.template(by).title}: ${label} — ${clip(summary, TEST_NOTE_MAX)}`
      })
      // D120: the app's flow may send a "changes" verdict straight back to the developer.
      let flowText = ''
      let flowHandled = false
      if (deps.flowEvent !== undefined) {
        try {
          const outcome = await deps.flowEvent({ kind: 'review-verdict', taskId: task.id, verdict: effective, summary })
          if (outcome.handled) {
            flowHandled = true
            flowText = outcome.text
          }
        } catch {
          // A broken flow must not lose the review; fall back to telling the Tech Lead.
        }
      }
      let told = false
      if (!flowHandled) {
        const lead = deps.techLeadSession()
        if (lead !== undefined) {
          try {
            await deps.sendStep(
              task.id,
              lead,
              'Review verdict',
              `[Office] Review of ${task.id}: ${label} — ${summary}`
            )
            told = true
          } catch {
            // A failed send must not fail the review.
          }
        }
      }
      deps.log('office_review_report', `${caller.role} ${label} ${task.id}`, task.id)
      // D122: say when the findings decided the verdict instead of the passed one.
      const verdictNote =
        effective === verdict
          ? ''
          : effective === 'changes'
            ? ' The verdict is CHANGES because a finding is blocking.'
            : ' The verdict is APPROVE because no finding is blocking.'
      if (flowHandled) {
        return `Recorded review of task ${updated.id}: ${label}.${verdictNote}${flowText.length > 0 ? ` ${flowText}` : ''}`
      }
      return told
        ? `Recorded review of task ${updated.id}: ${label}.${verdictNote} The Tech Lead was told.`
        : `Recorded review of task ${updated.id}: ${label}.${verdictNote}`
    }
  }
}

function setTaskStatusTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  const pmOnly = caller.role === 'pm'
  const allowedStatuses = pmOnly ? PM_TASK_STATUSES : TASK_STATUSES
  return {
    name: 'office_set_task_status',
    description: pmOnly
      ? 'Sets a task to "done" or "cancelled" after review. Closing a user-submitted task needs a report unless the Reports inbox already has one (e.g. from office_test_report). While the task is on hold for the real person\'s answers only "cancelled" can be set.'
      : `Sets a task's status directly (${TASK_STATUSES.join(', ')}) and optionally adds a note. Closing a task the user submitted ("done") needs a report (markdown: summary, what changed, branches/worktrees and files, tests run, follow-ups) unless the Reports inbox already has one, and, when the workflow names a reviewer, a saved office_review_report approve (or a note starting "Reviewed by <role>: "). When the workflow requires a test before done, a task a developer worked on also needs a passing Tester verdict (office_request_test). When closing, pass lessons (up to ${LESSONS_MAX} short lines of ${LESSON_MAX} characters): durable commands, conventions and gotchas for future tasks, saved to the project memory. While the task is on hold for the real person's answers only "cancelled" can be set. The backlog cannot be set with this tool: only the person moves a task to the backlog, and a task in the backlog can only be cancelled. "pending-question" cannot be set by hand; raise a question instead.`,
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task id.' },
        status: { type: 'string', enum: [...allowedStatuses], description: 'The new status.' },
        note: { type: 'string', description: 'Short note added to the task log (optional).' },
        report: {
          type: 'string',
          description:
            'Completion report for a task the user submitted (required with "done" unless the task already has a Reports-inbox entry): markdown with the summary, what changed, branches/worktrees and files, tests run and follow-ups (optional otherwise).'
        },
        lessons: {
          type: 'array',
          maxItems: LESSONS_MAX,
          description: `Durable lessons for future tasks when closing (optional): commands, conventions, gotchas. Up to ${LESSONS_MAX}, ${LESSON_MAX} characters each.`,
          items: { type: 'string' }
        }
      },
      ['task_id', 'status']
    ),
    run: async (args) => {
      const taskId = text(args, 'task_id').trim()
      // D105: the backlog is the person's own shelf, so a model may never put a task there.
      if (text(args, 'status').trim() === 'backlog') {
        throw new Error('Only the person moves a task to the backlog.')
      }
      const statusRaw = text(args, 'status').trim()
      if (pmOnly && !(PM_TASK_STATUSES as readonly string[]).includes(statusRaw)) {
        throw new Error('PM may only set status to done or cancelled.')
      }
      const status = taskStatusArg(args)
      const note = optionalText(args, 'note')?.trim()
      const report = optionalText(args, 'report')?.trim()
      const lessons = lessonsArg(args)
      const task = await requireTask(deps, taskId)

      // D105: nobody works a backlog task, so cancelling it is the only change an Office session may make.
      if (task.status === 'backlog' && status !== 'cancelled') {
        throw new Error(`Task ${task.id} is in the backlog; only "cancelled" can be set until the person starts it.`)
      }

      // Cancel stays possible on hold: the person may decide the work is no longer wanted before answering.
      if (status !== 'cancelled' && (await taskIsOnHold(deps, task))) {
        throw new Error(`Task ${task.id} is on hold until the real person answers; only "cancelled" can be set until then.`)
      }

      if (status === 'done') {
        // D103: the workflow may require the Tester's verdict on any task a developer worked on.
        if (deps.testBeforeDone() && task.developerSession !== undefined && task.test?.verdict !== 'pass') {
          throw new Error(`Task ${task.id} needs a passing test from the Tester first: use office_request_test.`)
        }

        const reviewer = deps.reviewer()
        // The review note may arrive in this same call (close and record together) or in an earlier one.
        // D120: a saved approve verdict from the reviewer satisfies the gate just like the note.
        const notes = note === undefined ? task.notes : [...task.notes, note]
        if (reviewer !== '' && !hasReviewNote(notes) && task.review?.verdict !== 'approve') {
          throw new Error(
            `Task ${task.id} must be reviewed by ${reviewer} before it is done: ask ${reviewer} with office_ask, then record the review with office_review_report or office_set_task_status note "Reviewed by ${reviewer}: ...".`
          )
        }

        if (task.origin === 'user') {
          const hasExistingReport = task.report !== undefined
          if ((report === undefined || report.length === 0) && !hasExistingReport) {
            throw new Error(
              'A task the user submitted needs a report: pass "report" with a markdown summary, what changed, the branches/worktrees and files, the tests run and the follow-ups.'
            )
          }
          if (report !== undefined && report.length > REPORT_MARKDOWN_MAX) {
            throw new Error(`A task the user submitted needs a report: "report" must be at most ${REPORT_MARKDOWN_MAX} characters.`)
          }
        }
      }

      // D119: one cancel path for the window and every tool: it withdraws open questions, cancels sub-tasks and stops
      // the sessions, so the tool never patches the status itself (the note is dropped: cancelTask owns the wording).
      if (status === 'cancelled') {
        await deps.cancelTask(task.id, caller.role)
        deps.log('office_set_task_status', `${caller.role} cancelled ${task.id}`, task.id)
        return `Task ${task.id} is now cancelled.`
      }

      const updated = await deps.tasks.update(task.id, { status, ...(note !== undefined ? { note } : {}) })
      // The report belongs to tasks the person submitted; skip rewrite when the Reports inbox already has one and none was passed.
      if (status === 'done' && task.origin === 'user' && report !== undefined && report.length > 0) {
        await deps.saveReport(task.id, report)
      }
      // D104: the close stands even when the project memory cannot be written; the Tech Lead is told what was lost.
      let lessonsNote = ''
      if (status === 'done' && lessons.length > 0) {
        try {
          await deps.saveLessons(task.id, lessons)
        } catch (error) {
          lessonsNote = ` (lessons not saved: ${error instanceof Error ? error.message : String(error)})`
        }
      }
      deps.log('office_set_task_status', `${caller.role} set ${task.id} to ${status}`, task.id)
      return `Task ${updated.id} is now ${updated.status}.${lessonsNote}`
    }
  }
}

function raiseQuestionTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_raise_question',
    description:
      'Raises the questions for a task to the Question hub for the real person in ONE call, and puts the task in "Waiting for you" (pending-question) until every one is answered. This is the ONLY way to ask the real person — never ask in your session/terminal. Prefer structured kinds when the answer is a choice: "single" (one option) or "multi" (several), each with options and a recommended option id, and "confirm" for yes/no. Use "text" only for an open question with no sensible choices. Send ALL of a task\'s questions in this one call (max 10). For a flow "approve" step pass "flow" (task_id, step, attempt) and optionally "expires_at" (a time in milliseconds; an unanswered one then counts as yes). Tech Lead / Tester: ask the relevant roles with office_ask first (Tester: ba then techlead) and put in context which roles you asked and why they could not answer; use the hub immediately only for true person-only decisions (outward go such as Jira QA comment, personal credentials/secrets, final close-as-not-testable after advisers). BA: raise when the task text lacks goal/users/constraints — do not invent answers and do not ask in chat; context must say what was missing from the task. Never guess the real person\'s business answers. The office resumes the task automatically once all answers are in.',
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task that cannot continue without the answers.' },
        context: { type: 'string', description: 'What was asked and tried, and why no office role could answer it.' },
        questions: {
          type: 'array',
          minItems: 1,
          maxItems: QUESTION_BATCH_MAX,
          description: 'All the questions for this task, 1 to 10.',
          items: {
            type: 'object',
            properties: {
              text: { type: 'string', description: 'The question for the real person, in plain language.' },
              kind: { type: 'string', enum: [...OFFICE_QUESTION_KINDS], description: 'single, multi, text or confirm.' },
              options: {
                type: 'array',
                description: 'Choices for "single" and "multi".',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string', description: 'Short unique id inside the question.' },
                    label: { type: 'string', description: 'What the person sees on the choice.' },
                    description: { type: 'string', description: 'One line on what the choice means (optional).' }
                  },
                  required: ['id', 'label'],
                  additionalProperties: false
                }
              },
              recommended: { type: 'string', description: 'The option id you recommend, when there is one.' },
              allow_other: { type: 'boolean', description: 'For "single"/"multi": let the person type another answer.' }
            },
            required: ['text', 'kind'],
            additionalProperties: false
          }
        },
        flow: {
          type: 'object',
          description: 'For an "approve" step of the person\'s flow: the task, step and attempt it was raised for (optional).',
          properties: {
            task_id: { type: 'string', description: 'The task the approval is for.' },
            step: { type: 'integer', minimum: 0, description: '0-based index of the approve step.' },
            attempt: { type: 'integer', minimum: 1, description: 'The attempt the approval was raised for.' }
          },
          required: ['task_id', 'step', 'attempt'],
          additionalProperties: false
        },
        expires_at: {
          type: 'integer',
          description: 'When an unanswered approval counts as yes, as a time in milliseconds (optional; absent = waits).'
        },
        question: { type: 'string', description: 'The older single-question shape; still accepted as one "text" question.' }
      },
      ['task_id', 'context']
    ),
    run: async (args) => {
      const taskId = text(args, 'task_id').trim()
      const context = text(args, 'context').trim()
      const drafts = questionDraftsArg(args)
      // Check the task exists before raising: an orphan question would block nothing and confuse the person.
      const task = await requireTask(deps, taskId)
      const flow = flowRefArg(args)
      const expiresAt = expiresAtArg(args)
      const raised = await deps.questions.raiseBatch({
        task: task.id,
        askedBy: caller.role,
        context,
        questions: drafts,
        ...(flow !== undefined ? { flow } : {}),
        ...(expiresAt !== undefined ? { expiresAt } : {})
      })
      const ids = raised.map((question) => question.id)
      const what = ids.length === 1 ? `Question ${ids[0]}` : `Questions ${ids.join(', ')}`

      await deps.tasks.update(task.id, {
        status: 'pending-question',
        note: `${what} raised to the Question hub: ${clip(drafts[0]?.text ?? '', NOTE_QUESTION_MAX)}`
      })

      // The parent is the person's own task: it must show the hold too, unless it is finished or already waiting.
      const parent = task.parentId === undefined ? undefined : await deps.tasks.get(task.parentId)
      if (parent !== undefined && !PARENT_HOLD_SKIP.includes(parent.status)) {
        await deps.tasks.update(parent.id, {
          status: 'pending-question',
          note: `On hold: sub-task ${task.id} waits for your answers`
        })
      }

      // Best effort: the session may be gone or closed; the hold and the questions still stand.
      const waitPrompt = `[Office] Task ${task.id} is on hold until the real person answers. Stop working on it and wait; the office will tell you when to continue.`
      for (const sessionId of [task.developerSession, task.testerSession]) {
        if (sessionId === undefined || sessionId === caller.sessionId) continue
        try {
          await deps.sendPrompt(sessionId, waitPrompt)
        } catch {
          // A failed send must not fail the raise.
        }
      }

      deps.log('office_raise_question', `${caller.role} raised ${ids.join(', ')} for ${task.id}`, task.id)
      return `${what} raised to the Question hub; task ${task.id} is pending until the real person answers.`
    }
  }
}

function submitPlanTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_submit_plan',
    description: `Sends your plan for a task to the real person for approval before any developer is created or assigned for it (the workflow's plan approval). Pass markdown: the approach, the sub-tasks with the files each touches, the advisers you consulted and their notes, and the risks (up to ${PLAN_MARKDOWN_MAX} characters). The task waits while the person approves the plan or asks for changes; office_create_developer and office_assign refuse it until then. Call it once the plan is ready, then stop and wait.`,
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task the plan is for.' },
        plan: {
          type: 'string',
          description: `The plan in markdown: the approach, the sub-tasks with their files, the advisers consulted and their notes, the risks. Up to ${PLAN_MARKDOWN_MAX} characters.`
        }
      },
      ['task_id', 'plan']
    ),
    run: async (args) => {
      const taskId = text(args, 'task_id').trim()
      const plan = text(args, 'plan').trim()
      if (plan.length > PLAN_MARKDOWN_MAX) {
        throw new Error(`"plan" must be at most ${PLAN_MARKDOWN_MAX} characters.`)
      }
      const task = await requireTask(deps, taskId)
      if (task.status === 'done' || task.status === 'cancelled') {
        throw new Error(`Task ${task.id} is ${task.status} and cannot take a plan.`)
      }

      const approvePlan = deps.approvePlan()
      await deps.tasks.update(task.id, {
        // Without the approval switch nobody decides, so the plan must not sit "waiting" on the person's screen.
        plan: { text: plan, at: Date.now(), status: approvePlan ? 'waiting' : 'approved' },
        note: approvePlan ? 'Plan sent for approval' : 'Plan recorded'
      })
      // D102: only a plan the person must decide on is worth a notice and the question sound.
      if (approvePlan) deps.notifyPlan(task.id)
      deps.log('office_submit_plan', `${caller.role} sent the plan for ${task.id}`, task.id)
      return approvePlan
        ? `Plan recorded for task ${task.id}; the office sent it to the person for approval. Stop here and wait: the office will send you their decision.`
        : `Plan recorded for task ${task.id}. No approval is needed in this workflow; you may continue.`
    }
  }
}

function listQuestionsTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_list_questions',
    description:
      'Lists the questions in the Question hub in one line each: id, status, task, question text, and the answer when the real person has answered. Use it to see whether a pending task can be resumed.',
    inputSchema: schema({}),
    run: async () => {
      const questions = await deps.questions.list()
      deps.log('office_list_questions', `${caller.role} listed ${questions.length} questions`)
      if (questions.length === 0) return 'No questions.'
      return questions
        .map((question) => {
          const line = `- ${question.id}: ${question.status}, task ${question.task}, "${clip(question.text, LIST_TEXT_MAX)}"`
          return question.status === 'answered' && question.answer !== undefined
            ? `${line}, answer: ${clip(question.answer, ANSWER_TEXT_MAX)}`
            : line
        })
        .join('\n')
    }
  }
}

function resumeTaskTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_resume_task',
    description:
      'The office resumes a task automatically once all its answers are in, so you rarely need this. Put a task back in progress yourself when nothing is open (it also works then). Fails while any question for the task is still open. Returns the latest answer for the task, so you can continue from what the person said.',
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The pending task id.' }
      },
      ['task_id']
    ),
    run: async (args) => {
      const taskId = text(args, 'task_id').trim()
      let task = await requireTask(deps, taskId)
      if (await deps.questions.isTaskPending(taskId)) {
        throw new Error(`Task ${taskId} still has an open question; it stays pending the real person's answer.`)
      }

      // D117: a ticket Tester that resumed after hub answers becomes the bound session for later report/test_report.
      if (caller.role === 'tester') {
        task = await ensureCallerOwnsTesterTask(caller, task, deps)
      }
      const updated = await deps.tasks.update(task.id, { status: 'in-progress' })
      const latest = latestAnswerFor(await deps.questions.list(), taskId)
      deps.log('office_resume_task', `${caller.role} resumed ${taskId}`, taskId)
      const claimNote =
        caller.role === 'tester' && updated.testerSession === caller.sessionId
          ? ` Bound Tester session is now ${caller.sessionId}.`
          : ''
      return latest === undefined || latest.answer === undefined
        ? `Task ${updated.id} is back in progress.${claimNote} No answered question was found for it.`
        : `Task ${updated.id} is back in progress.${claimNote} Latest answer for it: ${clip(latest.answer, ANSWER_TEXT_MAX)}`
    }
  }
}

/** D120: only a reviewer sees office_review_report; D121 adds every review role of the person's flow. */
function withReviewTool(
  caller: OfficeCaller,
  deps: OfficeToolDeps,
  tools: readonly McpTool[]
): readonly McpTool[] {
  const reviewer = deps.reviewer()
  const roles = deps.reviewerRoles?.()
  const mayReview =
    roles !== undefined ? roles.includes(caller.role as OfficeAdvisorRole) : reviewer !== '' && caller.role === reviewer
  return mayReview ? [...tools, reviewReportTool(caller, deps)] : tools
}

/**
 * The tools for one caller. The role decides the list, so a developer can never create tasks or read the questions,
 * and an adviser never sees task-control tools it has no business using.
 */
export function createOfficeTools(caller: OfficeCaller, deps: OfficeToolDeps): readonly McpTool[] {
  if (caller.role === 'developer') {
    return withReviewTool(caller, deps, [
      askTool(caller, deps),
      listTasksTool(caller, deps),
      reportTool(caller, deps),
      getTaskTool(caller, deps)
    ])
  }

  if (caller.role === 'tester') {
    return withReviewTool(caller, deps, [
      askTool(caller, deps),
      listTasksTool(caller, deps),
      reportTool(caller, deps),
      testReportTool(caller, deps),
      raiseQuestionTool(caller, deps),
      listQuestionsTool(caller, deps),
      resumeTaskTool(caller, deps),
      getTaskTool(caller, deps)
    ])
  }

  if (caller.role === 'techlead') {
    return withReviewTool(caller, deps, [
      askTool(caller, deps),
      listTasksTool(caller, deps),
      createTaskTool(caller, deps),
      createDeveloperTool(caller, deps),
      submitPlanTool(caller, deps),
      listReposTool(caller, deps),
      listDevelopersTool(caller, deps),
      assignTool(caller, deps),
      assignDeveloperTool(caller, deps),
      requestTestTool(caller, deps),
      setTaskStatusTool(caller, deps),
      raiseQuestionTool(caller, deps),
      listQuestionsTool(caller, deps),
      resumeTaskTool(caller, deps),
      getTaskTool(caller, deps)
    ])
  }

  if (caller.role === 'pm') {
    return withReviewTool(caller, deps, [
      askTool(caller, deps),
      listTasksTool(caller, deps),
      handoffTool(caller, deps),
      // D123: the 15-minute round nudges stuck work and may ask the person.
      nudgeTool(caller, deps),
      raiseQuestionTool(caller, deps),
      setTaskStatusTool(caller, deps),
      getTaskTool(caller, deps)
    ])
  }

  // D116: BA escalates unclear requirements to the Question hub (never asks the person in-session).
  if (caller.role === 'ba') {
    return withReviewTool(caller, deps, [
      askTool(caller, deps),
      listTasksTool(caller, deps),
      raiseQuestionTool(caller, deps),
      listQuestionsTool(caller, deps),
      resumeTaskTool(caller, deps),
      reportTool(caller, deps),
      getTaskTool(caller, deps)
    ])
  }

  // D119: every other adviser (sa, dba, custom roles) can own a task through a handoff and hand it back to the PM.
  return withReviewTool(caller, deps, [
    askTool(caller, deps),
    listTasksTool(caller, deps),
    reportTool(caller, deps),
    getTaskTool(caller, deps)
  ])
}
