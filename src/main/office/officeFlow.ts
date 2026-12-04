// D120/D121: the app's own next move after a report (workflow.autoFlow), either the built-in order or the person's
// compiled route. Pure: the caller passes the event, the task and the resolved switches, so the flow rules can be tested
// without a store, a session or a clock. officeWiring acts.
import type { OfficeAdvisorRole, OfficeFlowRoute, OfficeLandMode } from '../../shared/officeTypes'
import { currentStepIndex, developIndex, stepAfter } from '../../shared/officeFlowPlan'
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
  /** D121: the person's route for this task (absent = the built-in flow). */
  readonly route?: OfficeFlowRoute
  /** D121: workflow.landMode (absent = 'merge'), used by a land step with no mode of its own. */
  readonly landMode?: OfficeLandMode
  /** D122: whether the change is risky; the caller computes it only when the next step is an approve step. */
  readonly risky?: boolean
}

export type FlowDecision =
  | { kind: 'none'; note?: string }
  | { kind: 'request-test'; nextStep?: number; note?: string }
  | { kind: 'request-review'; role?: OfficeAdvisorRole; nextStep?: number; note?: string }
  | { kind: 'request-approval'; note: string; nextStep: number }
  | { kind: 'back-to-developer'; reason: string; nextStep?: number; note?: string }
  | { kind: 'close'; land: boolean; landMode?: OfficeLandMode; nextStep?: number; note?: string }
  | { kind: 'ask-report'; note?: string }
  /** D122: an answer for an older step or attempt: recorded as a note, nothing moves. */
  | { kind: 'stale-approval'; note?: string }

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

/** D121: the end of a route (its report step or a step after the last one): finish without landing. */
function finishWithoutLand(task: OfficeTask): FlowDecision {
  if (task.parentId !== undefined) return { kind: 'close', land: false }
  if (task.report !== undefined) return { kind: 'close', land: false }
  return { kind: 'ask-report' }
}

/** D121: the decision the step at `index` asks for; -1 (and a report step) finishes as today without landing. */
function goToStep(route: OfficeFlowRoute, index: number, task: OfficeTask, ctx: FlowContext): FlowDecision {
  if (index < 0 || index >= route.steps.length) return finishWithoutLand(task)
  const step = route.steps[index]
  switch (step.kind) {
    case 'test':
      return { kind: 'request-test', nextStep: index }
    case 'review':
      return { kind: 'request-review', role: step.role, nextStep: index }
    case 'approve':
      // D122: an approve step without when 'always' asks only for a risky change; a small change skips it.
      // Unknown risk (no worktree, a failed diff) asks: only a change known to be small skips the person.
      if ((step.when ?? 'risky') !== 'always' && ctx.risky === false) {
        return { ...goToStep(route, index + 1, task, ctx), note: 'Approve step skipped: not risky.' }
      }
      return { kind: 'request-approval', note: step.note ?? '', nextStep: index }
    case 'land':
      return { kind: 'close', land: true, landMode: step.landMode ?? ctx.landMode ?? 'merge', nextStep: index }
    case 'report':
      return finishWithoutLand(task)
    case 'advise':
    case 'develop':
      // A route never sends the app backwards into these; keep the old behaviour instead of guessing.
      return { kind: 'none' }
  }
}

/**
 * D121: the person's route decides the next step. The current step is task.flowStep, or the route's develop step when
 * the task has none yet; the app then follows the route's own order instead of the built-in order.
 */
function decideRouteFlow(event: OfficeFlowEvent, task: OfficeTask, ctx: FlowContext): FlowDecision {
  const route = ctx.route
  if (route === undefined) return { kind: 'none' }
  const current = currentStepIndex(route, task.flowStep)
  const goTo = (index: number): FlowDecision => goToStep(route, index, task, ctx)
  switch (event.kind) {
    case 'developer-done':
      return goTo(stepAfter(route, current))
    case 'test-verdict': {
      if (event.verdict === 'fail') {
        const develop = developIndex(route)
        if (task.developerSession === undefined || develop < 0) return { kind: 'none' }
        return { kind: 'back-to-developer', reason: event.summary, nextStep: develop }
      }
      return goTo(stepAfter(route, current))
    }
    case 'review-verdict':
      if (event.verdict === 'changes') {
        // Like a failed test: only a developer can act on requested changes; otherwise the Tech Lead hears it.
        if (task.developerSession === undefined) return { kind: 'none' }
        return { kind: 'back-to-developer', reason: event.summary, nextStep: developIndex(route) }
      }
      return goTo(stepAfter(route, current))
    case 'person-approved':
      // D122: an answer for an older step or attempt is recorded, never applied to the step the task is on now.
      if (
        (event.step !== undefined && event.step !== current) ||
        (event.attempt !== undefined && event.attempt !== (task.attempt ?? 0))
      ) {
        return { kind: 'stale-approval' }
      }
      if (event.approved) return goTo(stepAfter(route, current))
      if (task.developerSession === undefined) return { kind: 'none' }
      return { kind: 'back-to-developer', reason: event.text, nextStep: developIndex(route) }
  }
}

/**
 * D120: what Office does by itself after a developer, Tester or reviewer report. `none` keeps the old behaviour (wake the
 * Tech Lead / PM). A task on hold, paused or finished is never moved. D121: with a route, the route's steps decide.
 */
export function decideFlow(event: OfficeFlowEvent, task: OfficeTask, ctx: FlowContext): FlowDecision {
  if (!ctx.autoFlow || isIdle(task)) return { kind: 'none' }
  if (ctx.route !== undefined) return decideRouteFlow(event, task, ctx)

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
