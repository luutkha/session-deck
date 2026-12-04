// D121: the person's own flow, compiled once into routes of steps. Pure: no Node, no DOM, no IO. Main uses it to
// validate what Compile saved and to pick a route; the renderer uses it to preview and describe the plan.
import { errorMessage, isRecord } from './guards'
import type {
  OfficeAdvisorRole,
  OfficeEffort,
  OfficeFlowPlan,
  OfficeFlowRoute,
  OfficeFlowStep,
  OfficeFlowStepKind,
  OfficeFlowWarning,
  OfficeLandMode,
  OfficeTaskIntent
} from './officeTypes'
import {
  OFFICE_EFFORTS,
  OFFICE_FLOW_NOTE_MAX,
  OFFICE_FLOW_PROMPT_MAX,
  OFFICE_FLOW_ROUTES_MAX,
  OFFICE_FLOW_STEPS_MAX,
  OFFICE_FLOW_STEP_KINDS,
  OFFICE_LAND_MODES
} from './officeTypes'

/** A route id: lowercase letters, digits and dashes, 1..40 characters. Same shape as a custom role id's tail. */
const FLOW_ROUTE_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/
const FLOW_ROUTE_NAME_MAX = 60
const FLOW_KEYWORDS_MAX = 20
const FLOW_KEYWORD_MAX = 40
/** D122: the longest model name a develop or test step may name. */
const FLOW_STEP_MODEL_MAX = 100
/** D122: an approve step's timeout: one minute to one week. */
const FLOW_APPROVE_TIMEOUT_MAX = 10_080

function fail(message: string): never {
  throw new Error(message)
}

/** A required, trimmed piece of text. */
function requiredText(value: unknown, where: string): string {
  if (typeof value !== 'string') fail(`${where} must be text.`)
  return value.trim()
}

function parseMatch(raw: unknown, label: string): OfficeFlowRoute['match'] {
  if (raw === undefined) return {}
  if (!isRecord(raw)) fail(`${label}: match must be an object.`)
  const intent = raw.intent
  if (intent !== undefined && intent !== 'build' && intent !== 'test') {
    fail(`${label}: match.intent must be "build" or "test".`)
  }
  const keywordsRaw = raw.keywords
  let keywords: readonly string[] = []
  if (keywordsRaw !== undefined) {
    if (!Array.isArray(keywordsRaw)) fail(`${label}: match.keywords must be a list of words.`)
    if (keywordsRaw.length > FLOW_KEYWORDS_MAX) {
      fail(`${label}: match.keywords may have at most ${FLOW_KEYWORDS_MAX} words.`)
    }
    keywords = keywordsRaw.flatMap((value, index) => {
      if (typeof value !== 'string') fail(`${label}: keyword ${index + 1} must be text.`)
      const keyword = value.trim().toLowerCase()
      if (keyword.length === 0) return []
      if (keyword.length > FLOW_KEYWORD_MAX) {
        fail(`${label}: keyword "${keyword}" is longer than ${FLOW_KEYWORD_MAX} characters.`)
      }
      return [keyword]
    })
  }
  return {
    ...(intent === undefined ? {} : { intent: intent as OfficeTaskIntent }),
    ...(keywords.length === 0 ? {} : { keywords })
  }
}

