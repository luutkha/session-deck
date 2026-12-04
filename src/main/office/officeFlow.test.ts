import { describe, expect, it } from 'vitest'
import type { OfficeFlowRoute, OfficeFlowStep } from '../../shared/officeTypes'
import type { OfficeFlowEvent, OfficeTask } from './officeContract'
import { decideFlow, parentReadyForReport, type FlowContext } from './officeFlow'

function task(extra: Partial<OfficeTask> = {}): OfficeTask {
  return {
    id: 't1',
    title: 'Task',
    description: '',
    status: 'in-progress',
    notes: [],
    createdAt: 1,
    updatedAt: 1,
    origin: 'user',
    ...extra
  }
}

function ctx(extra: Partial<FlowContext> = {}): FlowContext {
  return {
    autoFlow: true,
    testBeforeDone: false,
    reviewer: '',
    autoLand: false,
    reviewBeforeLand: false,
    ...extra
  }
}

const developerDone: OfficeFlowEvent = { kind: 'developer-done', taskId: 't1', by: 'Ada', message: 'Done.' }
const testPass: OfficeFlowEvent = { kind: 'test-verdict', taskId: 't1', verdict: 'pass', summary: 'All good.' }
const testFail: OfficeFlowEvent = { kind: 'test-verdict', taskId: 't1', verdict: 'fail', summary: 'Login broken.' }
const reviewApprove: OfficeFlowEvent = {
  kind: 'review-verdict',
  taskId: 't1',
  verdict: 'approve',
  summary: 'Looks right.'
}
const reviewChanges: OfficeFlowEvent = {
  kind: 'review-verdict',
  taskId: 't1',
  verdict: 'changes',
  summary: 'Rename it.'
}

describe('decideFlow guards', () => {
  it('does nothing when autoFlow is off', () => {
    expect(decideFlow(developerDone, task(), ctx({ autoFlow: false }))).toEqual({ kind: 'none' })
  })

  it.each(['pending-question', 'done', 'cancelled'] as const)('does nothing for a %s task', (status) => {
    expect(decideFlow(developerDone, task({ status }), ctx({ testBeforeDone: true }))).toEqual({ kind: 'none' })
  })

  it('does nothing for a paused task', () => {
    expect(decideFlow(developerDone, task({ paused: { reason: 'restart', at: 2 } }), ctx())).toEqual({ kind: 'none' })
  })
})

describe('decideFlow after a developer finishes', () => {
  it('asks the Tester when the test gate is on', () => {
    expect(decideFlow(developerDone, task(), ctx({ testBeforeDone: true }))).toEqual({ kind: 'request-test' })
  })

  it('asks the reviewer when the test gate is off and a reviewer is set', () => {
    expect(decideFlow(developerDone, task(), ctx({ reviewer: 'sa' }))).toEqual({ kind: 'request-review' })
  })

  it('asks for the report when a user task has no other step', () => {
    expect(decideFlow(developerDone, task(), ctx())).toEqual({ kind: 'ask-report' })
  })

  it('closes a sub-task', () => {
    expect(decideFlow(developerDone, task({ parentId: 'parent' }), ctx())).toEqual({ kind: 'close', land: false })
  })

  it('closes a task that already has a report', () => {
    const reported = task({ report: { summary: 'Done.', at: 2, read: false } })
    expect(decideFlow(developerDone, reported, ctx())).toEqual({ kind: 'close', land: false })
  })
})

describe('decideFlow after a test verdict', () => {
  it('sends a failure back to the developer with its summary', () => {
    expect(decideFlow(testFail, task({ developerSession: 'dev-1' }), ctx())).toEqual({
      kind: 'back-to-developer',
      reason: 'Login broken.'
    })
  })

  it('does nothing on a failure when only a Tester worked (it retests itself)', () => {
    expect(decideFlow(testFail, task(), ctx())).toEqual({ kind: 'none' })
  })

  it('asks the reviewer after a pass when both a reviewer and a developer exist', () => {
    expect(decideFlow(testPass, task({ developerSession: 'dev-1' }), ctx({ reviewer: 'sa' }))).toEqual({
      kind: 'request-review'
    })
  })

  it('finishes a pass with no reviewer', () => {
    expect(decideFlow(testPass, task({ developerSession: 'dev-1' }), ctx())).toEqual({ kind: 'ask-report' })
  })

  it('finishes a test-only pass without asking the reviewer (no developer)', () => {
    const testOnly = task({ ticketId: 'ABC-1' })
    expect(decideFlow(testPass, testOnly, ctx({ reviewer: 'sa' }))).toEqual({ kind: 'ask-report' })
  })
})

