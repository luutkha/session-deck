// Office Setup screen: the person's own flow (D121, D122): the compiled flow plan in the draft and the hand
// edits of its routes and steps.

import { describe, expect, it } from 'vitest'
import type { OfficeFlowPlan, OfficeFlowRoute, OfficeSettingsFile } from '../../../shared/officeTypes'
import { applyPreset } from './draft'
import {
  addRoute,
  addStep,
  flowAdvisorRoles,
  flowPlanOf,
  flowRouteId,
  flowStatusText,
  flowStepRoleChoices,
  moveStep,
  parseFlowKeywords,
  removeRoute,
  removeStep,
  setFlowPlan,
  updateRoute,
  updateStep
} from './flow'
import { setWorkflowPrompt } from './problems'
import { setJiraGuide } from './repos'
import { addCustomRole, setReviewer, setRoutingKeywords, toggleAdviser } from './roles'
import { setApprovePlan, setBudgets, setTestBeforeDone } from './workflow'
import { makeCustomRole, makeSettings } from './testHelpers'

describe('D121 the person\u2019s flow', () => {
  const plan: OfficeFlowPlan = {
    prompt: 'Bugs: a developer fixes it, the Tester tests it, no review.',
    routes: [
      {
        id: 'bug',
        name: 'Bug fix',
        match: { intent: 'build', keywords: ['bug'] },
        steps: [{ kind: 'develop' }, { kind: 'test' }, { kind: 'report' }]
      }
    ],
    defaultRouteId: 'bug',
    compiledAt: 1_760_000_000_000
  }

  it('reads no flow as the built-in one', () => {
    expect(flowPlanOf(makeSettings())).toBeUndefined()
    expect(flowPlanOf(setFlowPlan(makeSettings(), plan))).toBe(plan)
  })

  it('puts a plan in the draft and removes the key again for the built-in flow', () => {
    const base = makeSettings()
    const withPlan = setFlowPlan(base, plan)
    expect(withPlan.flowPlan).toBe(plan)
    const removed = setFlowPlan(withPlan, undefined)
    expect(flowPlanOf(removed)).toBeUndefined()
    expect('flowPlan' in removed).toBe(false)
    expect(removed).toEqual(base)
    expect(setFlowPlan(base, undefined)).toBe(base)
  })

  it('writes the status line with the route count, a local date time and the version', () => {
    expect(flowStatusText(undefined, () => 'never')).toBe('Using the built-in flow')
    expect(flowStatusText(plan, (at) => `date:${String(at)}`)).toBe(
      'Using your flow: 1 routes, compiled date:1760000000000 · version 1'
    )
    expect(flowStatusText({ ...plan, version: 4 }, () => 'now')).toBe(
      'Using your flow: 1 routes, compiled now · version 4'
    )
  })

  it('round-trips the flow plan unchanged when other fields are edited', () => {
    const draft = setFlowPlan(makeSettings(), plan)
    const edits: readonly OfficeSettingsFile[] = [
      setBudgets(draft, { perTaskUsd: 5 }),
      setRoutingKeywords(draft, 'dba', 'database, sql'),
      setReviewer(draft, 'ba'),
      setTestBeforeDone(draft, true),
      setApprovePlan(draft, true),
      toggleAdviser(draft, 'tester', false),
      applyPreset(draft, 'full'),
      setWorkflowPrompt(draft, 'A new prompt'),
      setJiraGuide(draft, 'jira view ABC-1'),
      addCustomRole(draft, 'QA Lead')
    ]
    for (const edited of edits) expect(flowPlanOf(edited)).toBe(plan)
    const reloaded = JSON.parse(JSON.stringify(draft)) as OfficeSettingsFile
    expect(flowPlanOf(reloaded)).toEqual(plan)
  })
})

