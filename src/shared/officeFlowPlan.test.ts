import { describe, expect, it } from 'vitest'
import type { OfficeAdvisorRole, OfficeFlowPlan, OfficeFlowRoute } from './officeTypes'
import {
  asFlowPlan,
  describeRoute,
  describeStep,
  developIndex,
  flowCompilePrompt,
  parseFlowAnswer,
  pickRoute,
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
    expect(describeStep({ kind: 'approve' }, titleOf)).toBe('You approve')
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
        { kind: 'approve' },
        { kind: 'land', landMode: 'pr' },
        { kind: 'report' }
      ]
    })
    expect(describeRoute(full, titleOf)).toBe(
      'BA advises → Developer builds → Tester tests → SA reviews → You approve → Open a PR → Report'
    )
  })
})
