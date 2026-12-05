// D122 (Session E1): practice tasks through Office's pure flow rules, end to end without sessions. Every report a fake
// agent would send is fed to decideFlow in order; the driver applies each decision the way officeWiring would (move the
// flow step, bump the attempt, close the task, keep the verdicts), and the route and metrics are asserted.
import { describe, expect, it } from 'vitest'
import { assessRisk } from '../../shared/officeRisk'
import { scopesOverlap } from '../../shared/officeScope'
import type { OfficeActivityEntry, OfficeFlowRoute, OfficeFlowStep } from '../../shared/officeTypes'
import type { OfficeFlowEvent, OfficeTask } from './officeContract'
import { decideFlow, type FlowContext, type FlowDecision } from './officeFlow'
import { computeMetrics } from './officeMetrics'

const MINUTE = 60_000
const DAY = 86_400_000
/** A fixed Thursday noon, so every timestamp and every expected number below is plain arithmetic. */
const NOW = Date.UTC(2026, 11, 3, 12)

function task(extra: Partial<OfficeTask> = {}): OfficeTask {
  return {
    id: 't1',
    title: 'Practice task',
    description: '',
    status: 'in-progress',
    notes: [],
    createdAt: NOW - DAY,
    updatedAt: NOW - DAY,
    origin: 'user',
    developerSession: 'dev-1',
    ...extra
  }
}

function ctx(extra: Partial<FlowContext> = {}): FlowContext {
  return {
    autoFlow: true,
    testBeforeDone: false,
    reviewer: '',
    autoLand: false,
    reviewBeforeLand: false,
    ...extra
  }
}

function flowRoute(steps: readonly OfficeFlowStep[], id = 'feature'): OfficeFlowRoute {
  return { id, name: 'Practice route', match: {}, steps }
}

function developerDone(taskId: string): OfficeFlowEvent {
  return { kind: 'developer-done', taskId, by: 'Ada', message: 'Done.' }
}

function testVerdict(taskId: string, verdict: 'pass' | 'fail', summary: string): OfficeFlowEvent {
  return { kind: 'test-verdict', taskId, verdict, summary }
}

function reviewVerdict(taskId: string, verdict: 'approve' | 'changes', summary: string): OfficeFlowEvent {
  return { kind: 'review-verdict', taskId, verdict, summary }
}

interface PracticeRun {
  readonly decisions: readonly FlowDecision[]
  readonly task: OfficeTask
  /** The app's flow lines for the moves that the metrics read (a send back to the developer). */
  readonly activity: readonly OfficeActivityEntry[]
}

/**
 * D122: feeds fake agent reports to decideFlow one by one and applies each decision the way the app would: the flow step
 * moves to decision.nextStep, a send back bumps the attempt, a close finishes the task, and test/review verdicts stay on
 * the task (and in its events, where the metrics read the story).
 */
function runPractice(
  initial: OfficeTask,
  route: OfficeFlowRoute | undefined,
  flowCtx: FlowContext,
  reports: readonly OfficeFlowEvent[]
): PracticeRun {
  const context: FlowContext = { ...flowCtx, ...(route === undefined ? {} : { route }) }
  const decisions: FlowDecision[] = []
  const activity: OfficeActivityEntry[] = []
  let task = initial
  let clock = initial.updatedAt
  for (const event of reports) {
    const decision = decideFlow(event, task, context)
    decisions.push(decision)
    clock += MINUTE
    let next: OfficeTask = { ...task, updatedAt: clock }
    if (event.kind === 'test-verdict') {
      const word = event.verdict === 'pass' ? 'PASS' : 'FAIL'
      next = {
        ...next,
        test: { verdict: event.verdict, summary: event.summary, at: clock },
        events: [...(next.events ?? []), { at: clock, text: `Tested by Tester: ${word} — ${event.summary}` }]
      }
    } else if (event.kind === 'review-verdict') {
      next = {
        ...next,
        review: {
          verdict: event.verdict,
          summary: event.summary,
          at: clock,
          by: context.reviewer === '' ? 'sa' : context.reviewer
        }
      }
    }
    if ('nextStep' in decision && decision.nextStep !== undefined) {
      next = { ...next, flowStep: decision.nextStep }
    }
    if (decision.kind === 'back-to-developer') {
      const attempt = (next.attempt ?? 0) + 1
      next = { ...next, attempt }
      activity.push({
        at: clock,
        taskId: task.id,
        actor: 'Office',
        kind: 'flow',
        text: `Sent ${task.id} back to the developer (${event.kind === 'test-verdict' ? 'test' : 'review'}, attempt ${attempt})`
      })
    }
    if (decision.kind === 'close') {
      next = {
        ...next,
        status: 'done',
        ...(decision.land
          ? { landed: { at: clock, message: decision.landMode === 'pr' ? 'Opened a PR.' : 'Merged.' } }
          : {}),
        events: [...(next.events ?? []), { at: clock, text: `Status: ${task.status} → done` }]
      }
    }
    task = next
  }
  return { decisions, task, activity }
}

