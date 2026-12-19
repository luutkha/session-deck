// Office mode (D104, D105, D120): unit tests for the task card's context menu.

import { describe, expect, it } from 'vitest'
import {
  RELEASE_HOLD_CONFIRM,
  REVIEW_GATE_HINT,
  continueConfirmText,
  landConfirmText,
  taskMenuItems,
  taskMenuState
} from './menu'
import { makeTask } from './testHelpers'

describe('taskMenuState', () => {
  it('offers retry, nudge and cancel while a step can still run', () => {
    const state = taskMenuState(
      makeTask({ status: 'in-progress', lastStep: { label: 'Assignment to Ada', sessionId: 's-1', at: 1 } })
    )
    expect(state).toEqual({
      canRetry: true,
      canNudge: true,
      canReroute: false,
      canCancel: true,
      hasReport: false,
      canViewChanges: false,
      canLand: false,
      canReopen: false,
      canReleaseHold: false,
      canContinue: false,
      canStart: false,
      canMarkReviewed: false,
      canOpenPr: false,
      canViewPr: false
    })
  })

  it('cannot retry without a last step', () => {
    expect(taskMenuState(makeTask({ status: 'assigned' })).canRetry).toBe(false)
  })

  it('disables retry and nudge while a question holds the task', () => {
    const state = taskMenuState(
      makeTask({ status: 'pending-question', lastStep: { label: 'Step', sessionId: 's-1', at: 1 } })
    )
    expect(state).toEqual({
      canRetry: false,
      canNudge: false,
      canReroute: false,
      canCancel: true,
      hasReport: false,
      canViewChanges: false,
      canLand: false,
      canReopen: false,
      canReleaseHold: true,
      canContinue: false,
      canStart: false,
      canMarkReviewed: false,
      canOpenPr: false,
      canViewPr: false
    })
  })

  it('disables every action on done and cancelled tasks', () => {
    for (const status of ['done', 'cancelled'] as const) {
      const state = taskMenuState(
        makeTask({ status, lastStep: { label: 'Step', sessionId: 's-1', at: 1 }, report: { summary: '', at: 1, read: true } })
      )
      expect(state).toEqual({
        canRetry: false,
        canNudge: false,
        canReroute: false,
        canCancel: false,
        hasReport: true,
        canViewChanges: false,
        canLand: false,
        canReopen: status === 'cancelled',
        canReleaseHold: false,
        canContinue: false,
        canStart: false,
        canMarkReviewed: false,
        canOpenPr: false,
        canViewPr: false
      })
    }
  })

  it('reports a report without a last step', () => {
    const state = taskMenuState(makeTask({ status: 'review', report: { summary: '', at: 1, read: false } }))
    expect(state.hasReport).toBe(true)
    expect(state.canRetry).toBe(false)
    expect(state.canCancel).toBe(true)
  })

  it('D104: enables landing only for finished work with a worktree that was not merged yet', () => {
    expect(taskMenuState(makeTask({ status: 'review', worktreeId: 'wt-1' })).canLand).toBe(true)
    expect(taskMenuState(makeTask({ status: 'done', worktreeId: 'wt-1' })).canLand).toBe(true)
    expect(taskMenuState(makeTask({ status: 'in-progress', worktreeId: 'wt-1' })).canLand).toBe(false)
    expect(taskMenuState(makeTask({ status: 'review' })).canLand).toBe(false)
    expect(
      taskMenuState(
        makeTask({ status: 'review', worktreeId: 'wt-1', landed: { at: 1, message: 'Merged.' } })
      ).canLand
    ).toBe(false)
  })

  it('D104: View changes only needs a worktree; Reopen and Release hold follow the status', () => {
    expect(taskMenuState(makeTask({ status: 'planning', worktreeId: 'wt-1' })).canViewChanges).toBe(true)
    expect(taskMenuState(makeTask({ status: 'planning' })).canViewChanges).toBe(false)
    expect(taskMenuState(makeTask({ status: 'cancelled' })).canReopen).toBe(true)
    expect(taskMenuState(makeTask({ status: 'done' })).canReopen).toBe(false)
    expect(taskMenuState(makeTask({ status: 'pending-question' })).canReleaseHold).toBe(true)
    expect(taskMenuState(makeTask({ status: 'review' })).canReleaseHold).toBe(false)
  })

  it('D105: a paused task can continue, a backlog task can start', () => {
    expect(taskMenuState(makeTask({ status: 'in-progress', paused: { reason: 'quota', at: 1 } })).canContinue).toBe(
      true
    )
    expect(taskMenuState(makeTask({ status: 'backlog' })).canStart).toBe(true)
    expect(taskMenuState(makeTask({ status: 'planning' })).canStart).toBe(false)
    // Nothing runs on finished work, even if an old file kept a pause flag on it.
    for (const status of ['done', 'cancelled'] as const) {
      expect(taskMenuState(makeTask({ status, paused: { reason: 'restart', at: 1 } })).canContinue).toBe(false)
    }
  })

  it('D105: mark reviewed needs a worktree and no review yet', () => {
    expect(taskMenuState(makeTask({ status: 'review', worktreeId: 'wt-1' })).canMarkReviewed).toBe(true)
    expect(taskMenuState(makeTask({ status: 'review' })).canMarkReviewed).toBe(false)
    expect(
      taskMenuState(makeTask({ status: 'review', worktreeId: 'wt-1', reviewed: { at: 1 } })).canMarkReviewed
    ).toBe(false)
  })

  it('D105: the review gate holds Merge into base back until the changes are reviewed', () => {
    const unreviewed = makeTask({ status: 'review', worktreeId: 'wt-1' })
    expect(taskMenuState(unreviewed, { reviewBeforeLand: true }).canLand).toBe(false)
    expect(taskMenuState(unreviewed, { reviewBeforeLand: false }).canLand).toBe(true)
    expect(
      taskMenuState(
        makeTask({ status: 'review', worktreeId: 'wt-1', reviewed: { at: 1 } }),
        { reviewBeforeLand: true }
      ).canLand
    ).toBe(true)
  })
})

