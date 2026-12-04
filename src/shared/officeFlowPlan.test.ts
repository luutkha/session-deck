import { describe, expect, it } from 'vitest'
import type { OfficeAdvisorRole, OfficeFlowPlan, OfficeFlowRoute } from './officeTypes'
import {
  asFlowPlan,
  asFlowPlanLenient,
  currentStepIndex,
  describeRoute,
  describeStep,
  developIndex,
  flowCompilePrompt,
  flowWarnings,
  nextPlanVersion,
  parseFlowAnswer,
  pickRoute,
  simulateRoute,
  stepAfter
} from './officeFlowPlan'

const ROLES: readonly OfficeAdvisorRole[] = ['pm', 'ba', 'sa', 'techlead', 'dba', 'tester', 'custom-security']
const NOW = 1_700_000_000_000

/** A minimal valid build route's raw shape. */
function buildSteps(extra: unknown[] = []): unknown[] {
  return [{ kind: 'develop' }, ...extra, { kind: 'report' }]
}

function rawPlan(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    prompt: 'Features: BA, developer, Tester, report.',
    routes: [
      { id: 'feature', name: 'Feature', match: {}, steps: buildSteps([{ kind: 'test' }]) },
      { id: 'qa', name: 'QA pass', match: { intent: 'test' }, steps: [{ kind: 'test' }, { kind: 'report' }] }
    ],
    defaultRouteId: 'feature',
    compiledAt: 7,
    ...overrides
  }
}