describe('decideFlow after a review verdict', () => {
  it('sends changes back to the developer', () => {
    expect(decideFlow(reviewChanges, task({ developerSession: 'dev-1' }), ctx({ reviewer: 'sa' }))).toEqual({
      kind: 'back-to-developer',
      reason: 'Rename it.'
    })
  })

  it('does nothing on changes without a developer', () => {
    expect(decideFlow(reviewChanges, task(), ctx({ reviewer: 'sa' }))).toEqual({ kind: 'none' })
  })

  it('finishes on approve', () => {
    expect(decideFlow(reviewApprove, task({ developerSession: 'dev-1' }), ctx({ reviewer: 'sa' }))).toEqual({
      kind: 'ask-report'
    })
  })
})

describe('decideFlow close.land', () => {
  const landCtx = ctx({ autoLand: true, testBeforeDone: true, reviewer: 'sa' })
  const tested: OfficeTask = task({
    parentId: 'parent',
    developerSession: 'dev-1',
    test: { verdict: 'pass', summary: 'Pass.', at: 2 },
    review: { verdict: 'approve', summary: 'Ok.', at: 3, by: 'sa' }
  })

  it('lands a sub-task whose gates passed', () => {
    expect(decideFlow(reviewApprove, tested, landCtx)).toEqual({ kind: 'close', land: true })
  })

  it('does not land when autoLand is off', () => {
    expect(decideFlow(reviewApprove, tested, { ...landCtx, autoLand: false })).toEqual({ kind: 'close', land: false })
  })

  it('does not land while reviewBeforeLand is on', () => {
    expect(decideFlow(reviewApprove, tested, { ...landCtx, reviewBeforeLand: true })).toEqual({
      kind: 'close',
      land: false
    })
  })

  it('does not land a task without a developer', () => {
    const noDeveloper = task({ parentId: 'parent', test: tested.test, review: tested.review })
    expect(decideFlow(reviewApprove, noDeveloper, landCtx)).toEqual({ kind: 'close', land: false })
  })

  it('does not land twice', () => {
    const landed = task({ ...tested, landed: { at: 4, message: 'Merged.' } })
    expect(decideFlow(reviewApprove, landed, landCtx)).toEqual({ kind: 'close', land: false })
  })

  it('waits for a passing test when the task has none', () => {
    const untested = task({
      parentId: 'parent',
      developerSession: 'dev-1'
    })
    expect(decideFlow(reviewApprove, untested, landCtx)).toEqual({ kind: 'close', land: false })
  })

  it('accepts the test pass carried by this event', () => {
    const untested = task({ parentId: 'parent', developerSession: 'dev-1' })
    const testOnlyCtx = { ...landCtx, reviewer: '' as const }
    expect(decideFlow(testPass, untested, testOnlyCtx)).toEqual({ kind: 'close', land: true })
  })

  it('accepts the approval carried by this event', () => {
    const approvedNow = task({ parentId: 'parent', developerSession: 'dev-1', test: tested.test })
    expect(decideFlow(reviewApprove, approvedNow, landCtx)).toEqual({ kind: 'close', land: true })
  })

  it('ignores the gates that are switched off', () => {
    const simple = task({ developerSession: 'dev-1', parentId: 'parent' })
    const noGates = ctx({ autoLand: true })
    expect(decideFlow(developerDone, simple, noGates)).toEqual({ kind: 'close', land: true })
  })
})

