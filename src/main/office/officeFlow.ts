// D120: the app's own next move after a report (workflow.autoFlow). Pure: the caller passes the event, the task and the
// resolved workflow switches, so the flow rules can be tested without a store, a session or a clock. officeWiring acts.
import type { OfficeAdvisorRole } from '../../shared/officeTypes'
import type { OfficeFlowEvent, OfficeTask } from './officeContract'

export interface FlowContext {
  /** workflow.autoFlow (absent = true; the caller resolves it). */
  readonly autoFlow: boolean
  /** Already false when the Tester is switched off. */
  readonly testBeforeDone: boolean
  /** workflow.reviewer ('' = none). */
  readonly reviewer: OfficeAdvisorRole | ''
  /** workflow.autoLand. */
  readonly autoLand: boolean
  /** workflow.reviewBeforeLand. */
  readonly reviewBeforeLand: boolean
}

export type FlowDecision =
  | { kind: 'none' }
  | { kind: 'request-test' }
  | { kind: 'request-review' }
  | { kind: 'back-to-developer'; reason: string }
  | { kind: 'close'; land: boolean }
  | { kind: 'ask-report' }

/** A task nobody is working on: the app must not move it (a hold waits for answers, a pause waits for Continue). */
function isIdle(task: OfficeTask): boolean {
  return (
    task.status === 'pending-question' ||
    task.status === 'done' ||
    task.status === 'cancelled' ||
    task.paused !== undefined
  )
}

/** D120: whether auto-land may land this close. A gate passes when the verdict is on the task or comes from this event. */
function canLand(event: OfficeFlowEvent, task: OfficeTask, ctx: FlowContext): boolean {
  if (!ctx.autoLand || ctx.reviewBeforeLand) return false
  if (task.developerSession === undefined || task.landed !== undefined) return false
  const testPassed =
    !ctx.testBeforeDone ||
    task.test?.verdict === 'pass' ||
    (event.kind === 'test-verdict' && event.verdict === 'pass')
  const reviewApproved =
    ctx.reviewer === '' ||
    task.review?.verdict === 'approve' ||
    (event.kind === 'review-verdict' && event.verdict === 'approve')
  return testPassed && reviewApproved
}

/** The work is finished: a sub-task closes, a task with a report closes, and only a user task without one asks for it. */
function finish(event: OfficeFlowEvent, task: OfficeTask, ctx: FlowContext): FlowDecision {
  const land = canLand(event, task, ctx)
  if (task.parentId !== undefined) return { kind: 'close', land }
  if (task.report !== undefined) return { kind: 'close', land }
  return { kind: 'ask-report' }
}

/**
 * D120: what Office does by itself after a developer, Tester or reviewer report. `none` keeps the old behaviour (wake the
 * Tech Lead / PM). A task on hold, paused or finished is never moved.
 */
export function decideFlow(event: OfficeFlowEvent, task: OfficeTask, ctx: FlowContext): FlowDecision {
  if (!ctx.autoFlow || isIdle(task)) return { kind: 'none' }

  switch (event.kind) {
    case 'developer-done':
      if (ctx.testBeforeDone) return { kind: 'request-test' }
      if (ctx.reviewer !== '') return { kind: 'request-review' }
      return finish(event, task, ctx)

    case 'test-verdict':
      if (event.verdict === 'fail') {
        // A test-only Tester has no developer to send the failure back to; it retests itself.
        if (task.developerSession === undefined) return { kind: 'none' }
        return { kind: 'back-to-developer', reason: event.summary }
      }
      if (ctx.reviewer !== '' && task.developerSession !== undefined) return { kind: 'request-review' }
      return finish(event, task, ctx)

    case 'review-verdict':
      if (event.verdict === 'changes') {
        if (task.developerSession === undefined) return { kind: 'none' }
        return { kind: 'back-to-developer', reason: event.summary }
      }
      return finish(event, task, ctx)
  }

  return { kind: 'none' }
}

/**
 * D120: a user task whose last sub-task finished is ready for the Tech Lead's report: every child is done or cancelled,
 * at least one was actually done, and the parent is still open with no report.
 */
export function parentReadyForReport(parent: OfficeTask, children: readonly OfficeTask[]): boolean {
  if (parent.status === 'done' || parent.status === 'cancelled' || parent.report !== undefined) return false
  const own = children.filter((child) => child.parentId === parent.id)
  if (own.length === 0) return false
  if (own.some((child) => child.status !== 'done' && child.status !== 'cancelled')) return false
  return own.some((child) => child.status === 'done')
}