describe('taskMenuItems', () => {
  it('builds the base menu with retry, nudge, reroute, open, details, changes, land, reviewed, template and cancel', () => {
    const items = taskMenuItems(makeTask({ status: 'planning' }), 'lead')
    expect(items.map((item) => item.id)).toEqual([
      'retry',
      'nudge',
      'reroute',
      'open',
      'details',
      'changes',
      'land',
      'reviewed',
      'template',
      'cancel'
    ])
    expect(items.find((item) => item.id === 'open')?.enabled).toBe(true)
    expect(items.find((item) => item.id === 'reroute')?.enabled).toBe(false)
    expect(items.find((item) => item.id === 'reviewed')?.enabled).toBe(false)
    expect(items.find((item) => item.id === 'cancel')?.destructive).toBe(true)
  })

  it('enables reroute only when the task is stuck', () => {
    const stuck = taskMenuItems(
      makeTask({ status: 'planning', stuck: { role: 'sa', message: 'timed out', at: 1, count: 2 } }),
      'lead'
    )
    expect(stuck.find((item) => item.id === 'reroute')?.enabled).toBe(true)
  })

  it('disables open when the office has no owner session', () => {
    const items = taskMenuItems(makeTask({ status: 'planning' }), undefined)
    expect(items.find((item) => item.id === 'open')?.enabled).toBe(false)
  })

  it('adds View report, Merge into base, Reopen and Release hold only when they apply', () => {
    const task = makeTask({
      status: 'cancelled',
      report: { summary: 'Done', at: 1, read: false },
      worktreeId: 'wt-1',
      landed: { at: 2, message: 'Merged.' }
    })
    const ids = taskMenuItems(task, 'lead').map((item) => item.id)
    expect(ids).toContain('report')
    expect(ids).toContain('changes')
    expect(ids).toContain('land')
    expect(ids).toContain('reopen')
    expect(ids).not.toContain('release')
  })

  it('keeps Merge into base visible but disabled on work that cannot land', () => {
    const items = taskMenuItems(makeTask({ status: 'in-progress', worktreeId: 'wt-1' }), 'lead')
    expect(items.find((item) => item.id === 'land')?.enabled).toBe(false)
  })

  it('adds Release hold on a task on hold', () => {
    const items = taskMenuItems(makeTask({ status: 'pending-question' }), 'lead')
    expect(items.find((item) => item.id === 'release')).toMatchObject({ label: 'Release hold', enabled: true })
  })

  it('labels Retry with the last step', () => {
    const items = taskMenuItems(
      makeTask({ status: 'in-progress', lastStep: { label: 'Assignment to Ada', sessionId: 's-1', at: 1 } }),
      'lead'
    )
    expect(items.find((item) => item.id === 'retry')?.label).toBe('Retry: Assignment to Ada')
  })

  it('D105: adds Continue only while paused and Start only in the backlog', () => {
    const paused = taskMenuItems(
      makeTask({ status: 'in-progress', paused: { reason: 'budget', at: 1 } }),
      'lead'
    )
    expect(paused.find((item) => item.id === 'continue')).toMatchObject({ label: 'Continue', enabled: true })
    expect(paused.some((item) => item.id === 'start')).toBe(false)

    const backlog = taskMenuItems(makeTask({ status: 'backlog' }), 'lead')
    expect(backlog.find((item) => item.id === 'start')).toMatchObject({ label: 'Start task', enabled: true })
    expect(backlog.some((item) => item.id === 'continue')).toBe(false)

    expect(taskMenuItems(makeTask({ status: 'planning' }), 'lead').some((item) => item.id === 'continue')).toBe(
      false
    )
  })

  it('D105: offers Mark changes reviewed once a worktree exists and the review is missing', () => {
    const unreviewed = taskMenuItems(makeTask({ status: 'review', worktreeId: 'wt-1' }), 'lead')
    expect(unreviewed.find((item) => item.id === 'reviewed')).toMatchObject({
      label: 'Mark changes reviewed',
      enabled: true
    })
    const reviewed = taskMenuItems(
      makeTask({ status: 'review', worktreeId: 'wt-1', reviewed: { at: 1 } }),
      'lead'
    )
    expect(reviewed.find((item) => item.id === 'reviewed')).toMatchObject({ enabled: false })
    expect(taskMenuItems(makeTask({ status: 'planning' }), 'lead').find((item) => item.id === 'reviewed'))
      .toMatchObject({ enabled: false })
  })

  it('D105: disables Merge into base behind the review gate with its hint', () => {
    const task = makeTask({ status: 'review', worktreeId: 'wt-1' })
    const gated = taskMenuItems(task, 'lead', { reviewBeforeLand: true })
    expect(gated.find((item) => item.id === 'land')).toMatchObject({
      enabled: false,
      hint: REVIEW_GATE_HINT
    })
    expect(gated.find((item) => item.id === 'land')?.hint).toBe('Mark the changes reviewed first')
    const free = taskMenuItems(task, 'lead', { reviewBeforeLand: false })
    expect(free.find((item) => item.id === 'land')).toMatchObject({ enabled: true })
    expect(free.find((item) => item.id === 'land')?.hint).toBeUndefined()
  })

  it('D105: always offers Save as template', () => {
    expect(
      taskMenuItems(makeTask({ status: 'done' }), 'lead').find((item) => item.id === 'template')
    ).toMatchObject({ label: 'Save as template', enabled: true })
  })
})