function errorOf(raw: unknown, roles: readonly OfficeAdvisorRole[] = ROLES): string {
  try {
    asFlowPlan(raw, roles, NOW)
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  throw new Error('The plan was accepted, but it should have been rejected.')
}

function route(overrides: Partial<OfficeFlowRoute> = {}): OfficeFlowRoute {
  return {
    id: 'route',
    name: 'Route',
    match: {},
    steps: [{ kind: 'develop' }, { kind: 'report' }],
    ...overrides
  }
}

describe('asFlowPlan: normalization', () => {
  it('trims text, lowercases and drops empty keywords, and drops unknown keys', () => {
    const plan = asFlowPlan(
      {
        prompt: '  Bugs first  ',
        extra: 'dropped',
        routes: [
          {
            id: 'bugs',
            name: ' Bug fix ',
            match: { intent: 'build', keywords: [' Bug ', '', '   ', 'Auth'] },
            steps: [
              { kind: 'advise', role: 'ba', note: '  Ask about the repro  ', landMode: 'pr', junk: 1 },
              { kind: 'develop', role: 'sa' },
              { kind: 'test' },
              { kind: 'land', landMode: 'pr' },
              { kind: 'report' }
            ],
            ignored: true
          },
          { id: 'qa', name: 'QA', match: { intent: 'test' }, steps: [{ kind: 'test' }, { kind: 'report' }] }
        ],
        defaultRouteId: 'qa',
        compiledAt: 42
      },
      ROLES,
      NOW
    )

    expect(plan.prompt).toBe('Bugs first')
    expect(plan.defaultRouteId).toBe('qa')
    expect(plan.compiledAt).toBe(42)
    expect(plan.routes[0]).toEqual({
      id: 'bugs',
      name: 'Bug fix',
      match: { intent: 'build', keywords: ['bug', 'auth'] },
      steps: [
        { kind: 'advise', role: 'ba', note: 'Ask about the repro' },
        { kind: 'develop' },
        { kind: 'test' },
        { kind: 'land', landMode: 'pr' },
        { kind: 'report' }
      ]
    })
    expect(plan.routes[1]?.steps).toEqual([{ kind: 'test' }, { kind: 'report' }])
  })

  it('defaults the prompt, the default route and an invalid compiledAt', () => {
    const plan = asFlowPlan(
      { routes: [{ id: 'feature', name: 'Feature', steps: buildSteps() }], compiledAt: 'yesterday' },
      ROLES,
      NOW
    )
    expect(plan.prompt).toBe('')
    expect(plan.defaultRouteId).toBe('')
    expect(plan.compiledAt).toBe(NOW)
  })

  it('keeps the land mode off steps that are not land', () => {
    const plan = asFlowPlan(
      {
        routes: [
          {
            id: 'feature',
            name: 'Feature',
            match: { keywords: [] },
            steps: [{ kind: 'develop', landMode: 'pr' }, { kind: 'report' }]
          }
        ]
      },
      ROLES,
      NOW
    )
    expect(plan.routes[0]?.steps[0]).toEqual({ kind: 'develop' })
    expect(plan.routes[0]?.match).toEqual({})
  })
})

describe('asFlowPlan: D122 step fields and version', () => {
  const withSteps = (steps: unknown[], version?: unknown): Record<string, unknown> => ({
    routes: [{ id: 'feature', name: 'Feature', steps }],
    ...(version === undefined ? {} : { version })
  })

  it('keeps an approve step’s when and timeout, and a develop/test step’s model and effort', () => {
    const plan = asFlowPlan(
      withSteps(
        [
          { kind: 'develop', model: '  claude-small  ', effort: 'high' },
          { kind: 'test', model: '', effort: '' },
          { kind: 'approve', when: 'always', timeoutMinutes: 30 },
          { kind: 'report' }
        ],
        3
      ),
      ROLES,
      NOW
    )
    expect(plan.routes[0]?.steps).toEqual([
      { kind: 'develop', model: 'claude-small', effort: 'high' },
      { kind: 'test', effort: '' },
      { kind: 'approve', when: 'always', timeoutMinutes: 30 },
      { kind: 'report' }
    ])
    expect(plan.version).toBe(3)
  })

  it('leaves the version absent when the file has none', () => {
    const plan = asFlowPlan(withSteps(buildSteps()), ROLES, NOW)
    expect('version' in plan).toBe(false)
  })

  it('refuses the new fields on the wrong step kind', () => {
    expect(errorOf(withSteps([{ kind: 'develop', when: 'always' }, { kind: 'report' }]))).toMatch(
      /when is only for an approve step/
    )
    expect(errorOf(withSteps([{ kind: 'test', timeoutMinutes: 5 }, { kind: 'report' }]))).toMatch(
      /timeoutMinutes is only for an approve step/
    )
    expect(errorOf(withSteps([{ kind: 'approve', model: 'x' }, { kind: 'report' }]))).toMatch(
      /model is only for a develop or test step/
    )
    expect(errorOf(withSteps([{ kind: 'develop' }, { kind: 'review', role: 'sa', effort: 'low' }]))).toMatch(
      /effort is only for a develop or test step/
    )
  })

  it('validates when, timeoutMinutes, model, effort and version', () => {
    expect(errorOf(withSteps([{ kind: 'approve', when: 'sometimes' }, { kind: 'report' }]))).toMatch(
      /when must be "always" or "risky"/
    )
    for (const timeoutMinutes of [0, 10_081, 1.5, '30']) {
      expect(errorOf(withSteps([{ kind: 'approve', timeoutMinutes }, { kind: 'report' }]))).toMatch(
        /timeoutMinutes must be a whole number from 1 to 10080/
      )
    }
    expect(errorOf(withSteps([{ kind: 'develop', model: 3 }, { kind: 'report' }]))).toMatch(/model must be text/)
    expect(errorOf(withSteps([{ kind: 'develop', model: 'x'.repeat(101) }, { kind: 'report' }]))).toMatch(
      /model is longer than 100/
    )
    expect(errorOf(withSteps([{ kind: 'develop', effort: 'turbo' }, { kind: 'report' }]))).toMatch(
      /effort must be one of low, medium, high, xhigh, max/
    )
    for (const version of [0, 1.5, '2']) {
      expect(errorOf(withSteps(buildSteps(), version))).toMatch(/version must be a whole number of 1 or more/)
    }
  })
})

describe('asFlowPlanLenient', () => {
  it('drops one bad route with a warning and keeps the rest', () => {
    const result = asFlowPlanLenient(
      {
        prompt: ' Bugs first ',
        routes: [
          { id: 'good', name: 'Good', steps: buildSteps() },
          { id: 'bad', name: 'Bad', steps: [{ kind: 'deploy' }] },
          { id: 'other', name: 'Other', steps: buildSteps() }
        ],
        defaultRouteId: 'gone',
        compiledAt: 5,
        version: 2
      },
      ROLES,
      NOW
    )
    expect(result.plan?.prompt).toBe('Bugs first')
    expect(result.plan?.routes.map((entry) => entry.id)).toEqual(['good', 'other'])
    expect(result.plan?.defaultRouteId).toBe('')
    expect(result.plan?.version).toBe(2)
    expect(result.warnings).toHaveLength(2)
    expect(result.warnings[0]).toEqual({
      routeId: 'bad',
      text: 'Route "bad" was dropped: Step 1 of route "bad": kind must be one of advise, develop, test, review, approve, land, report.'
    })
    expect(result.warnings[1]?.text).toMatch(/default route "gone" does not exist/)
  })

  it('does not let a dropped route block a later route with the same id', () => {
    const result = asFlowPlanLenient(
      {
        routes: [
          { id: 'same', name: 'Bad', steps: [{ kind: 'deploy' }] },
          { id: 'same', name: 'Good', steps: buildSteps() }
        ]
      },
      ROLES,
      NOW
    )
    expect(result.plan?.routes.map((entry) => entry.id)).toEqual(['same'])
    expect(result.warnings).toHaveLength(1)
    expect(result.warnings[0]?.routeId).toBe('same')
  })

  it('gives no plan and one warning when the top level is broken', () => {
    for (const raw of [null, {}, { routes: [] }, { prompt: 'x'.repeat(4001), routes: [] }]) {
      const result = asFlowPlanLenient(raw, ROLES, NOW)
      expect(result.plan).toBeUndefined()
      expect(result.warnings).toHaveLength(1)
      expect(result.warnings[0]?.text.length).toBeGreaterThan(0)
    }
  })

  it('gives no plan when every route was dropped', () => {
    const result = asFlowPlanLenient({ routes: [{ id: 'bad', name: 'Bad', steps: [{ kind: 'deploy' }] }] }, ROLES, NOW)
    expect(result.plan).toBeUndefined()
    expect(result.warnings.map((warning) => warning.text)).toEqual([
      'Route "bad" was dropped: Step 1 of route "bad": kind must be one of advise, develop, test, review, approve, land, report.',
      'No route could be used; tasks fall back to the built-in flow.'
    ])
  })
})

describe('flowWarnings', () => {
  const plan: OfficeFlowPlan = asFlowPlan(
    {
      routes: [
        {
          id: 'bug',
          name: 'Bug fix',
          steps: [{ kind: 'advise', role: 'ba' }, { kind: 'develop' }, { kind: 'review', role: 'sa' }]
        }
      ]
    },
    ROLES,
    NOW
  )

  it('warns once per advise/review step whose adviser is off, with the title when known', () => {
    expect(flowWarnings(plan, ['ba'], { sa: 'Security reviewer' })).toEqual([
      { routeId: 'bug', text: 'Route "Bug fix" step 3: the Security reviewer is switched off.' }
    ])
    expect(flowWarnings(plan, ['ba', 'sa'])).toEqual([])
    expect(flowWarnings(plan, ['ba'])).toEqual([
      { routeId: 'bug', text: 'Route "Bug fix" step 3: the sa is switched off.' }
    ])
  })
})

describe('nextPlanVersion', () => {
  const base = asFlowPlan(rawPlan(), ROLES, NOW)

  it('starts at 1 with no previous plan', () => {
    expect(nextPlanVersion(undefined, base)).toBe(1)
  })

  it('keeps the number when nothing changed, whatever the key order', () => {
    expect(nextPlanVersion(base, base)).toBe(1)
    expect(nextPlanVersion({ ...base, version: 4 }, base)).toBe(4)
    const reordered: OfficeFlowPlan = {
      ...base,
      routes: base.routes.map((entry) => ({
        steps: entry.steps,
        match: entry.match,
        name: entry.name,
        id: entry.id
      }))
    }
    expect(nextPlanVersion(base, reordered)).toBe(1)
  })

  it('adds one when the prompt, routes or default route changed', () => {
    expect(nextPlanVersion({ ...base, version: 4 }, { ...base, prompt: 'Other' })).toBe(5)
    expect(nextPlanVersion(base, { ...base, defaultRouteId: '' })).toBe(2)
    expect(
      nextPlanVersion(base, {
        ...base,
        routes: base.routes.map((entry, index) => (index === 0 ? { ...entry, name: 'Renamed' } : entry))
      })
    ).toBe(2)
  })
})

describe('currentStepIndex', () => {
  const build = route({ steps: [{ kind: 'advise', role: 'ba' }, { kind: 'develop' }, { kind: 'report' }] })

  it('uses the task step when set, else the develop step, never below 0', () => {
    expect(currentStepIndex(build)).toBe(1)
    expect(currentStepIndex(build, 2)).toBe(2)
    expect(currentStepIndex(build, -3)).toBe(0)
    expect(currentStepIndex(route({ steps: [{ kind: 'test' }, { kind: 'report' }] }))).toBe(0)
  })
})

describe('simulateRoute', () => {
  const flow = route({
    steps: [{ kind: 'develop' }, { kind: 'test' }, { kind: 'land', landMode: 'pr' }, { kind: 'report' }]
  })

  it('walks the happy path from develop to done', () => {
    expect(simulateRoute(flow)).toEqual([
      'Developer finishes → the Tester tests it',
      'Test passes → it opens a PR',
      'Land by PR',
      'Report → done'
    ])
  })

  it('shows a failing test going back to the developer once', () => {
    expect(simulateRoute(flow, { test: 'fail' })).toEqual([
      'Developer finishes → the Tester tests it',
      'Test fails → back to the developer (then it continues as below)',
      'Developer fixes it → the Tester tests it',
      'Test passes → it opens a PR',
      'Land by PR',
      'Report → done'
    ])
  })

  it('skips an approve step when the change is not risky, and asks when it is', () => {
    const gated = route({
      steps: [
        { kind: 'develop' },
        { kind: 'approve', when: 'risky', timeoutMinutes: 60 },
        { kind: 'land', landMode: 'pr' },
        { kind: 'report' }
      ]
    })
    expect(simulateRoute(gated)).toEqual([
      'Developer finishes → you approve it',
      'Approve step: not risky → skipped',
      'Land by PR',
      'Report → done'
    ])
    expect(simulateRoute(gated, { risky: true })).toEqual([
      'Developer finishes → you approve it',
      'You approve (auto-yes after 60 min) → it opens a PR',
      'Land by PR',
      'Report → done'
    ])
    const always = route({
      steps: [{ kind: 'develop' }, { kind: 'approve', when: 'always' }, { kind: 'report' }]
    })
    expect(simulateRoute(always)).toContain('You approve → the report is written')
  })

  it('shows a “no” and requested changes as loops, at most two', () => {
    const strict = route({
      steps: [
        { kind: 'develop' },
        { kind: 'test' },
        { kind: 'review', role: 'sa' },
        { kind: 'approve', when: 'always' },
        { kind: 'report' }
      ]
    })
    const lines = simulateRoute(strict, { test: 'fail', review: 'changes', approve: 'no', risky: true })
    expect(lines.filter((line) => line.includes('back to the developer'))).toHaveLength(2)
    expect(lines[lines.length - 1]).toBe('Report → done')
  })

  it('walks a test route with no developer', () => {
    const testOnly = route({ steps: [{ kind: 'test' }, { kind: 'report' }] })
    expect(simulateRoute(testOnly)).toEqual(['Test passes → the report is written', 'Report → done'])
  })
})

describe('asFlowPlan: validation errors', () => {
  it('rejects a non-object, no routes and too many routes', () => {
    expect(errorOf(null)).toMatch(/JSON object/)
    expect(errorOf({})).toMatch(/1 to 12 routes/)
    expect(errorOf({ routes: [] })).toMatch(/1 to 12 routes/)
    const many = Array.from({ length: 13 }, (_, index) => ({
      id: `r${index}`,
      name: `R${index}`,
      steps: buildSteps()
    }))
    expect(errorOf({ routes: many })).toMatch(/1 to 12 routes/)
  })

  it('rejects bad route ids, duplicate ids and bad names', () => {
    const one = (overrides: Record<string, unknown>): Record<string, unknown> => ({
      routes: [{ id: 'feature', name: 'Feature', steps: buildSteps(), ...overrides }]
    })
    expect(errorOf(one({ id: 'Bug Fix' }))).toMatch(/id must be/)
    expect(errorOf(one({ id: '' }))).toMatch(/id must be/)
    expect(errorOf(one({ id: `a${'b'.repeat(40)}` }))).toMatch(/id must be/)
    expect(
      errorOf({
        routes: [
          { id: 'same', name: 'One', steps: buildSteps() },
          { id: 'same', name: 'Two', steps: buildSteps() }
        ]
      })
    ).toMatch(/already uses this id/)
    expect(errorOf(one({ name: '   ' }))).toMatch(/name must be 1 to 60/)
    expect(errorOf(one({ name: 'x'.repeat(61) }))).toMatch(/name must be 1 to 60/)
    expect(errorOf({ routes: [null] })).toMatch(/Route 1 must be an object/)
  })

  it('rejects a bad intent, too many keywords and too-long keywords', () => {
    const withMatch = (match: unknown): Record<string, unknown> => ({
      routes: [{ id: 'feature', name: 'Feature', match, steps: buildSteps() }]
    })
    expect(errorOf(withMatch({ intent: 'chore' }))).toMatch(/match\.intent/)
    expect(errorOf(withMatch({ keywords: 'bug' }))).toMatch(/match\.keywords must be a list/)
    expect(errorOf(withMatch({ keywords: Array.from({ length: 21 }, (_, index) => `k${index}`) }))).toMatch(
      /at most 20/
    )
    expect(errorOf(withMatch({ keywords: ['x'.repeat(41)] }))).toMatch(/longer than 40/)
  })

  it('rejects bad step lists and step kinds', () => {
    const withSteps = (steps: unknown): Record<string, unknown> => ({
      routes: [{ id: 'feature', name: 'Feature', steps }]
    })
    expect(errorOf(withSteps([]))).toMatch(/1 to 16 steps/)
    expect(errorOf(withSteps(Array.from({ length: 17 }, () => ({ kind: 'develop' }))))).toMatch(/1 to 16 steps/)
    expect(errorOf(withSteps([{ kind: 'deploy' }]))).toMatch(/kind must be one of/)
    expect(errorOf(withSteps(['develop']))).toMatch(/Step 1 of route "feature" must be an object/)
  })

  it('requires an allowed adviser for advise and review, and drops roles elsewhere', () => {
    const withSteps = (steps: unknown): Record<string, unknown> => ({
      routes: [{ id: 'feature', name: 'Feature', steps }]
    })
    expect(errorOf(withSteps([{ kind: 'advise' }, { kind: 'develop' }]))).toMatch(/role must be an adviser/)
    expect(errorOf(withSteps([{ kind: 'advise', role: 'ghost' }, { kind: 'develop' }]))).toMatch(
      /role must be an adviser/
    )
    expect(errorOf(withSteps([{ kind: 'advise', role: 'tester' }, { kind: 'develop' }]))).toMatch(/cannot advise/)
    expect(errorOf(withSteps([{ kind: 'develop' }, { kind: 'review', role: 'pm' }]))).toMatch(/cannot review/)
  })

  it('rejects a bad land mode, a too-long note and a non-text note', () => {
    const withSteps = (steps: unknown): Record<string, unknown> => ({
      routes: [{ id: 'feature', name: 'Feature', steps }]
    })
    expect(errorOf(withSteps([{ kind: 'develop' }, { kind: 'land', landMode: 'squash' }, { kind: 'report' }]))).toMatch(
      /landMode must be "merge" or "pr"/
    )
    expect(errorOf(withSteps([{ kind: 'develop', note: 'x'.repeat(301) }, { kind: 'report' }]))).toMatch(
      /note is longer than 300/
    )
    expect(errorOf(withSteps([{ kind: 'develop', note: 3 }, { kind: 'report' }]))).toMatch(/note must be text/)
  })

  it('enforces the build route order', () => {
    expect(errorOf({ routes: [{ id: 'f', name: 'F', steps: [{ kind: 'report' }] }] })).toMatch(/exactly one "develop"/)
    expect(
      errorOf({ routes: [{ id: 'f', name: 'F', steps: [{ kind: 'develop' }, { kind: 'develop' }] }] })
    ).toMatch(/exactly one "develop"/)
    expect(
      errorOf({
        routes: [{ id: 'f', name: 'F', steps: [{ kind: 'develop' }, { kind: 'advise', role: 'ba' }] }]
      })
    ).toMatch(/advise after "develop"/)
    expect(
      errorOf({ routes: [{ id: 'f', name: 'F', steps: [{ kind: 'test' }, { kind: 'develop' }] }] })
    ).toMatch(/must come after "develop"/)
    expect(
      errorOf({
        routes: [{ id: 'f', name: 'F', steps: [{ kind: 'develop' }, { kind: 'land' }, { kind: 'land' }] }]
      })
    ).toMatch(/at most one "land"/)
    expect(
      errorOf({
        routes: [{ id: 'f', name: 'F', steps: [{ kind: 'develop' }, { kind: 'report' }, { kind: 'test' }] }]
      })
    ).toMatch(/report is the last step|must not follow "report"/)
  })

  it('enforces the test route shape', () => {
    const testRoute = (steps: unknown[]): Record<string, unknown> => ({
      routes: [{ id: 'qa', name: 'QA', match: { intent: 'test' }, steps }]
    })
    expect(errorOf(testRoute([{ kind: 'develop' }, { kind: 'test' }]))).toMatch(/no "develop"/)
    expect(errorOf(testRoute([{ kind: 'advise', role: 'ba' }, { kind: 'test' }]))).toMatch(/no "advise"/)
    expect(errorOf(testRoute([{ kind: 'test' }, { kind: 'review', role: 'sa' }]))).toMatch(
      /not allowed in a test route/
    )
    expect(errorOf(testRoute([{ kind: 'approve' }, { kind: 'report' }]))).toMatch(/at least one "test"/)
    expect(errorOf(testRoute([{ kind: 'report' }, { kind: 'test' }]))).toMatch(/report/)
  })

  it('rejects an unknown default route and a too-long prompt', () => {
    expect(errorOf(rawPlan({ defaultRouteId: 'ghost' }))).toMatch(/default route "ghost" does not exist/)
    expect(errorOf(rawPlan({ prompt: 'x'.repeat(4001) }))).toMatch(/prompt is longer than 4000/)
  })
})

describe('pickRoute', () => {
  const plan: OfficeFlowPlan = asFlowPlan(
    {
      routes: [
        {
          id: 'bug',
          name: 'Bug fix',
          match: { intent: 'build', keywords: ['bug', 'crash'] },
          steps: buildSteps([{ kind: 'test' }])
        },
        { id: 'qa', name: 'QA', match: { intent: 'test' }, steps: [{ kind: 'test' }] },
        { id: 'default', name: 'Anything', match: { keywords: ['zzz-never'] }, steps: buildSteps() }
      ],
      defaultRouteId: 'default'
    },
    ROLES,
    NOW
  )

  it('picks the first route by intent and a keyword in the title', () => {
    expect(pickRoute(plan, { intent: 'build', title: 'Fix a BUG', description: '' })?.id).toBe('bug')
  })

  it('matches keywords as a case-insensitive substring of the description', () => {
    expect(pickRoute(plan, { intent: 'build', title: 'Fix it', description: 'it crashes at start' })?.id).toBe('bug')
  })

  it('does not fit a route whose intent differs', () => {
    expect(pickRoute(plan, { intent: 'test', title: 'A bug in the test', description: '' })?.id).toBe('qa')
  })

  it('falls back to the default route, then to no route', () => {
    expect(pickRoute(plan, { intent: 'build', title: 'Add a chart', description: '' })?.id).toBe('default')
    const noFallback: OfficeFlowPlan = { ...plan, defaultRouteId: '' }
    expect(pickRoute(noFallback, { title: 'Add a chart', description: '' })).toBeUndefined()
    expect(pickRoute(undefined, { title: 'Anything', description: '' })).toBeUndefined()
  })

  it('treats a route with no keywords and no intent as matching any task', () => {
    const onlyAny: OfficeFlowPlan = {
      prompt: '',
      compiledAt: NOW,
      defaultRouteId: '',
      routes: [route({ id: 'any', match: {} })]
    }
    expect(pickRoute(onlyAny, { intent: 'test', title: 'Whatever', description: '' })?.id).toBe('any')
  })
})

describe('flowCompilePrompt', () => {
  it('states the JSON shape, the step kinds, the roles and the person’s words', () => {
    const prompt = flowCompilePrompt('Bugs: developer then Tester. Features: BA, SA, developer.', [
      { role: 'ba', title: 'Business Analyst' },
      { role: 'sa', title: 'Solution Architect' }
    ])
    expect(prompt).toContain('Answer with ONLY the JSON object, no prose.')
    expect(prompt).toContain('"id": "feature"')
    expect(prompt).toContain('"id": "qa"')
    expect(prompt).toContain('"intent": "test"')
    expect(prompt).toContain('"when": "risky"')
    expect(prompt).toContain('"timeoutMinutes": 60')
    expect(prompt).toContain('"effort": "high"')
    expect(prompt).toContain('"timeoutMinutes" is 1 to 10080')
    expect(prompt).toContain('"effort" (one of low, medium, high, xhigh, max)')
    expect(prompt).toContain('- ba: Business Analyst')
    expect(prompt).toContain('- sa: Solution Architect')
    for (const kind of ['advise', 'develop', 'test', 'review', 'approve', 'land', 'report']) {
      expect(prompt).toContain(`- ${kind}:`)
    }
    expect(prompt).toContain('Bugs: developer then Tester.')
  })

  it('says so when no adviser roles exist', () => {
    expect(flowCompilePrompt('Do it.', [])).toContain('- (none)')
  })
})

describe('parseFlowAnswer', () => {
  it('reads a ```json fence', () => {
    expect(parseFlowAnswer('Here:\n```json\n{"routes":[]}\n```\nDone.')).toEqual({ routes: [] })
  })

  it('reads the first balanced object in prose, ignoring braces in strings', () => {
    expect(parseFlowAnswer('Sure: {"a":{"b":"}"},"c":1} and more {"x":2}')).toEqual({ a: { b: '}' }, c: 1 })
  })

  it('throws the plain message when no JSON exists', () => {
    expect(() => parseFlowAnswer('I could not do that.')).toThrow(
      'The PM did not answer with a flow (no JSON found).'
    )
    expect(() => parseFlowAnswer('')).toThrow('The PM did not answer with a flow (no JSON found).')
  })
})

describe('stepAfter and developIndex', () => {
  const build = route({ steps: [{ kind: 'advise', role: 'ba' }, { kind: 'develop' }, { kind: 'report' }] })
  const testOnly = route({ steps: [{ kind: 'test' }, { kind: 'report' }] })

  it('returns the next index and -1 at the end', () => {
    expect(stepAfter(build, 0)).toBe(1)
    expect(stepAfter(build, 1)).toBe(2)
    expect(stepAfter(build, 2)).toBe(-1)
  })

  it('starts at 0 when the current step is -1 (an absent step)', () => {
    expect(stepAfter(build, -1)).toBe(0)
  })

  it('finds the develop step, or -1 on a test route', () => {
    expect(developIndex(build)).toBe(1)
    expect(developIndex(testOnly)).toBe(-1)
  })
})

describe('describeStep and describeRoute', () => {
  const titleOf = (role: string): string => ({ ba: 'BA', sa: 'SA' })[role] ?? role

  it('describes every kind', () => {
    expect(describeStep({ kind: 'advise', role: 'ba' }, titleOf)).toBe('BA advises')
    expect(describeStep({ kind: 'develop' }, titleOf)).toBe('Developer builds')
    expect(describeStep({ kind: 'test' }, titleOf)).toBe('Tester tests')
    expect(describeStep({ kind: 'review', role: 'sa' }, titleOf)).toBe('SA reviews')
    expect(describeStep({ kind: 'approve' }, titleOf)).toBe('You approve (only if risky)')
    expect(describeStep({ kind: 'approve', when: 'always' }, titleOf)).toBe('You approve')
    expect(describeStep({ kind: 'approve', when: 'always', timeoutMinutes: 30 }, titleOf)).toBe(
      'You approve (auto-yes after 30 min)'
    )
    expect(describeStep({ kind: 'approve', when: 'risky', timeoutMinutes: 60 }, titleOf)).toBe(
      'You approve (only if risky, auto-yes after 60 min)'
    )
    expect(describeStep({ kind: 'land' }, titleOf)).toBe('Merge')
    expect(describeStep({ kind: 'land', landMode: 'pr' }, titleOf)).toBe('Open a PR')
    expect(describeStep({ kind: 'report' }, titleOf)).toBe('Report')
  })

  it('joins a whole route with arrows', () => {
    const full = route({
      steps: [
        { kind: 'advise', role: 'ba' },
        { kind: 'develop' },
        { kind: 'test' },
        { kind: 'review', role: 'sa' },
        { kind: 'approve', when: 'always' },
        { kind: 'land', landMode: 'pr' },
        { kind: 'report' }
      ]
    })
    expect(describeRoute(full, titleOf)).toBe(
      'BA advises → Developer builds → Tester tests → SA reviews → You approve → Open a PR → Report'
    )
  })
})