/** Practice 1: the built-in flow with both gates on and auto-land, closing and landing. */
function closeWithLandRun(): PracticeRun {
  const working = task({ id: 'p1', report: { summary: 'Done.', at: NOW - DAY, read: false } })
  return runPractice(working, undefined, ctx({ testBeforeDone: true, reviewer: 'sa', autoLand: true }), [
    developerDone('p1'),
    testVerdict('p1', 'pass', 'All green.'),
    reviewVerdict('p1', 'approve', 'Looks right.')
  ])
}

/** Practice 2: a test failure goes back to the developer once, then the second pass closes without landing. */
function failThenPassRun(): PracticeRun {
  const working = task({ id: 'p2', report: { summary: 'Done.', at: NOW - DAY, read: false } })
  return runPractice(working, undefined, ctx({ testBeforeDone: true }), [
    developerDone('p2'),
    testVerdict('p2', 'fail', 'Login broken.'),
    developerDone('p2'),
    testVerdict('p2', 'pass', 'Login fixed.')
  ])
}

/** D121/D122: the approval practice route: develop, the person's approval, test, land. */
const DELIVERY_ROUTE: OfficeFlowRoute = flowRoute(
  [
    { kind: 'develop' },
    { kind: 'approve', note: 'Ship it?' },
    { kind: 'test' },
    { kind: 'land', landMode: 'merge' }
  ],
  'delivery'
)

/** Practice 3's route: develop, test, review, land. */
const REVIEW_ROUTE: OfficeFlowRoute = flowRoute(
  [{ kind: 'develop' }, { kind: 'test' }, { kind: 'review', role: 'sa' }, { kind: 'land', landMode: 'merge' }],
  'reviewed'
)

/** Practice 3: the route loops once on review changes, then reaches its land step. */
function routeChangesRun(): PracticeRun {
  // D122: the task is already on its second dispatch when this route run starts (attempt 1).
  const working = task({ id: 'p3', attempt: 1 })
  return runPractice(working, REVIEW_ROUTE, ctx(), [
    developerDone('p3'),
    testVerdict('p3', 'pass', 'All green.'),
    reviewVerdict('p3', 'changes', 'Rename it.'),
    developerDone('p3'),
    testVerdict('p3', 'pass', 'Renamed.'),
    reviewVerdict('p3', 'approve', 'Looks right.')
  ])
}