function parseStep(raw: unknown, routeId: string, index: number, roles: readonly OfficeAdvisorRole[]): OfficeFlowStep {
  const where = `Step ${index + 1} of route "${routeId}"`
  if (!isRecord(raw)) fail(`${where} must be an object.`)
  const kind = raw.kind
  if (!(OFFICE_FLOW_STEP_KINDS as readonly unknown[]).includes(kind)) {
    fail(`${where}: kind must be one of ${OFFICE_FLOW_STEP_KINDS.join(', ')}.`)
  }
  const stepKind = kind as OfficeFlowStepKind
  const step: {
    kind: OfficeFlowStepKind
    role?: OfficeAdvisorRole
    landMode?: OfficeLandMode
    note?: string
    when?: 'always' | 'risky'
    timeoutMinutes?: number
    model?: string
    effort?: OfficeEffort
  } = { kind: stepKind }
  if (stepKind === 'advise' || stepKind === 'review') {
    const role = raw.role
    if (typeof role !== 'string' || !roles.includes(role as OfficeAdvisorRole)) {
      fail(`${where}: role must be an adviser of this office.`)
    }
    if (role === 'tester' || role === 'pm') {
      fail(`${where}: ${role} cannot ${stepKind}; pick another adviser.`)
    }
    step.role = role as OfficeAdvisorRole
  }
  if (stepKind === 'land' && raw.landMode !== undefined) {
    if (!(OFFICE_LAND_MODES as readonly unknown[]).includes(raw.landMode)) {
      fail(`${where}: landMode must be "merge" or "pr".`)
    }
    step.landMode = raw.landMode as OfficeLandMode
  }
  if (raw.note !== undefined) {
    if (typeof raw.note !== 'string') fail(`${where}: note must be text.`)
    const note = raw.note.trim()
    if (note.length > OFFICE_FLOW_NOTE_MAX) {
      fail(`${where}: note is longer than ${OFFICE_FLOW_NOTE_MAX} characters.`)
    }
    if (note.length > 0) step.note = note
  }
  // D122: an approve step may be gated on risk and time out; no other kind takes these fields.
  if (stepKind === 'approve') {
    if (raw.when !== undefined) {
      if (raw.when !== 'always' && raw.when !== 'risky') {
        fail(`${where}: when must be "always" or "risky".`)
      }
      step.when = raw.when
    }
    if (raw.timeoutMinutes !== undefined) {
      const minutes = raw.timeoutMinutes
      if (
        typeof minutes !== 'number' ||
        !Number.isInteger(minutes) ||
        minutes < 1 ||
        minutes > FLOW_APPROVE_TIMEOUT_MAX
      ) {
        fail(`${where}: timeoutMinutes must be a whole number from 1 to ${FLOW_APPROVE_TIMEOUT_MAX}.`)
      }
      step.timeoutMinutes = minutes
    }
  } else {
    if (raw.when !== undefined) fail(`${where}: when is only for an approve step.`)
    if (raw.timeoutMinutes !== undefined) fail(`${where}: timeoutMinutes is only for an approve step.`)
  }
  // D122: a develop or test step may name its model and effort; no other kind takes these fields.
  if (stepKind === 'develop' || stepKind === 'test') {
    if (raw.model !== undefined) {
      if (typeof raw.model !== 'string') fail(`${where}: model must be text.`)
      const model = raw.model.trim()
      if (model.length > FLOW_STEP_MODEL_MAX) {
        fail(`${where}: model is longer than ${FLOW_STEP_MODEL_MAX} characters.`)
      }
      if (model.length > 0) step.model = model
    }
    if (raw.effort !== undefined) {
      if (!(OFFICE_EFFORTS as readonly unknown[]).includes(raw.effort)) {
        fail(`${where}: effort must be one of ${OFFICE_EFFORTS.filter((effort) => effort !== '').join(', ')}.`)
      }
      step.effort = raw.effort as OfficeEffort
    }
  } else {
    if (raw.model !== undefined) fail(`${where}: model is only for a develop or test step.`)
    if (raw.effort !== undefined) fail(`${where}: effort is only for a develop or test step.`)
  }
  return step
}

/** Build routes: exactly one develop, advises before it, tests/reviews/approvals/land after it, report last. */
function checkBuildRoute(steps: readonly OfficeFlowStep[], label: string): void {
  const develop = steps.findIndex((step) => step.kind === 'develop')
  if (develop < 0) fail(`${label}: a build route needs exactly one "develop" step.`)
  if (steps.filter((step) => step.kind === 'develop').length !== 1) {
    fail(`${label}: a build route needs exactly one "develop" step.`)
  }
  if (steps.filter((step) => step.kind === 'land').length > 1) {
    fail(`${label}: a route may have at most one "land" step.`)
  }
  steps.forEach((step, index) => {
    if (step.kind === 'advise' && index > develop) {
      fail(`${label}: step ${index + 1} must not advise after "develop".`)
    }
    if (
      (step.kind === 'test' || step.kind === 'review' || step.kind === 'approve' || step.kind === 'land') &&
      index < develop
    ) {
      fail(`${label}: step ${index + 1} (${step.kind}) must come after "develop".`)
    }
    if (step.kind === 'report' && index !== steps.length - 1) {
      fail(`${label}: step ${index + 1} must not follow "report"; report is the last step.`)
    }
  })
}

