// Office task rules: the Tech Lead patch of one task, its status and its timeline (D101-D106).
// A finished task cannot change status and only a cancelled one reopens, to a status that can work.

import { describe, expect, it } from 'vitest'
import type { OfficeTaskStatus } from '../../../shared/officeTypes'
import { patchTask } from './patchTask'
import { TASK_EVENTS_MAX, TASK_NOTE_MAX, TASK_NOTES_MAX } from './limits'
import { task } from './testHelpers'

describe('patchTask', () => {
  it('sets status, developer and appends a note with the new time', () => {
    const original = task()
    const { list, task: patched } = patchTask(
      [original],
      't1',
      { status: 'assigned', developerSession: '  dev-1  ', note: '  picked up  ' },
      42
    )

    expect(patched).toEqual({
      ...original,
      status: 'assigned',
      developerSession: 'dev-1',
      notes: ['picked up'],
      updatedAt: 42,
      events: [
        { at: 42, text: 'Status: planning → assigned' },
        { at: 42, text: 'picked up' }
      ]
    })
    expect(list).toEqual([patched])
    expect(original).toEqual(task())
  })

  it('keeps only the newest notes, truncating each one', () => {
    const notes = Array.from({ length: TASK_NOTES_MAX }, (_, index) => `note ${index}`)
    const { task: patched } = patchTask(
      [task({ notes })],
      't1',
      { note: `  ${'n'.repeat(TASK_NOTE_MAX + 10)}  ` },
      2
    )
    expect(patched.notes).toHaveLength(TASK_NOTES_MAX)
    expect(patched.notes[0]).toBe('note 1')
    expect(patched.notes[patched.notes.length - 1]).toHaveLength(TASK_NOTE_MAX)
  })

  it('ignores an empty note but still records the update', () => {
    const { task: patched } = patchTask([task({ notes: ['first'] })], 't1', { note: '   ' }, 7)
    expect(patched.notes).toEqual(['first'])
    expect(patched.updatedAt).toBe(7)
  })

  it('clears the developer session with a blank value and can set one alone', () => {
    const assigned = task({ developerSession: 'dev-1' })
    expect(patchTask([assigned], 't1', { developerSession: '   ' }, 2).task.developerSession).toBeUndefined()
    expect(patchTask([task()], 't1', { developerSession: 'dev-2' }, 2).task.developerSession).toBe('dev-2')
  })

  it('throws a plain error for an unknown id', () => {
    expect(() => patchTask([task()], 'nope', { note: 'why?' }, 0)).toThrow('No task with id nope')
  })

  it('validates the status', () => {
    const invalid = 'blocked' as unknown as OfficeTaskStatus
    expect(() => patchTask([task()], 't1', { status: invalid }, 0)).toThrow('Unknown task status blocked')
  })

  it('never reopens a finished task, but accepts the same status and a note', () => {
    const done = task({ id: 't1', status: 'done' })
    const cancelled = task({ id: 't2', status: 'cancelled' })
    const list = [done, cancelled]

    expect(() => patchTask(list, 't1', { status: 'planning' }, 2)).toThrow('cannot be reopened')
    expect(() => patchTask(list, 't2', { status: 'done' }, 2)).toThrow('cannot be reopened')

    const { task: stillDone } = patchTask(list, 't1', { status: 'done', note: ' shipped ' }, 3)
    expect(stillDone).toMatchObject({ status: 'done', notes: ['shipped'], updatedAt: 3 })
  })

  it('remembers the status a task was held from when it goes on hold', () => {
    const { task: held } = patchTask([task({ status: 'in-progress' })], 't1', { status: 'pending-question' }, 2)
    expect(held).toMatchObject({ status: 'pending-question', heldFrom: 'in-progress', updatedAt: 2 })

    const { task: explicit } = patchTask(
      [task({ status: 'in-progress' })],
      't1',
      { status: 'pending-question', heldFrom: 'assigned' },
      2
    )
    expect(explicit.heldFrom).toBe('assigned')

    const { task: kept } = patchTask(
      [task({ status: 'pending-question', heldFrom: 'review' })],
      't1',
      { status: 'pending-question' },
      3
    )
    expect(kept.heldFrom).toBe('review')

    const { task: restored } = patchTask(
      [task({ status: 'pending-question', heldFrom: 'review' })],
      't1',
      { status: 'review', heldFrom: null },
      3
    )
    expect(restored.status).toBe('review')
    expect(restored.heldFrom).toBeUndefined()
  })

  it('rejects an invalid hold status', () => {
    expect(() => patchTask([task()], 't1', { heldFrom: 'pending-question' }, 2)).toThrow('hold')
    expect(() => patchTask([task()], 't1', { heldFrom: 'blocked' as unknown as OfficeTaskStatus }, 2)).toThrow('hold')
  })

  it('records a last step and a report, and replaces or clears the repo', () => {
    const step = { sessionId: ' dev-1 ', label: ' Brief ', prompt: ' do it ', at: 5 }
    const { task: withStep } = patchTask([task({ origin: 'techlead', parentId: 't0' })], 't1', { lastStep: step }, 6)
    expect(withStep.lastStep).toEqual({ sessionId: 'dev-1', label: 'Brief', prompt: ' do it ', at: 5 })
    expect(withStep).toMatchObject({ origin: 'techlead', parentId: 't0' })
    expect(withStep.repoId).toBeUndefined()

    const { task: withReport } = patchTask(
      [withStep],
      't1',
      { report: { summary: ' done ', at: 7, read: false }, repoId: ' repo-1 ' },
      8
    )
    expect(withReport.report).toEqual({ summary: 'done', at: 7, read: false })
    expect(withReport.repoId).toBe('repo-1')
    expect(withReport.lastStep).toEqual(withStep.lastStep)

    expect(patchTask([withReport], 't1', { repoId: '   ' }, 9).task.repoId).toBeUndefined()
  })

  it('D106: a repoId patch changes the shown repo and leaves the repos the task spans alone', () => {
    const multi = task({ repoId: 'r1', repoIds: ['r1', 'r2'] })
    const { task: patched } = patchTask([multi], 't1', { repoId: '  r3  ' }, 2)
    expect(patched.repoId).toBe('r3')
    expect(patched.repoIds).toEqual(['r1', 'r2'])
  })

  it('throws for a broken step or report and keeps the task unchanged', () => {
    const list = [task()]
    expect(() =>
      patchTask(list, 't1', { lastStep: { sessionId: ' ', label: 'x', prompt: 'y', at: 1 } }, 2)
    ).toThrow('step')
    expect(() => patchTask(list, 't1', { report: { summary: '   ', at: 1, read: false } }, 2)).toThrow('report')
    expect(list).toEqual([task()])
  })

  it('appends a consulted adviser once, in order, and replaces the Tester verdict', () => {
    const { task: ba } = patchTask([task()], 't1', { consulted: 'ba' }, 2)
    expect(ba.consulted).toEqual(['ba'])

    const { task: again } = patchTask([ba], 't1', { consulted: 'ba' }, 3)
    expect(again.consulted).toEqual(['ba'])

    const { task: both } = patchTask([again], 't1', { consulted: 'tester' }, 4)
    expect(both.consulted).toEqual(['ba', 'tester'])

    const passed = patchTask([both], 't1', { test: { verdict: 'pass', summary: '  all green  ', at: 5 } }, 6).task
    expect(passed.test).toEqual({ verdict: 'pass', summary: 'all green', at: 5 })

    const failed = patchTask([passed], 't1', { test: { verdict: 'fail', summary: '  two red  ', at: 7 } }, 8).task
    expect(failed.test).toEqual({ verdict: 'fail', summary: 'two red', at: 7 })
    expect(failed.consulted).toEqual(['ba', 'tester'])
  })

  it('rejects an unknown consulted role or a broken test result', () => {
    const list = [task()]
    expect(() => patchTask(list, 't1', { consulted: 'developer' as never }, 2)).toThrow('adviser')
    expect(() =>
      patchTask(list, 't1', { test: { verdict: 'maybe', summary: 'x', at: 1 } as never }, 2)
    ).toThrow('test result')
    expect(list).toEqual([task()])
  })

  it('D104: adds a timeline line for each status change and each note, capped to the newest', () => {
    const created = task({ events: [{ at: 1, text: 'Created' }] })
    const { task: moved } = patchTask([created], 't1', { status: 'assigned', note: '  picked up  ' }, 2)
    expect(moved.events).toEqual([
      { at: 1, text: 'Created' },
      { at: 2, text: 'Status: planning → assigned' },
      { at: 2, text: 'picked up' }
    ])

    const { task: same } = patchTask([moved], 't1', { status: 'assigned' }, 3)
    expect(same.events).toHaveLength(3)

    const events = Array.from({ length: TASK_EVENTS_MAX }, (_, index) => ({ at: index, text: `event ${index}` }))
    const { task: capped } = patchTask([task({ events })], 't1', { note: 'latest' }, 500)
    expect(capped.events).toHaveLength(TASK_EVENTS_MAX)
    expect(capped.events?.[0]).toEqual({ at: 1, text: 'event 1' })
    expect(capped.events?.[TASK_EVENTS_MAX - 1]).toEqual({ at: 500, text: 'latest' })
  })

  it('D104: sets and validates the plan and the landing record', () => {
    const { task: planned } = patchTask([task()], 't1', { plan: { text: '  Step 1  ', at: 4, status: 'waiting' } }, 5)
    expect(planned.plan).toEqual({ text: 'Step 1', at: 4, status: 'waiting' })

    const { task: landed } = patchTask([planned], 't1', { landed: { at: 6, message: ' Merged. ' } }, 7)
    expect(landed.landed).toEqual({ at: 6, message: 'Merged.' })
    expect(landed.plan).toEqual(planned.plan)

    const list = [task()]
    expect(() => patchTask(list, 't1', { plan: { text: '   ', at: 1, status: 'waiting' } }, 2)).toThrow('plan')
    expect(() => patchTask(list, 't1', { landed: { at: 1, message: '' } }, 2)).toThrow('landing')
    expect(list).toEqual([task()])
  })

  it('D104: reopens a cancelled task to an active status, and never a done one', () => {
    const cancelled = task({ status: 'cancelled', events: [{ at: 1, text: 'Status: planning → cancelled' }] })
    const { task: reopened } = patchTask([cancelled], 't1', { status: 'planning', reopen: true }, 9)
    expect(reopened.status).toBe('planning')
    expect(reopened.events?.slice(-1)).toEqual([{ at: 9, text: 'Reopened: cancelled → planning' }])

    const done = task({ id: 't2', status: 'done' })
    expect(() => patchTask([done], 't2', { status: 'planning', reopen: true }, 2)).toThrow('cannot be reopened')
    expect(() => patchTask([task()], 't1', { status: 'planning', reopen: true }, 2)).toThrow('cancelled')
    expect(() => patchTask([cancelled], 't1', { reopen: true }, 2)).toThrow('needs the status')
    expect(() => patchTask([cancelled], 't1', { status: 'pending-question', reopen: true }, 2)).toThrow('reopened as')
    expect(() => patchTask([cancelled], 't1', { status: 'done', reopen: true }, 2)).toThrow('reopened as')
  })

  it('D105: a backlog task starts (planning) or is cancelled, and nothing moves into the backlog', () => {
    const saved = task({ status: 'backlog' })
    const { task: started } = patchTask([saved], 't1', { status: 'planning' }, 2)
    expect(started.status).toBe('planning')
    expect(started.events).toEqual([{ at: 2, text: 'Status: backlog → planning' }])
    expect(patchTask([saved], 't1', { status: 'cancelled' }, 2).task.status).toBe('cancelled')

    for (const status of ['assigned', 'in-progress', 'pending-question', 'review', 'done'] as const) {
      expect(() => patchTask([saved], 't1', { status }, 2)).toThrow('backlog')
    }
    // Only a new task starts in the backlog; an active, finished or reopened one never goes back into it.
    for (const from of ['planning', 'assigned', 'in-progress', 'done', 'cancelled'] as const) {
      expect(() => patchTask([task({ status: from })], 't1', { status: 'backlog' }, 2)).toThrow('backlog')
    }
    expect(() => patchTask([task({ status: 'cancelled' })], 't1', { status: 'backlog', reopen: true }, 2)).toThrow('backlog')
  })

  it('D105: sets and clears the pause with timeline lines, and a finished task is never paused', () => {
    const paused = patchTask([task()], 't1', { paused: { reason: 'restart', at: 5 } }, 6).task
    expect(paused.paused).toEqual({ reason: 'restart', at: 5 })
    expect(paused.events).toEqual([{ at: 6, text: 'Paused: restart' }])

    const resumed = patchTask([paused], 't1', { paused: null }, 7).task
    expect(resumed.paused).toBeUndefined()
    expect(resumed.events?.slice(-1)).toEqual([{ at: 7, text: 'Resumed' }])

    // Clearing a pause the task never had writes no line.
    expect(patchTask([task()], 't1', { paused: null }, 7).task.events).toBeUndefined()

    // A budget pause reads the same way.
    const budget = patchTask([task()], 't1', { paused: { reason: 'budget', at: 5 } }, 6).task
    expect(budget.events).toEqual([{ at: 6, text: 'Paused: budget' }])

    // Done and cancelled end a pause on their own: nothing would ever continue it.
    for (const status of ['done', 'cancelled'] as const) {
      const finished = patchTask([paused], 't1', { status }, 8).task
      expect(finished.paused).toBeUndefined()
      expect(finished.events?.slice(-1)).toEqual([{ at: 8, text: `Status: planning → ${status}` }])
    }

    expect(() => patchTask([task()], 't1', { paused: { reason: 'sleep', at: 1 } as never }, 2)).toThrow('pause')
    expect(() => patchTask([task()], 't1', { paused: { reason: 'quota', at: Number.NaN } as never }, 2)).toThrow('pause')
  })

  it('D105: patches the priority, the review mark and the task’s own spend cap, refusing broken values', () => {
    const patched = patchTask([task()], 't1', { priority: 0, reviewed: { at: 3 }, budgetUsd: 0 }, 4).task
    expect(patched).toMatchObject({ priority: 0, reviewed: { at: 3 }, budgetUsd: 0 })

    const kept = patchTask([patched], 't1', { budgetUsd: 2.25 }, 5).task
    expect(kept).toMatchObject({ priority: 0, reviewed: { at: 3 }, budgetUsd: 2.25 })

    const list = [task()]
    for (const priority of [4, -1, 1.5, Number.NaN]) {
      expect(() => patchTask(list, 't1', { priority: priority as never }, 2)).toThrow('priority')
    }
    expect(() => patchTask(list, 't1', { reviewed: { at: Number.NaN } as never }, 2)).toThrow('review')
    for (const budgetUsd of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => patchTask(list, 't1', { budgetUsd }, 2)).toThrow('budget')
    }
    expect(list).toEqual([task()])
  })

  it('D105: keeps testStale only as true, clears it with false, and a new verdict clears it', () => {
    const stale = patchTask(
      [task({ test: { verdict: 'pass', summary: 'ok', at: 1 }, testStale: true })],
      't1',
      { note: 'another branch landed' },
      2
    ).task
    expect(stale.testStale).toBe(true)

    expect(patchTask([stale], 't1', { testStale: false }, 3).task.testStale).toBeUndefined()
    expect(patchTask([task()], 't1', { testStale: false }, 3).task.testStale).toBeUndefined()
    expect(
      patchTask([stale], 't1', { test: { verdict: 'fail', summary: 'red now', at: 4 } }, 5).task.testStale
    ).toBeUndefined()
  })
})

