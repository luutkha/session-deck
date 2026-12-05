// D122 (Wave 5): Office's own numbers over finished tasks. Pure: the caller passes the tasks, the questions, the
// activity log, a per-task cost map and the window, so the metrics need no store, no session and no clock.
import type {
  OfficeActivityEntry,
  OfficeMetrics,
  OfficeQuestion,
  OfficeTaskStatus
} from '../../shared/officeTypes'
import type { OfficeTask } from './officeContract'

const DAY_MS = 86_400_000
/** Milliseconds to minutes. */
const MINUTES = 1 / 60_000

/** D122: 'pass' | 'fail' from the text a Tester report leaves in the task's story. */
type TestVerdict = 'pass' | 'fail'

interface VerdictAt {
  readonly at: number
  readonly verdict: TestVerdict
}

/** D122: one kind of app move, as the metrics view groups it. */
interface StepTime {
  readonly ms: number
  readonly count: number
}

export interface OfficeMetricsInput {
  readonly tasks: readonly OfficeTask[]
  readonly questions: readonly OfficeQuestion[]
  readonly activity: readonly OfficeActivityEntry[]
  /** D122: what the task's developer(s) spent, USD. Adviser cost (`adviserCostUsd`) is added on top. */
  readonly costByTask: ReadonlyMap<string, number>
  /** 1..365. */
  readonly days: number
  readonly now: number
}

/** D122: the window a metrics view shows; tasks and sub-tasks are matched by their latest done/cancelled time. */
function isFinishedStatus(status: OfficeTaskStatus): status is 'done' | 'cancelled' {
  return status === 'done' || status === 'cancelled'
}

/**
 * D122: when the task last reached its finished status. A status change is the timeline line the store writes
 * ("Status: review → done"; cancelled tasks may be reopened and cancelled again, so the newest match wins). Older
 * files have no event, or the line was capped out, so `updatedAt` is the fallback.
 */
function finishedAt(task: OfficeTask): number | undefined {
  if (!isFinishedStatus(task.status)) return undefined
  let at: number | undefined
  for (const event of task.events ?? []) {
    if (!event.text.startsWith('Status: ')) continue
    if (event.text.endsWith(`→ ${task.status}`)) at = event.at
  }
  return at ?? task.updatedAt
}

/**
 * How many times the work went back to the developer: the app's "Sent <id> back to the developer" flow lines. Not
 * task.attempt: every Tester dispatch bumps it too, so a sub-task that passed its first test would count as rework
 * (seen in a real run, D122).
 */
function reworkOf(entries: readonly OfficeActivityEntry[] | undefined): number {
  return (entries ?? []).filter((entry) => entry.kind === 'flow' && /back to the developer/i.test(entry.text)).length
}

/**
 * D122: a Tester verdict is written by officeTools as the note "Tested by Tester: PASS — ..." (the store copies the
 * note into the task's events). Older/looser lines ("Test passed"/"Test failed") are accepted too; the verdict word must
 * start the rest of the line so a summary that merely mentions "pass" does not count.
 */
function verdictOfText(text: string): TestVerdict | undefined {
  const lower = text.trim().toLowerCase()
  if (lower.startsWith('tested by tester:')) {
    const rest = lower.slice('tested by tester:'.length).trimStart()
    if (rest.startsWith('pass')) return 'pass'
    if (rest.startsWith('fail')) return 'fail'
    return undefined
  }
  if (lower.startsWith('test passed')) return 'pass'
  if (lower.startsWith('test failed')) return 'fail'
  return undefined
}

/** D122: the activity log's own line ("office_test_report: Tester reported PASS on t1"), used when no event exists. */
function verdictOfEntry(entry: OfficeActivityEntry): TestVerdict | undefined {
  const direct = verdictOfText(entry.text)
  if (direct !== undefined) return direct
  if (entry.kind !== 'tool' || !entry.text.startsWith('office_test_report:')) return undefined
  if (/\breported pass\b/i.test(entry.text)) return 'pass'
  if (/\breported fail\b/i.test(entry.text)) return 'fail'
  return undefined
}

/**
 * D122: every verdict of one task, oldest first as found. Events win (they hold the whole story); without any, the
 * activity log is read; with neither the latest `test` is the only data left.
 */
