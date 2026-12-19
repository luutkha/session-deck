// Office Setup screen: the person's own flow (D121, D122): the compiled flow plan in the draft and the hand edits
// of its routes and steps.
// D121: the person's own flow. Absent in the settings = the built-in flow; these helpers keep the draft's flowPlan in
// one place so every section round-trips it unchanged and only Compile's "Use this flow" ever sets it.

import type {
  OfficeAdvisorRole,
  OfficeEffort,
  OfficeFlowPlan,
  OfficeFlowRoute,
  OfficeFlowStep,
  OfficeFlowStepKind,
  OfficeLandMode,
  OfficeSettingsFile,
  OfficeTaskIntent
} from '../../../shared/officeTypes'
import { ADVISOR_ROLES, OFFICE_FLOW_ROUTES_MAX, OFFICE_FLOW_STEPS_MAX } from '../../../shared/officeTypes'

/** D121: the draft's flow, or undefined while the office follows the built-in flow. */
export function flowPlanOf(settings: OfficeSettingsFile): OfficeFlowPlan | undefined {
  return settings.flowPlan
}

/** D121: puts a compiled flow in the draft; undefined removes the key so the office is back on the built-in flow. */
export function setFlowPlan(
  settings: OfficeSettingsFile,
  plan: OfficeFlowPlan | undefined
): OfficeSettingsFile {
  if (plan === undefined) {
    if (settings.flowPlan === undefined) return settings
    const next: OfficeSettingsFile = { ...settings }
    delete (next as { flowPlan?: OfficeFlowPlan }).flowPlan
    return next
  }
  return { ...settings, flowPlan: plan }
}

/**
 * D121: the one status line of the "Your flow" section. `formatDate` is passed in so the helper stays pure and the
 * screen decides how a local date time reads. D122: names the plan version (an older saved plan is version 1).
 */
export function flowStatusText(
  plan: OfficeFlowPlan | undefined,
  formatDate: (at: number) => string
): string {
  return plan === undefined
    ? 'Using the built-in flow'
    : `Using your flow: ${String(plan.routes.length)} routes, compiled ${formatDate(plan.compiledAt)} · version ${String(plan.version ?? 1)}`
}

/**
 * D122: the role ids a hand-edited flow may name, exactly as main's flowRoles builds them (every built-in adviser plus
 * the office's own custom roles). A step naming a switched-off adviser still saves; the section warns about it.
 */
export function flowAdvisorRoles(settings: OfficeSettingsFile): readonly OfficeAdvisorRole[] {
  return [...ADVISOR_ROLES, ...settings.customRoles.map((role) => role.id)]
}

/** D122: the adviser roles an advise or review step may actually name (the PM and the Tester cannot take one). */
export function flowStepRoleChoices(settings: OfficeSettingsFile): readonly OfficeAdvisorRole[] {
  return flowAdvisorRoles(settings).filter((role) => role !== 'pm' && role !== 'tester')
}

/** A free route id from a name ("Bug fix" -> "bug-fix"), with a numeric suffix while the id is taken. */
export function flowRouteId(name: string, existingIds: readonly string[]): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+/, '')
      .replace(/-+$/, '')
      .slice(0, 36)
      .replace(/-+$/, '') || 'route'
  const taken = new Set(existingIds)
  if (!taken.has(base)) return base
  let attempt = 1
  let candidate = base
  while (taken.has(candidate)) {
    attempt += 1
    candidate = `${base}-${String(attempt)}`
  }
  return candidate
}

/** D122: the words of a route's match, from the comma-separated field: trimmed, lowercased, no blanks or duplicates. */
export function parseFlowKeywords(text: string): readonly string[] {
  return [
    ...new Set(
      text
        .split(',')
        .map((keyword) => keyword.trim().toLowerCase())
        .filter((keyword) => keyword.length > 0)
    )
  ]
}

/** Replaces one route in a plan, leaving the other routes and the plan's own fields alone. */
function replaceRoute(plan: OfficeFlowPlan, routeId: string, route: OfficeFlowRoute): OfficeFlowPlan {
  if (!plan.routes.some((candidate) => candidate.id === routeId)) return plan
  return { ...plan, routes: plan.routes.map((candidate) => (candidate.id === routeId ? route : candidate)) }
}

