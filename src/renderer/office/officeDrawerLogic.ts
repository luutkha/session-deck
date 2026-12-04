// Office mode (D122): pure logic for the v14 details of the task drawer and the New task flow preview. Which route a
// task follows, the flow line with its plan version, scope and risk lines, grouped review findings and the Tester
// command output. No React, no IO: all unit-tested.

import type {
  OfficeCommandRun,
  OfficeFlowPlan,
  OfficeFlowRoute,
  OfficeReviewFinding,
  OfficeReviewSeverity,
  OfficeTaskIntent,
  OfficeTaskRisk,
  OfficeTaskSize,
  OfficeTaskView
} from '../../shared/officeTypes'
import {
  OFFICE_REVIEW_SEVERITIES,
  OFFICE_TASK_SIZES
} from '../../shared/officeTypes'
import { currentStepIndex, describeRoute, describeStep, pickRoute } from '../../shared/officeFlowPlan'

/** D122: the plan version of a plan or task version value (absent in older files = 1). */
export function planVersionOf(value: { readonly version?: number } | undefined): number {
  return value?.version ?? 1
}

/**
 * D122: the route a task follows. The route it was submitted with wins (recompiling the flow never changes a running
 * task); an older task without a snapshot is looked up by id in the current plan. No route = the built-in flow.
 */
export function taskFlowRoute(
  plan: OfficeFlowPlan | undefined,
  task: Pick<OfficeTaskView, 'flowRoute' | 'flowRouteId'>
): OfficeFlowRoute | undefined {
  if (task.flowRoute !== undefined) return task.flowRoute
  if (plan === undefined || task.flowRouteId === undefined) return undefined
  return plan.routes.find((route) => route.id === task.flowRouteId)
}

/**
 * D122: the drawer's flow line, e.g. "Flow: Bug fix · step 2 of 5: Developer builds". The step is the one the task is
 * on (currentStepIndex, so an advise-first route starts at its develop step, not at 0); an older task's plan version
 * is named next to the plan's current one.
 */
export function drawerFlowLine(
  plan: OfficeFlowPlan | undefined,
  task: OfficeTaskView,
  titleOf: (role: string) => string
): string | null {
  const route = taskFlowRoute(plan, task)
  if (route === undefined) return null
  const index = currentStepIndex(route, task.flowStep)
  const step = route.steps[index]
  const where =
    step === undefined
      ? `Flow: ${route.name}`
      : `Flow: ${route.name} · step ${String(index + 1)} of ${String(route.steps.length)}: ${describeStep(step, titleOf)}`
  if (plan === undefined) return where
  const taskVersion = task.flowVersion ?? 1
  const nowVersion = planVersionOf(plan)
  return taskVersion === nowVersion ? where : `${where} (plan version ${String(taskVersion)}, now ${String(nowVersion)})`
}

/**
 * D122: the New task preview, e.g. "Flow: Bug fix · BA advises → Developer builds → ... → Report". With no plan, or
 * no route matching the form, it says the built-in flow is used.
 */
export function newTaskFlowLine(
  plan: OfficeFlowPlan | undefined,
  task: { readonly title: string; readonly description: string; readonly intent?: OfficeTaskIntent },
  titleOf: (role: string) => string
): string {
  // D122: an absent intent stays absent, so a route that matches any intent is still found.
  const route = pickRoute(
    plan,
    task.intent === undefined
      ? { title: task.title, description: task.description }
      : { title: task.title, description: task.description, intent: task.intent }
  )
  if (route === undefined) return 'Flow: built-in'
  return `Flow: ${route.name} · ${describeRoute(route, titleOf)}`
}

/** D122: a sub-task's scope as one line of comma-separated paths; null when it declared none. */
export function scopePaths(scope: readonly string[] | undefined): string | null {
  const paths = (scope ?? []).map((path) => path.trim()).filter((path) => path.length > 0)
  return paths.length === 0 ? null : paths.join(', ')
}

/** D122: "waiting for: <titles>", the running tasks whose scope overlaps; an unknown id stays its own id. */
export function scopeWaitLine(
  scopeWait: readonly string[] | undefined,
  tasks: readonly OfficeTaskView[]
): string | null {
  const titles = (scopeWait ?? []).map(
    (id) => tasks.find((candidate) => candidate.id === id)?.title ?? id
  )
  return titles.length === 0 ? null : `waiting for: ${titles.join(', ')}`
}

/** D122: the person-facing labels of review findings, blocking first. */
export const REVIEW_SEVERITY_LABELS: Readonly<Record<OfficeReviewSeverity, string>> = {
  blocking: 'Blocking',
  should: 'Should fix',
  minor: 'Minor'
}

/** D122: one severity's findings, in the order the reviewer sent them. */
export interface ReviewFindingGroup {
  readonly severity: OfficeReviewSeverity
  readonly label: string
  readonly findings: readonly OfficeReviewFinding[]
}

/** D122: findings grouped by severity, blocking first; a severity with no finding is left out. */
export function groupReviewFindings(
  findings: readonly OfficeReviewFinding[] | undefined
): readonly ReviewFindingGroup[] {
  const all = findings ?? []
  return OFFICE_REVIEW_SEVERITIES.map((severity): ReviewFindingGroup => ({
    severity,
    label: REVIEW_SEVERITY_LABELS[severity],
    findings: all.filter((finding) => finding.severity === severity)
  })).filter((group) => group.findings.length > 0)
}

const SIZE_LABELS: Readonly<Record<OfficeTaskSize, string>> = {
  S: 'S (small)',
  M: 'M (medium)',
  L: 'L (large)'
}

/** D122: the PM's size in plain words; null when the PM did not size the task. */
export function sizeLabel(size: OfficeTaskSize | undefined): string | null {
  if (size === undefined || !OFFICE_TASK_SIZES.includes(size)) return null
  return SIZE_LABELS[size]
}

/** D122: the risk reasons, trimmed and without blanks; empty = nothing to warn about. */
export function riskReasons(risk: OfficeTaskRisk | undefined): readonly string[] {
  return (risk?.reasons ?? []).map((reason) => reason.trim()).filter((reason) => reason.length > 0)
}

/** D122: syncBase in one plain sentence; null when the base branch did not move. */
export function baseMovedLine(syncBase: { readonly base: string } | undefined): string | null {
  if (syncBase === undefined) return null
  const base = syncBase.base.trim()
  return base.length === 0
    ? 'Base moved: the developer was asked to merge the base branch.'
    : `Base moved: the developer was asked to merge ${base}.`
}

/** D122: what one Tester command printed, for the drawer's collapsible output; null when it printed nothing useful. */
export function commandOutput(run: OfficeCommandRun): string | null {
  if (run.output === undefined || run.output.trim().length === 0) return null
  return run.output
}