describe('practice tasks through the flow rules', () => {
  it('built-in flow: a pass and an approval land the task', () => {
    const run = closeWithLandRun()
    expect(run.decisions).toEqual([
      { kind: 'request-test' },
      { kind: 'request-review' },
      { kind: 'close', land: true }
    ])
    expect(run.task.status).toBe('done')
    expect(run.task.landed).toBeDefined()
  })

  it('built-in flow: a failure sends it back once, then the pass closes it', () => {
    const run = failThenPassRun()
    expect(run.decisions.map((decision) => decision.kind)).toEqual([
      'request-test',
      'back-to-developer',
      'request-test',
      'close'
    ])
    expect(run.decisions[1]).toEqual({ kind: 'back-to-developer', reason: 'Login broken.' })
    expect(run.decisions[3]).toEqual({ kind: 'close', land: false })
    expect(run.task.attempt).toBe(1)
    expect(run.task.status).toBe('done')
  })

  it('route: review changes go back to develop, then the route reaches land', () => {
    const run = routeChangesRun()
    expect(run.decisions.map((decision) => decision.kind)).toEqual([
      'request-test',
      'request-review',
      'back-to-developer',
      'request-test',
      'request-review',
      'close'
    ])
    expect(run.decisions[2]).toEqual({ kind: 'back-to-developer', reason: 'Rename it.', nextStep: 0 })
    expect(run.decisions[5]).toEqual({ kind: 'close', land: true, landMode: 'merge', nextStep: 3 })
    expect(run.task.flowStep).toBe(3)
    expect(run.task.attempt).toBe(2)
    expect(run.task.status).toBe('done')
  })

  it('route: an approve step without when is skipped for a small change', () => {
    const run = runPractice(task({ id: 'p4' }), DELIVERY_ROUTE, ctx({ risky: false }), [developerDone('p4')])
    expect(run.decisions).toEqual([
      { kind: 'request-test', nextStep: 2, note: 'Approve step skipped: not risky.' }
    ])
    expect(run.task.flowStep).toBe(2)
  })

  it('route: a risky change asks, takes the yes, and ignores an older attempt’s answer', () => {
    const risk = assessRisk({ files: ['db/migrations/001.sql'], linesChanged: 12 }, NOW)
    expect(risk.risky).toBe(true)
    expect(risk.reasons).toContain('touches db/migrations/001.sql')
    const run = runPractice(task({ id: 'p5', attempt: 1 }), DELIVERY_ROUTE, ctx({ risky: risk.risky }), [
      developerDone('p5'),
      { kind: 'person-approved', taskId: 'p5', approved: true, text: 'Go.', step: 1, attempt: 1 },
      { kind: 'person-approved', taskId: 'p5', approved: true, text: 'Old answer.', step: 2, attempt: 0 }
    ])
    expect(run.decisions.map((decision) => decision.kind)).toEqual([
      'request-approval',
      'request-test',
      'stale-approval'
    ])
    expect(run.decisions[0]).toEqual({ kind: 'request-approval', note: 'Ship it?', nextStep: 1 })
    expect(run.task.flowStep).toBe(2)
  })

  it('route: an approve step with when always asks even for a small change', () => {
    const alwaysRoute = flowRoute(
      [{ kind: 'develop' }, { kind: 'approve', when: 'always', note: 'Always ask.' }, { kind: 'report' }],
      'always'
    )
    const run = runPractice(task({ id: 'p6' }), alwaysRoute, ctx({ risky: false }), [developerDone('p6')])
    expect(run.decisions).toEqual([{ kind: 'request-approval', note: 'Always ask.', nextStep: 1 }])
    expect(run.task.flowStep).toBe(1)
  })

  it('scopes say when two sub-tasks could collide', () => {
    const left = task({
      id: 'p7a',
      parentId: 'p7',
      scope: ['src/main/office/officeFlow.ts', 'src/shared/flow.ts']
    })
    const overlapping = task({ id: 'p7b', parentId: 'p7', scope: ['src/main/office/*.ts'] })
    const disjoint = task({ id: 'p7c', parentId: 'p7', scope: ['docs/HANDOFF.md'] })
    expect(scopesOverlap(left.scope, overlapping.scope)).toBe(true)
    expect(scopesOverlap(left.scope, disjoint.scope)).toBe(false)
  })

  it('metrics read the finished practice runs: first-pass rate and rework', () => {
    const runs = [closeWithLandRun(), failThenPassRun(), routeChangesRun()]
    const metrics = computeMetrics({
      tasks: runs.map((run) => run.task),
      questions: [],
      activity: runs.flatMap((run) => run.activity),
      costByTask: new Map(),
      days: 7,
      now: NOW
    })
    expect(metrics.tasksFinished).toBe(3)
    expect(metrics.tasksDone).toBe(3)
    // p1 passed first, p2 failed first, p3 passed first: two of three.
    expect(metrics.firstPassRate).toBe(2 / 3)
    // p1 never went back, p2 went back once after its failed test, p3 once after the review's changes: 2 over 3.
    expect(metrics.avgRework).toBe(2 / 3)
  })
})