/** D122: what an edit may change on a step; an absent field keeps what the step had, `undefined` removes it. */
export interface OfficeFlowStepPatch {
  readonly kind?: OfficeFlowStepKind
  readonly role?: OfficeAdvisorRole | undefined
  readonly landMode?: OfficeLandMode | undefined
  readonly note?: string | undefined
  readonly when?: 'always' | 'risky' | undefined
  readonly timeoutMinutes?: number | undefined
  readonly model?: string | undefined
  readonly effort?: OfficeEffort | undefined
}

/** The step a kind starts as: an adviser defaults to the SA, an approval asks only for a risky change. */
function newFlowStep(kind: OfficeFlowStepKind): OfficeFlowStep {
  if (kind === 'advise' || kind === 'review') return { kind, role: 'sa' }
  if (kind === 'approve') return { kind, when: 'risky' }
  return { kind }
}

/** Where a new step goes: before a trailing report, otherwise at the end (the order validation still has the last word). */
function newStepIndex(steps: readonly OfficeFlowStep[]): number {
  const last = steps[steps.length - 1]
  return last !== undefined && last.kind === 'report' ? steps.length - 1 : steps.length
}

/** D122: the step after applying a patch, with only the fields its kind allows (a changed kind drops the old extras). */
function patchedStep(current: OfficeFlowStep, patch: OfficeFlowStepPatch): OfficeFlowStep {
  const has = (key: keyof OfficeFlowStepPatch): boolean => Object.prototype.hasOwnProperty.call(patch, key)
  const kind = patch.kind ?? current.kind
  const sameKind = kind === current.kind
  const step: {
    kind: OfficeFlowStepKind
    role?: OfficeAdvisorRole
    landMode?: OfficeLandMode
    note?: string
    when?: 'always' | 'risky'
    timeoutMinutes?: number
    model?: string
    effort?: OfficeEffort
  } = { kind }
  if (kind === 'advise' || kind === 'review') {
    const role = has('role') ? patch.role : sameKind ? current.role : undefined
    step.role = role ?? 'sa'
  }
  if (kind === 'land') {
    const mode = has('landMode') ? patch.landMode : sameKind ? current.landMode : undefined
    if (mode !== undefined) step.landMode = mode
  }
  // A note belongs to no kind: it survives a kind change unless the person clears it.
  const rawNote = has('note') ? patch.note : current.note
  const note = rawNote === undefined ? '' : rawNote.trim()
  if (note.length > 0) step.note = note
  if (kind === 'approve') {
    const when = has('when') ? patch.when : sameKind ? current.when : undefined
    step.when = when ?? 'risky'
    const minutes = has('timeoutMinutes') ? patch.timeoutMinutes : sameKind ? current.timeoutMinutes : undefined
    if (minutes !== undefined) step.timeoutMinutes = minutes
  }
  if (kind === 'develop' || kind === 'test') {
    const rawModel = has('model') ? patch.model : sameKind ? current.model : undefined
    const model = rawModel === undefined ? '' : rawModel.trim()
    if (model.length > 0) step.model = model
    const effort = has('effort') ? patch.effort : sameKind ? current.effort : undefined
    if (effort !== undefined && effort !== '') step.effort = effort
  }
  return step
}

/** D122: puts a step at the end (or before a trailing report); a full route or an unknown id changes nothing. */
export function addStep(
  plan: OfficeFlowPlan,
  routeId: string,
  kind: OfficeFlowStepKind,
  index?: number
): OfficeFlowPlan {
  const route = plan.routes.find((candidate) => candidate.id === routeId)
  if (route === undefined || route.steps.length >= OFFICE_FLOW_STEPS_MAX) return plan
  const at =
    index === undefined
      ? newStepIndex(route.steps)
      : Math.min(Math.max(Math.trunc(index), 0), route.steps.length)
  const steps = [...route.steps]
  steps.splice(at, 0, newFlowStep(kind))
  return replaceRoute(plan, routeId, { ...route, steps })
}