describe('parentReadyForReport', () => {
  const parent = task({ id: 'p1', origin: 'user', status: 'in-progress' })
  const child = (id: string, status: 'done' | 'cancelled' | 'in-progress' | 'review', parentId = 'p1'): OfficeTask =>
    task({ id, parentId, status, origin: 'techlead' })

  it('is ready when every child is finished and one is done', () => {
    expect(parentReadyForReport(parent, [child('c1', 'done'), child('c2', 'cancelled')])).toBe(true)
  })

  it('is not ready while a child still runs', () => {
    expect(parentReadyForReport(parent, [child('c1', 'done'), child('c2', 'review')])).toBe(false)
  })

  it('is not ready when every child was cancelled', () => {
    expect(parentReadyForReport(parent, [child('c1', 'cancelled'), child('c2', 'cancelled')])).toBe(false)
  })

  it('is not ready without children of its own', () => {
    expect(parentReadyForReport(parent, [child('other', 'done', 'p2')])).toBe(false)
    expect(parentReadyForReport(parent, [])).toBe(false)
  })

  it('is not ready for a finished parent or one that already has a report', () => {
    const children = [child('c1', 'done')]
    expect(parentReadyForReport(task({ id: 'p1', status: 'done' }), children)).toBe(false)
    expect(parentReadyForReport(task({ id: 'p1', status: 'cancelled' }), children)).toBe(false)
    expect(
      parentReadyForReport(task({ id: 'p1', report: { summary: 'Done.', at: 2, read: false } }), children)
    ).toBe(false)
  })
})

// ---- D121: a route of the person's flow decides ----------------------------------------------------------------

function flowRoute(steps: readonly OfficeFlowStep[], id = 'feature'): OfficeFlowRoute {
  return { id, name: 'Feature', match: {}, steps }
}

const FEATURE_STEPS: readonly OfficeFlowStep[] = [
  { kind: 'advise', role: 'ba' },
  { kind: 'develop' },
  { kind: 'test' },
  { kind: 'review', role: 'sa' },
  { kind: 'approve', when: 'always', note: 'Ship it?' },
  { kind: 'land', landMode: 'pr' },
  { kind: 'report' }
]

const featureRoute = flowRoute(FEATURE_STEPS)
const personApproved: OfficeFlowEvent = { kind: 'person-approved', taskId: 't1', approved: true, text: 'Go.' }
const personRejected: OfficeFlowEvent = {
  kind: 'person-approved',
  taskId: 't1',
  approved: false,
  text: 'The header is wrong.'
}

describe('decideFlow with a route: developer done', () => {
  it('goes to the step after develop', () => {
    const working = task({ developerSession: 'dev-1', flowStep: 1 })
    expect(decideFlow(developerDone, working, ctx({ route: featureRoute }))).toEqual({
      kind: 'request-test',
      nextStep: 2
    })
  })

  it('treats a task with no flowStep as being on the develop step', () => {
    expect(decideFlow(developerDone, task({ developerSession: 'dev-1' }), ctx({ route: featureRoute }))).toEqual({
      kind: 'request-test',
      nextStep: 2
    })
  })

  it('finishes without landing after the last step', () => {
    const finishing = task({ developerSession: 'dev-1', flowStep: 6 })
    expect(decideFlow(developerDone, finishing, ctx({ route: featureRoute }))).toEqual({ kind: 'ask-report' })
    const subTask = task({ parentId: 'parent', flowStep: 6 })
    expect(decideFlow(developerDone, subTask, ctx({ route: featureRoute }))).toEqual({ kind: 'close', land: false })
  })

  it('lands when the route puts land directly after develop', () => {
    const route = flowRoute([{ kind: 'develop' }, { kind: 'land', landMode: 'merge' }, { kind: 'report' }])
    const working = task({ developerSession: 'dev-1', flowStep: 0 })
    expect(decideFlow(developerDone, working, ctx({ route }))).toEqual({
      kind: 'close',
      land: true,
      landMode: 'merge',
      nextStep: 1
    })
  })
})