/** Test routes: no develop or advise; only test, approve and report; at least one test. */
function checkTestRoute(steps: readonly OfficeFlowStep[], label: string): void {
  if (steps.some((step) => step.kind === 'develop')) fail(`${label}: a test route has no "develop" step.`)
  if (steps.some((step) => step.kind === 'advise')) fail(`${label}: a test route has no "advise" step.`)
  steps.forEach((step, index) => {
    if (step.kind !== 'test' && step.kind !== 'approve' && step.kind !== 'report') {
      fail(`${label}: step ${index + 1} (${step.kind}) is not allowed in a test route.`)
    }
    if (step.kind === 'report' && index !== steps.length - 1) {
      fail(`${label}: step ${index + 1} must not follow "report"; report is the last step.`)
    }
  })
  if (!steps.some((step) => step.kind === 'test')) fail(`${label}: a test route needs at least one "test" step.`)
}

function parseRoute(
  raw: unknown,
  index: number,
  roles: readonly OfficeAdvisorRole[],
  seen: Set<string>
): OfficeFlowRoute {
  const where = `Route ${index + 1}`
  if (!isRecord(raw)) fail(`${where} must be an object.`)
  const id = raw.id === undefined ? '' : requiredText(raw.id, `${where} id`)
  if (!FLOW_ROUTE_ID_RE.test(id)) {
    fail(`${where}: id must be 1 to 40 lowercase letters, digits or dashes and start with a letter or digit.`)
  }
  const label = `Route "${id}"`
  if (seen.has(id)) fail(`${label}: another route already uses this id.`)
  const name = requiredText(raw.name, `${label} name`)
  if (name.length === 0 || name.length > FLOW_ROUTE_NAME_MAX) {
    fail(`${label}: name must be 1 to ${FLOW_ROUTE_NAME_MAX} characters.`)
  }
  const match = parseMatch(raw.match, label)
  const stepsRaw = raw.steps
  if (!Array.isArray(stepsRaw) || stepsRaw.length === 0 || stepsRaw.length > OFFICE_FLOW_STEPS_MAX) {
    fail(`${label}: steps must be a list of 1 to ${OFFICE_FLOW_STEPS_MAX} steps.`)
  }
  const steps = stepsRaw.map((step, stepIndex) => parseStep(step, id, stepIndex, roles))
  if (match.intent === 'test') checkTestRoute(steps, label)
  else checkBuildRoute(steps, label)
  // D122: only a route that parsed keeps its id, so a dropped route never blocks a later one (asFlowPlanLenient).
  seen.add(id)
  return { id, name, match, steps }
}

/** D122: the plan's top level, shared by asFlowPlan (strict) and asFlowPlanLenient (drops bad routes only). */
interface FlowTop {
  readonly prompt: string
  readonly routesRaw: readonly unknown[]
  readonly defaultRouteId: string
  readonly compiledAt: number
  readonly version?: number
}

function parseFlowTop(raw: unknown, now: number): FlowTop {
  if (!isRecord(raw)) fail('The flow must be a JSON object with a "routes" list.')
  const prompt = raw.prompt === undefined ? '' : requiredText(raw.prompt, 'The flow prompt')
  if (prompt.length > OFFICE_FLOW_PROMPT_MAX) {
    fail(`The flow prompt is longer than ${OFFICE_FLOW_PROMPT_MAX} characters.`)
  }
  const routesRaw = raw.routes
  if (!Array.isArray(routesRaw) || routesRaw.length === 0 || routesRaw.length > OFFICE_FLOW_ROUTES_MAX) {
    fail(`The flow needs 1 to ${OFFICE_FLOW_ROUTES_MAX} routes.`)
  }
  const defaultRouteId = raw.defaultRouteId === undefined ? '' : requiredText(raw.defaultRouteId, 'The default route id')
  let version: number | undefined
  if (raw.version !== undefined) {
    if (typeof raw.version !== 'number' || !Number.isInteger(raw.version) || raw.version < 1) {
      fail('The flow version must be a whole number of 1 or more.')
    }
    version = raw.version
  }
  const compiledAt =
    typeof raw.compiledAt === 'number' && Number.isFinite(raw.compiledAt) ? raw.compiledAt : now
  return { prompt, routesRaw, defaultRouteId, compiledAt, ...(version === undefined ? {} : { version }) }
}