describe('landConfirmText', () => {
  const task = makeTask({ id: 'land-me', title: 'Add dark mode' })

  it('D104: the release confirm says the questions are withdrawn', () => {
    expect(RELEASE_HOLD_CONFIRM).toContain('withdrawn')
    expect(RELEASE_HOLD_CONFIRM).toContain('Tech Lead decides')
  })

  it('names the task and what landing does', () => {
    const text = landConfirmText(task, false)
    expect(text).toContain('"Add dark mode"')
    expect(text).toContain('base branch')
  })

  it('mentions a failing test only while the gate is on', () => {
    const failing = makeTask({ id: 'f', test: { verdict: 'fail', summary: 'Two tests fail.', at: 1 } })
    expect(landConfirmText(failing, false)).not.toContain('test gate')
    expect(landConfirmText(failing, true)).toContain('test gate')
    const passing = makeTask({ id: 'p', test: { verdict: 'pass', summary: 'All good.', at: 1 } })
    expect(landConfirmText(passing, true)).not.toContain('test gate')
    expect(landConfirmText(makeTask({ id: 'none' }), true)).toContain('test gate')
  })
})

describe('continueConfirmText', () => {
  const task = makeTask({ id: 'resume-me', title: 'Add dark mode' })

  it('names the task and says the last step is sent again', () => {
    const text = continueConfirmText({ ...task, paused: { reason: 'restart', at: 1 } })
    expect(text).toContain('"Add dark mode"')
    expect(text).toContain('last step is sent again')
    expect(text).not.toContain('budget')
  })

  it('D105: a budget pause says Continue raises the budget', () => {
    const text = continueConfirmText({ ...task, paused: { reason: 'budget', at: 1 } })
    expect(text).toContain("Continue raises this task's budget by one more per-task budget.")
  })
})

describe('D120: task menu PR actions', () => {
  it('offers Open PR on a finished branch with no PR and no landing', () => {
    const task = makeTask({ status: 'done', worktreeId: 'wt-1' })
    expect(taskMenuItems(task, 'lead').find((item) => item.id === 'open-pr')).toMatchObject({
      label: 'Open PR',
      enabled: true
    })
  })

  it('offers View PR when a PR exists, and no Open PR then', () => {
    const task = makeTask({
      status: 'done',
      worktreeId: 'wt-1',
      pr: { url: 'u', number: 3, state: 'open', checks: 'none', checkedAt: 1 }
    })
    const items = taskMenuItems(task, 'lead')
    expect(items.find((item) => item.id === 'view-pr')?.enabled).toBe(true)
    expect(items.some((item) => item.id === 'open-pr')).toBe(false)
  })

  it('offers neither on an unfinished task or a landed one', () => {
    expect(taskMenuItems(makeTask({ status: 'in-progress', worktreeId: 'wt-1' }), 'lead').some((item) => item.id === 'open-pr')).toBe(false)
    expect(
      taskMenuItems(
        makeTask({ status: 'done', worktreeId: 'wt-1', landed: { at: 1, message: 'Merged.' } }),
        'lead'
      ).some((item) => item.id === 'open-pr')
    ).toBe(false)
  })
})