describe('decideFlow with a route: test and review verdicts', () => {
  it('asks the route’s review after a pass, naming its role', () => {
    const tested = task({ developerSession: 'dev-1', flowStep: 2 })
    expect(decideFlow(testPass, tested, ctx({ route: featureRoute }))).toEqual({
      kind: 'request-review',
      role: 'sa',
      nextStep: 3
    })
  })

  it('sends a failure back to the develop step', () => {
    const tested = task({ developerSession: 'dev-1', flowStep: 2 })
    expect(decideFlow(testFail, tested, ctx({ route: featureRoute }))).toEqual({
      kind: 'back-to-developer',
      reason: 'Login broken.',
      nextStep: 1
    })
  })

  it('does nothing on a test failure with no developer (a test route)', () => {
    expect(decideFlow(testFail, task({ flowStep: 0 }), ctx({ route: flowRoute([{ kind: 'test' }]) }))).toEqual({
      kind: 'none'
    })
  })

  it('sends review changes back to the develop step', () => {
    const reviewed = task({ developerSession: 'dev-1', flowStep: 3 })
    expect(decideFlow(reviewChanges, reviewed, ctx({ route: featureRoute }))).toEqual({
      kind: 'back-to-developer',
      reason: 'Rename it.',
      nextStep: 1
    })
  })

  it('asks the person to approve after a review approval', () => {
    const reviewed = task({ developerSession: 'dev-1', flowStep: 3 })
    expect(decideFlow(reviewApprove, reviewed, ctx({ route: featureRoute }))).toEqual({
      kind: 'request-approval',
      note: 'Ship it?',
      nextStep: 4
    })
  })

  it('follows two reviews by different roles in order', () => {
    const twoReviews = flowRoute([
      { kind: 'develop' },
      { kind: 'review', role: 'sa' },
      { kind: 'review', role: 'dba' },
      { kind: 'approve', when: 'always' },
      { kind: 'report' }
    ])
    const afterFirst = task({ developerSession: 'dev-1', flowStep: 1 })
    expect(decideFlow(reviewApprove, afterFirst, ctx({ route: twoReviews }))).toEqual({
      kind: 'request-review',
      role: 'dba',
      nextStep: 2
    })
    const afterSecond = task({ developerSession: 'dev-1', flowStep: 2 })
    expect(decideFlow(reviewApprove, afterSecond, ctx({ route: twoReviews }))).toEqual({
      kind: 'request-approval',
      note: '',
      nextStep: 3
    })
  })
})

describe('decideFlow with a route: the person approves', () => {
  it('lands the route’s land step with the mode it names', () => {
    const approved = task({ developerSession: 'dev-1', flowStep: 4 })
    expect(decideFlow(personApproved, approved, ctx({ route: featureRoute }))).toEqual({
      kind: 'close',
      land: true,
      landMode: 'pr',
      nextStep: 5
    })
  })

  it('uses the workflow land mode when the step names none', () => {
    const route = flowRoute([
      { kind: 'develop' },
      { kind: 'approve', when: 'always' },
      { kind: 'land' },
      { kind: 'report' }
    ])
    const approved = task({ developerSession: 'dev-1', flowStep: 1 })
    expect(decideFlow(personApproved, approved, ctx({ route, landMode: 'merge' }))).toEqual({
      kind: 'close',
      land: true,
      landMode: 'merge',
      nextStep: 2
    })
  })

  it('lands even when autoLand is off (the route asked for it)', () => {
    const approved = task({ developerSession: 'dev-1', flowStep: 4 })
    expect(decideFlow(personApproved, approved, ctx({ route: featureRoute, autoLand: false }))).toMatchObject({
      land: true
    })
  })

  it('sends a rejection back to the develop step with the person’s words', () => {
    const approved = task({ developerSession: 'dev-1', flowStep: 4 })
    expect(decideFlow(personRejected, approved, ctx({ route: featureRoute }))).toEqual({
      kind: 'back-to-developer',
      reason: 'The header is wrong.',
      nextStep: 1
    })
  })

  it('does nothing on a rejection without a developer', () => {
    expect(decideFlow(personRejected, task({ flowStep: 4 }), ctx({ route: featureRoute }))).toEqual({
      kind: 'none'
    })
  })

  it('finishes at a report step without landing', () => {
    const route = flowRoute([
      { kind: 'develop' },
      { kind: 'approve', when: 'always' },
      { kind: 'report' }
    ])
    const approved = task({ developerSession: 'dev-1', flowStep: 1 })
    expect(decideFlow(personApproved, approved, ctx({ route }))).toEqual({ kind: 'ask-report' })
    const subTask = task({ parentId: 'parent', developerSession: 'dev-1', flowStep: 1 })
    expect(decideFlow(personApproved, subTask, ctx({ route }))).toEqual({ kind: 'close', land: false })
  })

  it('does nothing without a route', () => {
    expect(decideFlow(personApproved, task({ developerSession: 'dev-1' }), ctx())).toEqual({ kind: 'none' })
  })
})