/**
 * D121: validates a compiled flow and returns the normalized plan (trimmed text, lowercased keywords, unknown keys
 * dropped). Throws a plain Error naming the route/step of the first problem, so Compile can show it to the person.
 * D122: keeps an approve step's when/timeoutMinutes and a develop/test step's model/effort, and the plan version.
 */
export function asFlowPlan(raw: unknown, roles: readonly OfficeAdvisorRole[], now: number): OfficeFlowPlan {
  const top = parseFlowTop(raw, now)
  const seen = new Set<string>()
  const routes = top.routesRaw.map((route, index) => parseRoute(route, index, roles, seen))
  if (top.defaultRouteId !== '' && !seen.has(top.defaultRouteId)) {
    fail(`The default route "${top.defaultRouteId}" does not exist.`)
  }
  return {
    prompt: top.prompt,
    routes,
    defaultRouteId: top.defaultRouteId,
    compiledAt: top.compiledAt,
    ...(top.version === undefined ? {} : { version: top.version })
  }
}

/**
 * D122: reads a saved flow without losing all of it over one bad route. A broken route is dropped alone with a
 * warning naming it; a default route that no longer exists becomes '' (the built-in flow); a broken top level (no
 * routes list, a bad prompt) gives no plan and one warning. Used to show the saved flow, never by Save (asFlowPlan).
 */
export function asFlowPlanLenient(
  raw: unknown,
  roles: readonly OfficeAdvisorRole[],
  now: number
): { plan?: OfficeFlowPlan; warnings: OfficeFlowWarning[] } {
  const warnings: OfficeFlowWarning[] = []
  let top: FlowTop
  try {
    top = parseFlowTop(raw, now)
  } catch (error) {
    return { warnings: [{ text: errorMessage(error) }] }
  }
  const seen = new Set<string>()
  const routes: OfficeFlowRoute[] = []
  top.routesRaw.forEach((routeRaw, index) => {
    try {
      routes.push(parseRoute(routeRaw, index, roles, seen))
    } catch (error) {
      const id = isRecord(routeRaw) && typeof routeRaw.id === 'string' ? routeRaw.id.trim() : ''
      const text =
        id.length > 0
          ? `Route "${id}" was dropped: ${errorMessage(error)}`
          : `Route ${index + 1} was dropped: ${errorMessage(error)}`
      warnings.push({ ...(FLOW_ROUTE_ID_RE.test(id) ? { routeId: id } : {}), text })
    }
  })
  if (routes.length === 0) {
    warnings.push({ text: 'No route could be used; tasks fall back to the built-in flow.' })
    return { warnings }
  }
  let defaultRouteId = top.defaultRouteId
  if (defaultRouteId !== '' && !seen.has(defaultRouteId)) {
    warnings.push({
      text: `The default route "${defaultRouteId}" does not exist; tasks that match no route use the built-in flow.`
    })
    defaultRouteId = ''
  }
  return {
    plan: {
      prompt: top.prompt,
      routes,
      defaultRouteId,
      compiledAt: top.compiledAt,
      ...(top.version === undefined ? {} : { version: top.version })
    },
    warnings
  }
}

/**
 * D122: the saved flow's version for the next save. 1 with no previous plan; the same number when the prompt, routes
 * and default route are identical; otherwise one more. A save that changes nothing must not look like a new plan.
 */
export function nextPlanVersion(previous: OfficeFlowPlan | undefined, next: OfficeFlowPlan): number {
  if (previous === undefined) return 1
  const current = previous.version ?? 1
  const changed =
    previous.prompt !== next.prompt ||
    previous.defaultRouteId !== next.defaultRouteId ||
    !sameJson(previous.routes, next.routes)
  return changed ? current + 1 : current
}