function verdictsOf(task: OfficeTask, activityByTask: ReadonlyMap<string, readonly OfficeActivityEntry[]>): VerdictAt[] {
  const fromEvents: VerdictAt[] = []
  for (const event of task.events ?? []) {
    const verdict = verdictOfText(event.text)
    if (verdict !== undefined) fromEvents.push({ at: event.at, verdict })
  }
  if (fromEvents.length > 0) return fromEvents

  const fromActivity: VerdictAt[] = []
  for (const entry of activityByTask.get(task.id) ?? []) {
    const verdict = verdictOfEntry(entry)
    if (verdict !== undefined) fromActivity.push({ at: entry.at, verdict })
  }
  if (fromActivity.length > 0) return fromActivity

  return task.test === undefined ? [] : [{ at: task.test.at, verdict: task.test.verdict }]
}

/**
 * D122: one flow line as the step it started. officeWiring writes "Sent <id> to the Tester (attempt n)",
 * "Sent <id> to <reviewer> for review", "Sent <id> back to the developer (<source>, attempt n)",
 * "Waiting for your approval of <id>", "Opened PR #n" and "Merged PR #n".
 * A back-to-developer line names its source ("test" or "review") after "developer", so develop is matched first.
 */
function stepOfFlow(text: string): string | undefined {
  const lower = text.toLowerCase()
  if (/\bdevelop/.test(lower) || lower.includes('queued work')) return 'develop'
  if (lower.includes('tester') || /\btest(ing)?\b/.test(lower)) return 'test'
  if (/\breview/.test(lower)) return 'review'
  if (/\bapprov/.test(lower)) return 'approve'
  if (/\bland(ed|ing)?\b/.test(lower) || /\bpr\b/.test(lower)) return 'land'
  return undefined
}

/**
 * D122: did a new dispatch follow the review? The status change back to assigned/in-progress, a test request or a
 * queue start in the events, else the same lines in the activity log. The brief's fallback (attempt > 1) is the last
 * resort when the task carries no such line at all.
 */
function dispatchedAfter(
  task: OfficeTask,
  at: number,
  activityByTask: ReadonlyMap<string, readonly OfficeActivityEntry[]>
): boolean {
  for (const event of task.events ?? []) {
    if (event.at <= at) continue
    const text = event.text
    if (text.startsWith('Status: ') || text.startsWith('Reopened: ')) {
      if (text.endsWith('→ assigned') || text.endsWith('→ in-progress')) return true
      continue
    }
    if (text.startsWith('Test requested from the Tester')) return true
    if (text.startsWith('Started from the queue')) return true
    if (text.startsWith('Sent ') && text.toLowerCase().includes('back to the developer')) return true
  }
  for (const entry of activityByTask.get(task.id) ?? []) {
    if (entry.at <= at) continue
    if (entry.kind === 'prompt') {
      if (entry.text.startsWith('Assignment to ')) return true
      if (entry.text.startsWith('Back to the developer')) return true
      if (entry.text.startsWith('Test request to Tester')) return true
    }
    if (entry.kind === 'tool') {
      if (entry.text.startsWith('office_assign') || entry.text.startsWith('office_request_test')) return true
    }
  }
  return (task.attempt ?? 1) > 1
}

/**
 * D122: Office's metrics over `days` (from `now`). Only user tasks finished inside the window count; their sub-tasks
 * are read too for tests, rework and review findings.
 */