// ---- D122: risk-gated approvals and a stale answer ----------------------------------------------------------------

describe('decideFlow with a route: D122 approve steps and stale answers', () => {
  const riskyShip = flowRoute([{ kind: 'develop' }, { kind: 'review', role: 'sa' }, { kind: 'approve' }, { kind: 'report' }])

  it('skips an approve step without when for a change known to be small', () => {
    const reviewed = task({ developerSession: 'dev-1', flowStep: 1 })
    expect(decideFlow(reviewApprove, reviewed, ctx({ route: riskyShip, risky: false }))).toEqual({
      kind: 'ask-report',
      note: 'Approve step skipped: not risky.'
    })
  })

  it('asks for a risky change and for an unknown one', () => {
    const reviewed = task({ developerSession: 'dev-1', flowStep: 1 })
    expect(decideFlow(reviewApprove, reviewed, ctx({ route: riskyShip, risky: true }))).toEqual({
      kind: 'request-approval',
      note: '',
      nextStep: 2
    })
    expect(decideFlow(reviewApprove, reviewed, ctx({ route: riskyShip }))).toEqual({
      kind: 'request-approval',
      note: '',
      nextStep: 2
    })
  })

  it('always asks when the step says when always, even for a small change', () => {
    const reviewed = task({ developerSession: 'dev-1', flowStep: 3 })
    expect(decideFlow(reviewApprove, reviewed, ctx({ route: featureRoute, risky: false }))).toEqual({
      kind: 'request-approval',
      note: 'Ship it?',
      nextStep: 4
    })
  })

  it('records an answer for another step or attempt as stale and moves nothing', () => {
    const approved = task({ developerSession: 'dev-1', flowStep: 4, attempt: 2 })
    expect(
      decideFlow(
        { kind: 'person-approved', taskId: 't1', approved: true, text: 'Go.', step: 3, attempt: 2 },
        approved,
        ctx({ route: featureRoute })
      )
    ).toEqual({ kind: 'stale-approval' })
    expect(
      decideFlow(
        { kind: 'person-approved', taskId: 't1', approved: true, text: 'Go.', step: 4, attempt: 1 },
        approved,
        ctx({ route: featureRoute })
      )
    ).toEqual({ kind: 'stale-approval' })
  })

  it('applies an answer that names the current step and attempt', () => {
    const approved = task({ developerSession: 'dev-1', flowStep: 4, attempt: 2 })
    expect(
      decideFlow(
        { kind: 'person-approved', taskId: 't1', approved: true, text: 'Go.', step: 4, attempt: 2 },
        approved,
        ctx({ route: featureRoute })
      )
    ).toEqual({ kind: 'close', land: true, landMode: 'pr', nextStep: 5 })
  })
})

describe('decideFlow with a route: test routes and guards', () => {
  const testOnlyRoute = flowRoute([{ kind: 'test' }, { kind: 'approve', when: 'always' }, { kind: 'report' }], 'qa')

  it('asks the person to approve after a test pass', () => {
    expect(decideFlow(testPass, task({ flowStep: 0 }), ctx({ route: testOnlyRoute }))).toEqual({
      kind: 'request-approval',
      note: '',
      nextStep: 1
    })
  })

  it('finishes at the report step of a test route', () => {
    expect(decideFlow(personApproved, task({ flowStep: 1 }), ctx({ route: testOnlyRoute }))).toEqual({
      kind: 'ask-report'
    })
  })

  it('does nothing when autoFlow is off or the task is not active', () => {
    const working = task({ developerSession: 'dev-1', flowStep: 1 })
    expect(decideFlow(developerDone, working, ctx({ route: featureRoute, autoFlow: false }))).toEqual({ kind: 'none' })
    expect(decideFlow(developerDone, task({ status: 'done', flowStep: 1 }), ctx({ route: featureRoute }))).toEqual({
      kind: 'none'
    })
    expect(
      decideFlow(developerDone, task({ paused: { reason: 'restart', at: 2 }, flowStep: 1 }), ctx({ route: featureRoute }))
    ).toEqual({ kind: 'none' })
  })
})