/** D122: deep equality for plain JSON values (route key order must not count as a change). */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((value, index) => sameJson(value, b[index]))
  }
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a)
    if (keys.length !== Object.keys(b).length) return false
    return keys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && sameJson(a[key], b[key]))
  }
  return false
}

/**
 * D122: one warning per advise/review step that names an adviser who is switched off, in plain words. The title comes
 * from `titles` when given (or when the role has one); without it the role id is used.
 */
export function flowWarnings(
  plan: OfficeFlowPlan,
  enabledRoles: readonly OfficeAdvisorRole[],
  titles?: Readonly<Record<string, string>>
): OfficeFlowWarning[] {
  const warnings: OfficeFlowWarning[] = []
  for (const route of plan.routes) {
    route.steps.forEach((step, index) => {
      if (step.kind !== 'advise' && step.kind !== 'review') return
      const role = step.role
      if (role === undefined || enabledRoles.includes(role)) return
      const title = titles?.[role] !== undefined && titles[role].trim() !== '' ? titles[role] : role
      warnings.push({
        routeId: route.id,
        text: `Route "${route.name}" step ${index + 1}: the ${title} is switched off.`
      })
    })
  }
  return warnings
}

/** D122: the step a task is on, from its flowStep or the route's develop step; never below 0. */
export function currentStepIndex(route: OfficeFlowRoute, flowStep?: number): number {
  const index = flowStep ?? developIndex(route)
  return index >= 0 ? index : 0
}

/** D122: what the person answers during a dry run of a route. Absent values mean the happy path. */
export interface FlowSimulationOutcomes {
  readonly test?: 'pass' | 'fail'
  readonly review?: 'approve' | 'changes'
  readonly approve?: 'yes' | 'no'
  /** Whether the change is risky; an approve step with when 'risky' (or absent) is skipped when false. */
  readonly risky?: boolean
}

/** D122: what a person would see next after a step, in a dry run. */
function simulateNext(step: OfficeFlowStep | undefined): string {
  if (step === undefined) return 'done'
  switch (step.kind) {
    case 'test':
      return 'the Tester tests it'
    case 'review':
      return 'the reviewer checks it'
    case 'approve':
      return 'you approve it'
    case 'land':
      return step.landMode === 'pr' ? 'it opens a PR' : 'it merges'
    case 'report':
      return 'the report is written'
    case 'develop':
      return 'the developer works on it'
    case 'advise':
      return 'an adviser is asked'
  }
}

/**
 * D122: a dry run of one route in plain lines, from develop to the end ("Developer finishes → the Tester tests it",
 * "Land by PR", "Report → done"). The outcomes decide the branches; at most two loops back to the developer are shown,
 * the rest continues forward so the dry run always ends.
 */
