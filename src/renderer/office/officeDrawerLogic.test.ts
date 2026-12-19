// Office mode (D122): unit tests for the task drawer's pure logic and the New task flow preview.
import { describe, expect, it } from 'vitest'
import type {
  OfficeFlowPlan,
  OfficeFlowRoute,
  OfficeTaskView
} from '../../shared/officeTypes'
import {
  baseMovedLine,
  commandOutput,
  drawerFlowLine,
  groupReviewFindings,
  newTaskFlowLine,
  planVersionOf,
  riskReasons,
  scopePaths,
  scopeWaitLine,
  sizeLabel,
  taskFlowRoute
} from './officeDrawerLogic'

function route(overrides: Partial<OfficeFlowRoute> = {}): OfficeFlowRoute {
  return {
    id: 'feature',
    name: 'Feature',
    match: {},
    steps: [{ kind: 'develop' }, { kind: 'test' }, { kind: 'report' }],
    ...overrides
  }
}

/** D122: an advise-first build route, so the develop step is not step 1. */
const ADVISE_FIRST: OfficeFlowRoute = route({
  name: 'Bug fix',
  match: { intent: 'build', keywords: ['bug'] },
  steps: [
    { kind: 'advise', role: 'ba' },
    { kind: 'develop' },
    { kind: 'test' },
    { kind: 'review', role: 'sa' },
    { kind: 'report' }
  ]
})

function plan(overrides: Partial<OfficeFlowPlan> = {}): OfficeFlowPlan {
  return {
    prompt: 'Bugs first',
    routes: [ADVISE_FIRST, route({ id: 'qa', name: 'QA pass', match: { intent: 'test' }, steps: [{ kind: 'test' }, { kind: 'report' }] })],
    defaultRouteId: 'feature',
    compiledAt: 1,
    version: 3,
    ...overrides
  }
}

function makeTask(overrides: Partial<OfficeTaskView> = {}): OfficeTaskView {
  return {
    id: 'task-1',
    title: 'Fix a bug',
    description: '',
    status: 'in-progress',
    notes: [],
    createdAt: 1,
    updatedAt: 1,
    origin: 'user',
    ...overrides
  }
}

const titleOf = (role: string): string => role.toUpperCase()

describe('taskFlowRoute', () => {
  it('prefers the route the task was submitted with over a lookup in the current plan', () => {
    const snapshot = route({ id: 'feature', name: 'As submitted' })
    const current = plan({ routes: [route({ id: 'feature', name: 'Recompiled' })] })
    expect(taskFlowRoute(current, makeTask({ flowRoute: snapshot, flowRouteId: 'feature' }))).toBe(snapshot)
  })

  it('falls back to the plan by route id for a task without a snapshot', () => {
    expect(taskFlowRoute(plan(), makeTask({ flowRouteId: 'qa' }))?.name).toBe('QA pass')
  })

  it('has no route when the task names none, or the plan no longer has it', () => {
    expect(taskFlowRoute(plan(), makeTask())).toBeUndefined()
    expect(taskFlowRoute(plan(), makeTask({ flowRouteId: 'gone' }))).toBeUndefined()
    expect(taskFlowRoute(undefined, makeTask({ flowRouteId: 'feature' }))).toBeUndefined()
  })
})

describe('drawerFlowLine', () => {
  it('shows the develop step of an advise-first route when flowStep is absent', () => {
    const line = drawerFlowLine(plan(), makeTask({ flowRouteId: 'feature', flowVersion: 3 }), titleOf)
    expect(line).toBe('Flow: Bug fix · step 2 of 5: Developer builds')
  })

  it('uses flowStep when the task has one', () => {
    const line = drawerFlowLine(plan(), makeTask({ flowRouteId: 'feature', flowStep: 3, flowVersion: 3 }), titleOf)
    expect(line).toBe('Flow: Bug fix · step 4 of 5: SA reviews')
  })

  it('names the task plan version next to the current one when they differ', () => {
    const line = drawerFlowLine(plan(), makeTask({ flowRouteId: 'feature', flowStep: 1, flowVersion: 2 }), titleOf)
    expect(line).toBe('Flow: Bug fix · step 2 of 5: Developer builds (plan version 2, now 3)')
  })

  it('stays quiet about versions when they match or the plan is gone', () => {
    const same = drawerFlowLine(plan(), makeTask({ flowRouteId: 'feature', flowStep: 1, flowVersion: 3 }), titleOf)
    expect(same).toBe('Flow: Bug fix · step 2 of 5: Developer builds')
    const noPlan = drawerFlowLine(
      undefined,
      makeTask({ flowRoute: ADVISE_FIRST, flowStep: 1, flowVersion: 2 }),
      titleOf
    )
    expect(noPlan).toBe('Flow: Bug fix · step 2 of 5: Developer builds')
  })

  it('has no line for a task on the built-in flow', () => {
    expect(drawerFlowLine(plan(), makeTask(), titleOf)).toBeNull()
  })
})