describe('D122: editing the flow by hand', () => {
  function editablePlan(): OfficeFlowPlan {
    return {
      prompt: 'Features: BA, then a developer, the Tester, I approve, then open a PR.',
      routes: [
        {
          id: 'build',
          name: 'Feature',
          match: { intent: 'build', keywords: ['feature'] },
          steps: [
            { kind: 'advise', role: 'ba' },
            { kind: 'develop' },
            { kind: 'test' },
            { kind: 'approve', when: 'risky' },
            { kind: 'land', landMode: 'pr' },
            { kind: 'report' }
          ]
        }
      ],
      defaultRouteId: 'build',
      compiledAt: 1,
      version: 2
    }
  }

  function routeOf(plan: OfficeFlowPlan): OfficeFlowRoute {
    const route = plan.routes[0]
    if (route === undefined) throw new Error('test plan has no route')
    return route
  }

  it('turns a name into a free, valid route id', () => {
    expect(flowRouteId('Bug fix', [])).toBe('bug-fix')
    expect(flowRouteId('QA Pass!', ['qa-pass'])).toBe('qa-pass-2')
    expect(flowRouteId('---', [])).toBe('route')
    expect(flowRouteId('a'.repeat(60), [])).toHaveLength(36)
  })

  it('parses match keywords like the routing field does', () => {
    expect(parseFlowKeywords(' Bug, FIX ,, bug ')).toEqual(['bug', 'fix'])
    expect(parseFlowKeywords('')).toEqual([])
  })

  it('adds a step before a trailing report and removes or moves it', () => {
    const plan = editablePlan()
    const added = addStep(plan, 'build', 'review')
    expect(routeOf(added).steps.map((step) => step.kind)).toEqual([
      'advise',
      'develop',
      'test',
      'approve',
      'land',
      'review',
      'report'
    ])
    expect(routeOf(added).steps[5]).toEqual({ kind: 'review', role: 'sa' })
    expect(removeStep(added, 'build', 5)).toEqual(plan)
    expect(moveStep(added, 'build', 6, 1)).toBe(added)
    expect(routeOf(moveStep(added, 'build', 5, -2)).steps.map((step) => step.kind)).toEqual([
      'advise',
      'develop',
      'test',
      'review',
      'approve',
      'land',
      'report'
    ])
    expect(moveStep(added, 'build', 0, -1)).toBe(added)
    expect(removeStep(added, 'build', 99)).toBe(added)
    expect(removeStep(added, 'nope', 0)).toBe(added)
  })

  it('updates a step, drops fields its new kind may not keep and clears a note', () => {
    const plan = editablePlan()
    const noted = updateStep(plan, 'build', 1, { note: '  keep it small  ' })
    expect(routeOf(noted).steps[1]).toEqual({ kind: 'develop', note: 'keep it small' })
    expect(routeOf(updateStep(noted, 'build', 1, { note: '' })).steps[1]).toEqual({ kind: 'develop' })

    const modelled = updateStep(noted, 'build', 1, { model: ' sonnet ', effort: 'high' })
    expect(routeOf(modelled).steps[1]).toEqual({ kind: 'develop', note: 'keep it small', model: 'sonnet', effort: 'high' })

    const approved = updateStep(modelled, 'build', 1, { kind: 'approve', timeoutMinutes: 30 })
    expect(routeOf(approved).steps[1]).toEqual({ kind: 'approve', note: 'keep it small', when: 'risky', timeoutMinutes: 30 })
    expect(routeOf(updateStep(approved, 'build', 1, { when: 'always', timeoutMinutes: undefined })).steps[1]).toEqual({
      kind: 'approve',
      note: 'keep it small',
      when: 'always'
    })

    const review = updateStep(plan, 'build', 0, { kind: 'review', role: 'sa' })
    expect(routeOf(review).steps[0]).toEqual({ kind: 'review', role: 'sa' })
    expect(updateStep(plan, 'build', 99, { note: 'x' })).toBe(plan)
  })

  it('adds, edits and removes a route, keeping the ids and default straight', () => {
    const plan = editablePlan()
    const added = addRoute(plan, 'Bug fix')
    expect(added.routes.map((route) => route.id)).toEqual(['build', 'bug-fix'])
    expect(added.routes[1]?.steps).toEqual([{ kind: 'develop' }, { kind: 'test' }, { kind: 'report' }])
    expect(addRoute(added, 'Bug fix').routes[2]?.id).toBe('bug-fix-2')

    const edited = updateRoute(added, 'bug-fix', {
      name: 'Bugs',
      intent: 'test' as const,
      keywords: ['Bug', 'FIX', 'bug']
    })
    expect(edited.routes[1]?.name).toBe('Bugs')
    expect(edited.routes[1]?.match).toEqual({ intent: 'test', keywords: ['bug', 'fix'] })
    expect(edited.routes[1]?.id).toBe('bug-fix')

    const cleared = updateRoute(edited, 'bug-fix', { intent: undefined, keywords: undefined })
    expect(cleared.routes[1]?.match).toEqual({})

    const asDefault = updateRoute(cleared, 'bug-fix', { isDefault: true })
    expect(asDefault.defaultRouteId).toBe('bug-fix')
    const removed = removeRoute(asDefault, 'bug-fix')
    expect(removed.routes.map((route) => route.id)).toEqual(['build'])
    expect(removed.defaultRouteId).toBe('')
    expect(removeRoute(removed, 'nope')).toBe(removed)
    expect(removeRoute(plan, 'build').defaultRouteId).toBe('')
  })

  it('names the roles a hand edit may use', () => {
    const settings = makeSettings({ customRoles: [makeCustomRole('custom-qa')] })
    expect(flowAdvisorRoles(settings)).toContain('custom-qa')
    expect(flowAdvisorRoles(settings)).toContain('tester')
    const choices = flowStepRoleChoices(settings)
    expect(choices).toContain('custom-qa')
    expect(choices).not.toContain('pm')
    expect(choices).not.toContain('tester')
  })
})