export function simulateRoute(route: OfficeFlowRoute, outcomes: FlowSimulationOutcomes = {}): string[] {
  const lines: string[] = []
  const develop = developIndex(route)
  const used = { test: false, review: false, approve: false }
  let loops = 0
  let fixing = false
  let index = develop >= 0 ? develop : 0
  let guard = route.steps.length * 4 + 8
  const next = (from: number): string => simulateNext(route.steps[from + 1])
  const loopBack = (line: string): void => {
    lines.push(line)
    loops += 1
    fixing = true
    index = develop
  }
  while (index >= 0 && index < route.steps.length && guard > 0) {
    guard -= 1
    const step = route.steps[index]
    switch (step.kind) {
      case 'advise':
        lines.push('An adviser is asked first')
        break
      case 'develop':
        lines.push(`${fixing ? 'Developer fixes it' : 'Developer finishes'} → ${next(index)}`)
        fixing = false
        break
      case 'test':
        if (outcomes.test === 'fail' && !used.test && loops < 2) {
          used.test = true
          if (develop >= 0) {
            loopBack('Test fails → back to the developer (then it continues as below)')
            continue
          }
          lines.push('Test fails → the Tester tests it again')
          break
        }
        used.test = true
        lines.push(`Test passes → ${next(index)}`)
        break
      case 'review':
        if (outcomes.review === 'changes' && !used.review && loops < 2) {
          used.review = true
          if (develop >= 0) {
            loopBack('Review asks for changes → back to the developer (then it continues as below)')
            continue
          }
          lines.push('Review asks for changes → the reviewer checks it again')
          break
        }
        used.review = true
        lines.push(`Review approves → ${next(index)}`)
        break
      case 'approve': {
        const gated = (step.when ?? 'risky') !== 'always'
        if (gated && outcomes.risky !== true) {
          lines.push('Approve step: not risky → skipped')
          break
        }
        if (outcomes.approve === 'no' && !used.approve && loops < 2) {
          used.approve = true
          if (develop >= 0) {
            loopBack('You say no → back to the developer (then it continues as below)')
            continue
          }
          lines.push('You say no → done without landing')
          break
        }
        used.approve = true
        const timeout = step.timeoutMinutes === undefined ? '' : ` (auto-yes after ${step.timeoutMinutes} min)`
        lines.push(`You approve${timeout} → ${next(index)}`)
        break
      }
      case 'land':
        lines.push(step.landMode === 'pr' ? 'Land by PR' : 'Merge into the base branch')
        break
      case 'report':
        lines.push('Report → done')
        break
    }
    index += 1
  }
  return lines
}

/**
 * D121: the route a task takes. The first route whose intent matches (when set) and one of whose keywords appears in
 * the title or description wins; keywords match as a case-insensitive substring (so "bug" also fits "debugging").
 * No match falls back to the plan's default route, then to no route at all (the built-in flow).
 */
export function pickRoute(
  plan: OfficeFlowPlan | undefined,
  task: { intent?: OfficeTaskIntent; title: string; description: string }
): OfficeFlowRoute | undefined {
  if (plan === undefined) return undefined
  const text = `${task.title}\n${task.description}`.toLowerCase()
  const match = plan.routes.find((route) => {
    if (route.match.intent !== undefined && route.match.intent !== task.intent) return false
    const keywords = route.match.keywords ?? []
    if (keywords.length === 0) return true
    return keywords.some((keyword) => {
      const word = keyword.trim().toLowerCase()
      return word.length > 0 && text.includes(word)
    })
  })
  if (match !== undefined) return match
  if (plan.defaultRouteId === '') return undefined
  return plan.routes.find((route) => route.id === plan.defaultRouteId)
}

/** One line per step kind, shared by the compile prompt. */
const STEP_KIND_LINES: readonly string[] = [
  '- advise: an adviser is consulted before development, in order (role required).',
  '- develop: developers build the change (exactly one, in a build route).',
  '- test: the Tester checks the change and reports pass or fail.',
  '- review: the named adviser reviews the diff (role required).',
  '- approve: the person approves in the Question hub before the next step.',
  '- land: merge the branch or open a PR.',
  '- report: the Tech Lead writes the completion report and closes.'
]

/**
 * D121: the text sent to the PM to compile the person's flow. It states the exact JSON shape, the allowed step kinds
 * and advisers, and quotes the person's own words.
 */