/** D122: removes one step; an unknown route or index changes nothing (validation refuses a route with no steps). */
export function removeStep(plan: OfficeFlowPlan, routeId: string, index: number): OfficeFlowPlan {
  const route = plan.routes.find((candidate) => candidate.id === routeId)
  if (route === undefined || index < 0 || index >= route.steps.length) return plan
  return replaceRoute(plan, routeId, {
    ...route,
    steps: route.steps.filter((_step, stepIndex) => stepIndex !== index)
  })
}

/** D122: moves one step up (-1) or down (+1); the edges and a zero delta leave the plan alone. */
export function moveStep(plan: OfficeFlowPlan, routeId: string, index: number, delta: number): OfficeFlowPlan {
  const route = plan.routes.find((candidate) => candidate.id === routeId)
  if (route === undefined || delta === 0) return plan
  const target = index + delta
  if (index < 0 || index >= route.steps.length || target < 0 || target >= route.steps.length) return plan
  const steps = [...route.steps]
  const [moved] = steps.splice(index, 1)
  if (moved === undefined) return plan
  steps.splice(target, 0, moved)
  return replaceRoute(plan, routeId, { ...route, steps })
}

/** D122: applies a patch to one step; step fields its kind does not allow are dropped, never stored. */
export function updateStep(
  plan: OfficeFlowPlan,
  routeId: string,
  index: number,
  patch: OfficeFlowStepPatch
): OfficeFlowPlan {
  const route = plan.routes.find((candidate) => candidate.id === routeId)
  const current = route?.steps[index]
  if (route === undefined || current === undefined) return plan
  const steps = route.steps.map((step, stepIndex) =>
    stepIndex === index ? patchedStep(step, patch) : step
  )
  return replaceRoute(plan, routeId, { ...route, steps })
}

/** D122: what an edit may change on a route; `undefined` in `intent` or `keywords` means "matches any". */
export interface OfficeFlowRoutePatch {
  readonly name?: string
  readonly intent?: OfficeTaskIntent | undefined
  readonly keywords?: readonly string[] | undefined
  readonly isDefault?: boolean
}

/** D122: adds a route with the default build steps (develop, test, report); a full plan changes nothing. */
export function addRoute(plan: OfficeFlowPlan, name: string): OfficeFlowPlan {
  if (plan.routes.length >= OFFICE_FLOW_ROUTES_MAX) return plan
  const id = flowRouteId(name, plan.routes.map((route) => route.id))
  const route: OfficeFlowRoute = {
    id,
    name: name.trim().length > 0 ? name : 'New route',
    match: {},
    steps: [{ kind: 'develop' }, { kind: 'test' }, { kind: 'report' }]
  }
  return { ...plan, routes: [...plan.routes, route] }
}

/** D122: removes a route; the default becomes '' (the built-in flow) when it named the removed route. */
export function removeRoute(plan: OfficeFlowPlan, routeId: string): OfficeFlowPlan {
  if (!plan.routes.some((route) => route.id === routeId)) return plan
  return {
    ...plan,
    routes: plan.routes.filter((route) => route.id !== routeId),
    defaultRouteId: plan.defaultRouteId === routeId ? '' : plan.defaultRouteId
  }
}

/** D122: edits a route's name, its match and whether it is the default; the id never changes (tasks refer to it). */
export function updateRoute(
  plan: OfficeFlowPlan,
  routeId: string,
  patch: OfficeFlowRoutePatch
): OfficeFlowPlan {
  const route = plan.routes.find((candidate) => candidate.id === routeId)
  if (route === undefined) return plan
  const intent = 'intent' in patch ? patch.intent : route.match.intent
  const keywords = 'keywords' in patch ? patch.keywords : route.match.keywords
  const normalized = keywords === undefined ? undefined : parseFlowKeywords(keywords.join(','))
  const match: OfficeFlowRoute['match'] = {
    ...(intent === undefined ? {} : { intent }),
    ...(normalized === undefined || normalized.length === 0 ? {} : { keywords: normalized })
  }
  const next = replaceRoute(plan, routeId, {
    ...route,
    name: patch.name ?? route.name,
    match
  })
  if (patch.isDefault === true) return { ...next, defaultRouteId: routeId }
  if (patch.isDefault === false && next.defaultRouteId === routeId) {
    return { ...next, defaultRouteId: '' }
  }
  return next
}