describe('newTaskFlowLine', () => {
  it('previews the route the typed title and description match', () => {
    expect(newTaskFlowLine(plan(), { title: 'Fix a bug', description: '', intent: 'build' }, titleOf)).toBe(
      'Flow: Bug fix · BA advises → Developer builds → Tester tests → SA reviews → Report'
    )
  })

  it('uses the default route when nothing matches, and built-in when there is none', () => {
    expect(newTaskFlowLine(plan(), { title: 'Add a chart', description: '', intent: 'build' }, titleOf)).toBe(
      'Flow: Bug fix · BA advises → Developer builds → Tester tests → SA reviews → Report'
    )
    expect(
      newTaskFlowLine(plan({ defaultRouteId: '' }), { title: 'Add a chart', description: '', intent: 'build' }, titleOf)
    ).toBe('Flow: built-in')
  })

  it('says built-in without a plan', () => {
    expect(newTaskFlowLine(undefined, { title: 'Fix a bug', description: '', intent: 'build' }, titleOf)).toBe(
      'Flow: built-in'
    )
  })

  it('keeps an absent intent absent, so an any-intent route still matches', () => {
    const anyIntent = plan({ routes: [route({ name: 'Anything' })], defaultRouteId: '' })
    expect(newTaskFlowLine(anyIntent, { title: 'Whatever', description: '' }, titleOf)).toBe(
      'Flow: Anything · Developer builds → Tester tests → Report'
    )
  })
})

describe('planVersionOf', () => {
  it('treats an absent version as 1', () => {
    expect(planVersionOf(undefined)).toBe(1)
    expect(planVersionOf({})).toBe(1)
    expect(planVersionOf({ version: 4 })).toBe(4)
  })
})

describe('scopePaths', () => {
  it('joins the paths on one line and skips blanks', () => {
    expect(scopePaths(['src/a.ts', ' src/b.ts ', '  '])).toBe('src/a.ts, src/b.ts')
  })

  it('is null without a scope', () => {
    expect(scopePaths(undefined)).toBeNull()
    expect(scopePaths([])).toBeNull()
  })
})

describe('scopeWaitLine', () => {
  const tasks = [makeTask({ id: 'task-2', title: 'Login card' }), makeTask({ id: 'task-3', title: 'API shape' })]

  it('names the tasks it waits for, keeping an unknown id', () => {
    expect(scopeWaitLine(['task-2', 'gone', 'task-3'], tasks)).toBe(
      'waiting for: Login card, gone, API shape'
    )
  })

  it('is null when it waits for nothing', () => {
    expect(scopeWaitLine(undefined, tasks)).toBeNull()
    expect(scopeWaitLine([], tasks)).toBeNull()
  })
})

describe('groupReviewFindings', () => {
  it('puts blocking first and drops empty severities', () => {
    const groups = groupReviewFindings([
      { path: 'b.ts', severity: 'minor', note: 'naming' },
      { path: 'a.ts', severity: 'blocking', note: 'crash' },
      { path: 'c.ts', severity: 'blocking', note: 'data loss' }
    ])
    expect(groups.map((group) => [group.severity, group.label, group.findings.map((finding) => finding.path)])).toEqual([
      ['blocking', 'Blocking', ['a.ts', 'c.ts']],
      ['minor', 'Minor', ['b.ts']]
    ])
  })

  it('has no group for no findings', () => {
    expect(groupReviewFindings(undefined)).toEqual([])
    expect(groupReviewFindings([])).toEqual([])
  })
})

describe('sizeLabel', () => {
  it('spells the size out and has nothing without one', () => {
    expect(sizeLabel('S')).toBe('S (small)')
    expect(sizeLabel('M')).toBe('M (medium)')
    expect(sizeLabel('L')).toBe('L (large)')
    expect(sizeLabel(undefined)).toBeNull()
  })
})

describe('riskReasons', () => {
  it('keeps the plain reasons and drops blanks', () => {
    expect(
      riskReasons({ risky: true, reasons: [' touches db/migrations/001.sql ', '', '  '], at: 1 })
    ).toEqual(['touches db/migrations/001.sql'])
  })

  it('is empty without a risk check', () => {
    expect(riskReasons(undefined)).toEqual([])
  })
})

describe('baseMovedLine', () => {
  it('names the base branch the developer was asked to merge', () => {
    expect(baseMovedLine({ base: 'main' })).toBe('Base moved: the developer was asked to merge main.')
  })

  it('stays plain when the base is blank, and null without a move', () => {
    expect(baseMovedLine({ base: '  ' })).toBe(
      'Base moved: the developer was asked to merge the base branch.'
    )
    expect(baseMovedLine(undefined)).toBeNull()
  })
})

describe('commandOutput', () => {
  it('returns the printed lines, and null when there are none', () => {
    expect(commandOutput({ command: 'npm test', exitCode: 0, output: '2 passed' })).toBe('2 passed')
    expect(commandOutput({ command: 'npm test', exitCode: 1, output: '   ' })).toBeNull()
    expect(commandOutput({ command: 'npm test', exitCode: 0 })).toBeNull()
  })
})