export function flowCompilePrompt(
  personPrompt: string,
  roles: readonly { role: OfficeAdvisorRole; title: string }[]
): string {
  const roleLines = roles.map((entry) => `- ${entry.role}: ${entry.title}`).join('\n')
  return `Turn the person's flow below into JSON routes of steps for a software office.

Answer with ONLY the JSON object, no prose.

JSON shape:
{
  "prompt": "the person's flow, copied",
  "routes": [
    {
      "id": "feature",
      "name": "Feature",
      "match": { "intent": "build", "keywords": ["feature", "story"] },
      "steps": [
        { "kind": "advise", "role": "ba" },
        { "kind": "develop", "model": "", "effort": "high" },
        { "kind": "test" },
        { "kind": "review", "role": "sa", "note": "Check the API shape" },
        { "kind": "approve", "when": "risky", "timeoutMinutes": 60 },
        { "kind": "land", "landMode": "pr" },
        { "kind": "report" }
      ]
    },
    {
      "id": "qa",
      "name": "QA pass",
      "match": { "intent": "test" },
      "steps": [ { "kind": "test" }, { "kind": "report" } ]
    }
  ],
  "defaultRouteId": "feature"
}

Rules:
- 1 to ${OFFICE_FLOW_ROUTES_MAX} routes, each with a unique id of lowercase letters, digits and dashes, and a name.
- "match.intent" is "build" or "test" (or absent for any task); "match.keywords" is at most ${FLOW_KEYWORDS_MAX} short words.
- A build route has exactly one "develop", every "advise" before it, and test/review/approve/land after it.
- A test route has no "develop" and no "advise": only test, approve and report, with at least one "test".
- Report, when used, is the last step. At most one "land". Each step may have a short "note".
- "defaultRouteId" names the route used when none matches, or is "".
- Optional fields, refused on any other step kind:
  - approve: "when" is "risky" (the default: asks only when the change is risky) or "always";
    "timeoutMinutes" is 1 to 10080, after which an unanswered approval counts as yes.
  - develop and test: "model" (up to ${FLOW_STEP_MODEL_MAX} characters; "" or absent = as usual) and
    "effort" (one of ${OFFICE_EFFORTS.filter((effort) => effort !== '').join(', ')}).

Allowed step kinds:
${STEP_KIND_LINES.join('\n')}

Adviser roles (use the role id, exactly):
${roleLines.length > 0 ? roleLines : '- (none)'}

The person's flow (quoted):
"""
${personPrompt.trim()}
"""`
}

/** The first balanced {...} object in the text, braces inside strings ignored. */
function firstJsonObject(text: string): string | undefined {
  const start = text.indexOf('{')
  if (start < 0) return undefined
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') inString = true
    else if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return text.slice(start, index + 1)
    }
  }
  return undefined
}

/**
 * D121: the JSON object in the PM's answer, from a ```json fence or the first balanced {...}, parsed. Throws a plain
 * Error when the answer holds no JSON at all.
 */
export function parseFlowAnswer(text: string): unknown {
  const fenced = /```json[ \t]*\r?\n?([\s\S]*?)```/i.exec(text)
  const body = fenced?.[1]?.trim() ?? firstJsonObject(text)
  if (body === undefined || body.length === 0) {
    throw new Error('The PM did not answer with a flow (no JSON found).')
  }
  return JSON.parse(body)
}

/** D121: the step after `index`, or -1 when it is the last one (an absent current step, -1, starts at 0). */
export function stepAfter(route: OfficeFlowRoute, index: number): number {
  const next = index + 1
  return next < route.steps.length ? next : -1
}

/** D121: the index of the route's "develop" step, or -1 for a test route (no development). */
export function developIndex(route: OfficeFlowRoute): number {
  return route.steps.findIndex((step) => step.kind === 'develop')
}

/** D121: one step in plain words, e.g. "BA advises", "SA reviews", "Open a PR". */
export function describeStep(step: OfficeFlowStep, titleOf: (role: string) => string): string {
  switch (step.kind) {
    case 'advise':
      return `${titleOf(step.role ?? '')} advises`
    case 'develop':
      return 'Developer builds'
    case 'test':
      return 'Tester tests'
    case 'review':
      return `${titleOf(step.role ?? '')} reviews`
    case 'approve': {
      // D122: say when an approval is only asked for a risky change, and when it times out.
      const parts: string[] = []
      if ((step.when ?? 'risky') !== 'always') parts.push('only if risky')
      if (step.timeoutMinutes !== undefined) parts.push(`auto-yes after ${step.timeoutMinutes} min`)
      return parts.length === 0 ? 'You approve' : `You approve (${parts.join(', ')})`
    }
    case 'land':
      return step.landMode === 'pr' ? 'Open a PR' : 'Merge'
    case 'report':
      return 'Report'
  }
}

/** D121: the whole route in one line, arrow-separated ("BA advises → Developer builds → ... → Report"). */
export function describeRoute(route: OfficeFlowRoute, titleOf: (role: string) => string): string {
  return route.steps.map((step) => describeStep(step, titleOf)).join(' → ')
}
