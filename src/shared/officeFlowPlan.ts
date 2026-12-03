// D121: the person's own flow, compiled once into routes of steps. Pure: no Node, no DOM, no IO. Main uses it to
// validate what Compile saved and to pick a route; the renderer uses it to preview and describe the plan.
import { isRecord } from './guards'
import type {
  OfficeAdvisorRole,
  OfficeFlowPlan,
  OfficeFlowRoute,
  OfficeFlowStep,
  OfficeFlowStepKind,
  OfficeLandMode,
  OfficeTaskIntent
} from './officeTypes'
import {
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
  const step: { kind: OfficeFlowStepKind; role?: OfficeAdvisorRole; landMode?: OfficeLandMode; note?: string } = {
    kind: stepKind
  }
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
  seen.add(id)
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
  return { id, name, match, steps }
}

/**
 * D121: validates a compiled flow and returns the normalized plan (trimmed text, lowercased keywords, unknown keys
 * dropped). Throws a plain Error naming the route/step of the first problem, so Compile can show it to the person.
 */
export function asFlowPlan(raw: unknown, roles: readonly OfficeAdvisorRole[], now: number): OfficeFlowPlan {
  if (!isRecord(raw)) fail('The flow must be a JSON object with a "routes" list.')
  const prompt = raw.prompt === undefined ? '' : requiredText(raw.prompt, 'The flow prompt')
  if (prompt.length > OFFICE_FLOW_PROMPT_MAX) {
    fail(`The flow prompt is longer than ${OFFICE_FLOW_PROMPT_MAX} characters.`)
  }
  const routesRaw = raw.routes
  if (!Array.isArray(routesRaw) || routesRaw.length === 0 || routesRaw.length > OFFICE_FLOW_ROUTES_MAX) {
    fail(`The flow needs 1 to ${OFFICE_FLOW_ROUTES_MAX} routes.`)
  }
  const seen = new Set<string>()
  const routes = routesRaw.map((route, index) => parseRoute(route, index, roles, seen))
  const defaultRouteId = raw.defaultRouteId === undefined ? '' : requiredText(raw.defaultRouteId, 'The default route id')
  if (defaultRouteId !== '' && !seen.has(defaultRouteId)) {
    fail(`The default route "${defaultRouteId}" does not exist.`)
  }
  const compiledAt =
    typeof raw.compiledAt === 'number' && Number.isFinite(raw.compiledAt) ? raw.compiledAt : now
  return { prompt, routes, defaultRouteId, compiledAt }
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
        { "kind": "develop" },
        { "kind": "test" },
        { "kind": "review", "role": "sa", "note": "Check the API shape" },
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
    case 'approve':
      return 'You approve'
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
