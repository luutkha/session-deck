import { describe, expect, it } from 'vitest'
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