export function computeMetrics(input: OfficeMetricsInput): OfficeMetrics {
  const { tasks, questions, activity, costByTask, days, now } = input
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    throw new Error('days must be a whole number from 1 to 365.')
  }
  const from = now - days * DAY_MS
  const to = now

  // One sorted list per task, so every rule below reads the story in time order.
  const activityByTask = new Map<string, OfficeActivityEntry[]>()
  for (const entry of activity) {
    const list = activityByTask.get(entry.taskId)
    if (list === undefined) activityByTask.set(entry.taskId, [entry])
    else list.push(entry)
  }
  for (const list of activityByTask.values()) list.sort((left, right) => left.at - right.at)

  // D102: the Tech Lead's sub-tasks point at their user task with parentId.
  const childrenOf = new Map<string, OfficeTask[]>()
  for (const task of tasks) {
    if (task.parentId === undefined) continue
    const list = childrenOf.get(task.parentId)
    if (list === undefined) childrenOf.set(task.parentId, [task])
    else list.push(task)
  }

  const finished: OfficeTask[] = []
  const doneTasks: OfficeTask[] = []
  for (const task of tasks) {
    if (task.origin !== 'user') continue
    const at = finishedAt(task)
    if (at === undefined || at < from || at > to) continue
    finished.push(task)
    if (task.status === 'done') doneTasks.push(task)
  }

  // Everything below about "the task and its sub-tasks" reads this once, oldest task first for stable ties.
  const scoped: OfficeTask[] = []
  const seen = new Set<string>()
  for (const parent of finished) {
    if (!seen.has(parent.id)) {
      seen.add(parent.id)
      scoped.push(parent)
    }
    for (const child of childrenOf.get(parent.id) ?? []) {
      if (seen.has(child.id)) continue
      seen.add(child.id)
      scoped.push(child)
    }
  }

  // firstPassRate: among tested finished user tasks, the share whose earliest verdict (task or sub-task) was a pass.
  let tested = 0
  let firstPass = 0
  for (const parent of finished) {
    const verdicts: VerdictAt[] = [...verdictsOf(parent, activityByTask)]
    for (const child of childrenOf.get(parent.id) ?? []) verdicts.push(...verdictsOf(child, activityByTask))
    if (verdicts.length === 0) continue
    tested += 1
    let first = verdicts[0]
    for (const verdict of verdicts) {
      if (verdict.at < first.at) first = verdict
    }
    if (first.verdict === 'pass') firstPass += 1
  }

  // avgRework: the user task's own returns to the developer plus every sub-task's, then the mean over finished user tasks.
  let rework = 0
  for (const parent of finished) {
    rework += reworkOf(activityByTask.get(parent.id))
    for (const child of childrenOf.get(parent.id) ?? []) rework += reworkOf(activityByTask.get(child.id))
  }

  // avgCostUsd: developer cost from the map plus what the advisers spent; only done tasks with at least one number.
  let costTotal = 0
  let costed = 0
  for (const task of doneTasks) {
    const developer = costByTask.get(task.id)
    if (developer === undefined && task.adviserCostUsd === undefined) continue
    costTotal += (developer ?? 0) + (task.adviserCostUsd ?? 0)
    costed += 1
  }

  // avgMinutesToDone: submit to the done status change, for done user tasks.
  let minutesTotal = 0
  for (const task of doneTasks) {
    const at = finishedAt(task) ?? task.updatedAt
    minutesTotal += Math.max(0, at - task.createdAt) * MINUTES
  }

  // minutesPerStep: every flow move starts a step; the next app move ends it, whatever kind of move that is. The
  // window scopes the task counts; the step times read the activity the caller passes in (D122).
  const stepTotals = new Map<string, StepTime>()
  for (const entries of activityByTask.values()) {
    const flows = entries.filter((entry) => entry.kind === 'flow')
    for (let index = 0; index < flows.length - 1; index += 1) {
      const step = stepOfFlow(flows[index].text)
      if (step === undefined) continue
      const elapsed = Math.max(0, flows[index + 1].at - flows[index].at)
      const total = stepTotals.get(step) ?? { ms: 0, count: 0 }
      stepTotals.set(step, { ms: total.ms + elapsed, count: total.count + 1 })
    }
  }
  const minutesPerStep: Record<string, number> = {}
  for (const [step, total] of stepTotals) {
    minutesPerStep[step] = (total.ms * MINUTES) / total.count
  }

  // findings: every review finding of a finished task or one of its sub-tasks; blocking ones count as acted on when a
  // dispatch followed the review (or, with no line to prove it, when the task's attempt is above 1).
  const findings = { blocking: 0, should: 0, minor: 0, blockingActedOn: 0 }
  for (const task of scoped) {
    const review = task.review
    if (review === undefined) continue
    let blocking = 0
    for (const finding of review.findings ?? []) {
      findings[finding.severity] += 1
      if (finding.severity === 'blocking') blocking += 1
    }
    if (blocking > 0 && dispatchedAfter(task, review.at, activityByTask)) findings.blockingActedOn += blocking
  }

  // personTouches: finished user tasks with at least one question on themselves or a sub-task.
  const questioned = new Set(questions.map((question) => question.task))
  let personTouches = 0
  for (const parent of finished) {
    const touched =
      questioned.has(parent.id) || (childrenOf.get(parent.id) ?? []).some((child) => questioned.has(child.id))
    if (touched) personTouches += 1
  }

  return {
    days,
    from,
    to,
    tasksFinished: finished.length,
    tasksDone: doneTasks.length,
    // D122: exactOptionalPropertyTypes: an optional field is omitted, never set to undefined.
    ...(tested > 0 ? { firstPassRate: firstPass / tested } : {}),
    ...(finished.length > 0 ? { avgRework: rework / finished.length } : {}),
    ...(costed > 0 ? { avgCostUsd: costTotal / costed } : {}),
    ...(doneTasks.length > 0 ? { avgMinutesToDone: minutesTotal / doneTasks.length } : {}),
    minutesPerStep,
    findings,
    personTouches
  }
}
