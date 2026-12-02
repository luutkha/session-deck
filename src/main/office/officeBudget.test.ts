import { describe, expect, it } from 'vitest'
import type { OfficeBudgetSettings } from '../../shared/officeTypes'
import type { TimelineTurn } from '../../shared/types'
import type { OfficeTask } from './officeContract'
import { budgetBreaches, budgetWarn, daySpend, localDayStart, taskSpend, type TurnsOf } from './officeBudget'

function task(extra: Partial<OfficeTask> = {}): OfficeTask {
  return {
    id: 't1',
    title: 'Task',
    description: '',
    status: 'in-progress',
    notes: [],
    createdAt: 100,
    updatedAt: 200,
    origin: 'user',
    ...extra
  }
}

function turn(sessionId: string, startedAt: number, costUsd: number | null): TimelineTurn {
  return {
    id: `${sessionId}-${startedAt}`,
    sessionId,
    prompt: '',
    startedAt,
    endedAt: startedAt + 1,
    end: 'finished',
    costUsd,
    neededYou: false
  }
}

function turnsOf(list: readonly TimelineTurn[]): TurnsOf {
  return (sessionId) => list.filter((entry) => entry.sessionId === sessionId)
}

const NO_CAP: OfficeBudgetSettings = { perTaskUsd: 0, perDayUsd: 0 }

describe('taskSpend', () => {
  it('sums the turns of the task’s own developer inside [createdAt, updatedAt] when done', () => {
    const turns = [turn('dev-a', 99, 5), turn('dev-a', 100, 1), turn('dev-a', 200, 0.5), turn('dev-a', 201, 9), turn('dev-a', 150, null)]
    const done = task({ status: 'done', developerSession: 'dev-a' })
    expect(taskSpend(done, [done], turnsOf(turns), 1000)).toBeCloseTo(1.5)
  })

  it('uses now for an active task', () => {
    const turns = [turn('dev-a', 400, 2)]
    const active = task({ developerSession: 'dev-a', updatedAt: 999 })
    expect(taskSpend(active, [active], turnsOf(turns), 500)).toBe(2)
  })

  it('adds a user task’s sub-tasks’ developers, each session once', () => {
    const parent = task({ id: 'u1', developerSession: 'dev-a' })
    const child = task({ id: 's1', origin: 'techlead', parentId: 'u1', developerSession: 'dev-b' })
    const same = task({ id: 's2', origin: 'techlead', parentId: 'u1', developerSession: 'dev-a' })
    const turns = [turn('dev-a', 150, 1), turn('dev-b', 150, 2)]
    expect(taskSpend(parent, [parent, child, same], turnsOf(turns), 300)).toBe(3)
  })

  it('adds the Tester session of the task, which is ticket-bound (D119)', () => {
    const tested = task({ developerSession: 'dev-a', testerSession: 'qa-a' })
    // An adviser turn is shared and never counted.
    const turns = [turn('dev-a', 150, 1), turn('qa-a', 160, 2), turn('ba-1', 150, 9)]
    expect(taskSpend(tested, [tested], turnsOf(turns), 300)).toBe(3)
  })

  it("adds a user task's sub-tasks' Tester sessions too, deduplicated", () => {
    const parent = task({ id: 'u1', testerSession: 'qa-a' })
    const child = task({ id: 's1', origin: 'techlead', parentId: 'u1', developerSession: 'dev-b', testerSession: 'qa-b' })
    const same = task({ id: 's2', origin: 'techlead', parentId: 'u1', testerSession: 'qa-a' })
    const turns = [turn('qa-a', 150, 1), turn('qa-b', 150, 2), turn('dev-b', 150, 4)]
    expect(taskSpend(parent, [parent, child, same], turnsOf(turns), 300)).toBe(7)
  })

  it('does not count sub-tasks for a Tech Lead task', () => {
    const parent = task({ id: 's1', origin: 'techlead', developerSession: 'dev-a' })
    const child = task({ id: 's2', origin: 'techlead', parentId: 's1', developerSession: 'dev-b' })
    const turns = [turn('dev-a', 150, 1), turn('dev-b', 150, 2)]
    expect(taskSpend(parent, [parent, child], turnsOf(turns), 300)).toBe(1)
  })

  it('is undefined when no developer or no turn has a known cost', () => {
    const nobody = task()
    expect(taskSpend(nobody, [nobody], turnsOf([]), 300)).toBeUndefined()
    const unknown = task({ developerSession: 'dev-a' })
    expect(taskSpend(unknown, [unknown], turnsOf([turn('dev-a', 150, null)]), 300)).toBeUndefined()
  })

  it('D120: adds an adviser’s turns inside its window for the task, and nothing outside it', () => {
    const advised = task({ developerSession: 'dev-a' })
    const turns = [
      turn('dev-a', 150, 1),
      turn('ba-1', 99, 5),
      turn('ba-1', 110, 0.25),
      turn('ba-1', 120, 0.5),
      turn('ba-1', 200, 9)
    ]
    expect(
      taskSpend(advised, [advised], turnsOf(turns), 300, [{ sessionId: 'ba-1', from: 100, to: 150 }])
    ).toBeCloseTo(1.75)
    // Ends are included.
    expect(taskSpend(advised, [advised], turnsOf(turns), 300, [{ sessionId: 'ba-1', from: 120, to: 120 }])).toBeCloseTo(1.5)
  })

  it('D120: never double-counts a turn already counted as developer/Tester, or across two windows', () => {
    const tested = task({ developerSession: 'dev-a', testerSession: 'qa-a' })
    const turns = [turn('dev-a', 150, 1), turn('qa-a', 150, 2), turn('ba-1', 150, 4), turn('sa-1', 150, 8)]
    expect(
      taskSpend(tested, [tested], turnsOf(turns), 300, [
        // A developer/Tester session's window adds nothing: those turns are already counted.
        { sessionId: 'dev-a', from: 100, to: 200 },
        { sessionId: 'qa-a', from: 100, to: 200 },
        { sessionId: 'ba-1', from: 100, to: 160 },
        { sessionId: 'ba-1', from: 140, to: 170 }
      ])
    ).toBe(7)
    // An adviser window with no cost known leaves the total undefined when nothing else is known.
    const nobody = task()
    expect(
      taskSpend(nobody, [nobody], turnsOf([turn('ba-1', 150, null)]), 300, [{ sessionId: 'ba-1', from: 100, to: 200 }])
    ).toBeUndefined()
  })
})

describe('daySpend', () => {
  it('sums every developer session of every task, once, inside the day', () => {
    const tasks = [
      task({ id: 't1', developerSession: 'dev-a' }),
      task({ id: 't2', developerSession: 'dev-b' }),
      task({ id: 't3', origin: 'techlead', parentId: 't1', developerSession: 'dev-a' }),
      task({ id: 't4', status: 'done' })
    ]
    const turns = [
      turn('dev-a', 50, 9),
      turn('dev-a', 100, 1),
      turn('dev-b', 120, 2),
      turn('dev-b', 300, 8)
    ]
    expect(daySpend(tasks, turnsOf(turns), 100, 200)).toBe(3)
  })

  it('counts Tester sessions of finished and active tasks, once each (D119)', () => {
    const tasks = [
      task({ id: 't1', developerSession: 'dev-a', testerSession: 'qa-a' }),
      task({ id: 't2', status: 'done', testerSession: 'qa-a' }),
      task({ id: 't3', status: 'done', testerSession: 'qa-b' })
    ]
    const turns = [turn('dev-a', 100, 1), turn('qa-a', 110, 2), turn('qa-b', 120, 4), turn('qa-b', 300, 8)]
    expect(daySpend(tasks, turnsOf(turns), 100, 200)).toBe(7)
  })

  it('D120: adds the adviser sessions of the day, once each', () => {
    const tasks = [task({ id: 't1', developerSession: 'dev-a' }), task({ id: 't2', status: 'done' })]
    const turns = [
      turn('dev-a', 100, 1),
      turn('ba-1', 110, 2),
      turn('ba-1', 300, 8),
      turn('sa-1', 120, 4),
      // A developer session named as an adviser must not count twice.
      turn('dev-a', 130, 3)
    ]
    expect(daySpend(tasks, turnsOf(turns), 100, 200, ['ba-1', 'sa-1', 'dev-a'])).toBe(10)
  })
})

describe('budgetBreaches', () => {
  it('reports a task at or over its own cap with the spend and the cap', () => {
    const over = task({ id: 't1', developerSession: 'dev-a', budgetUsd: 1 })
    const turns = [turn('dev-a', 150, 1.25)]
    expect(
      budgetBreaches({
        tasks: [over],
        budget: { perTaskUsd: 0, perDayUsd: 0 },
        turnsOf: turnsOf(turns),
        now: 300,
        dayStart: 0
      })
    ).toEqual([{ taskId: 't1', reason: 'task', spent: 1.25, cap: 1 }])
  })

  it('treats 0 as no cap and falls back to the settings cap', () => {
    const noCap = task({ id: 't1', developerSession: 'dev-a' })
    const defaultCap = task({ id: 't2', developerSession: 'dev-b' })
    const ownHigherCap = task({ id: 't3', developerSession: 'dev-c', budgetUsd: 10 })
    const turns = [turn('dev-a', 150, 50), turn('dev-b', 150, 2), turn('dev-c', 150, 2)]
    const tasks = [noCap, defaultCap, ownHigherCap]
    expect(
      budgetBreaches({ tasks, budget: NO_CAP, turnsOf: turnsOf(turns), now: 300, dayStart: 0 })
    ).toEqual([])
    expect(
      budgetBreaches({
        tasks,
        budget: { perTaskUsd: 1, perDayUsd: 0 },
        turnsOf: turnsOf(turns),
        now: 300,
        dayStart: 0
      }).map((breach) => breach.taskId)
    ).toEqual(['t1', 't2'])
  })

  it('skips paused tasks, sub-tasks and non-active statuses', () => {
    const paused = task({ id: 'paused', developerSession: 'dev-a', paused: { reason: 'budget', at: 1 }, budgetUsd: 1 })
    const child = task({ id: 'child', parentId: 'p', origin: 'techlead', developerSession: 'dev-b', budgetUsd: 1 })
    const backlog = task({ id: 'backlog', status: 'backlog', developerSession: 'dev-c', budgetUsd: 1 })
    const done = task({ id: 'done', status: 'done', developerSession: 'dev-d', budgetUsd: 1 })
    const turns = [turn('dev-a', 150, 5), turn('dev-b', 150, 5), turn('dev-c', 150, 5), turn('dev-d', 150, 5)]
    expect(
      budgetBreaches({
        tasks: [paused, child, backlog, done],
        budget: NO_CAP,
        turnsOf: turnsOf(turns),
        now: 300,
        dayStart: 0
      })
    ).toEqual([])
  })

  it('counts a sub-task’s spend toward its parent', () => {
    const parent = task({ id: 'u1', developerSession: 'dev-a', budgetUsd: 2 })
    const child = task({ id: 's1', origin: 'techlead', parentId: 'u1', developerSession: 'dev-b' })
    const turns = [turn('dev-a', 150, 0.5), turn('dev-b', 150, 1.5)]
    expect(
      budgetBreaches({
        tasks: [parent, child],
        budget: NO_CAP,
        turnsOf: turnsOf(turns),
        now: 300,
        dayStart: 0
      })
    ).toEqual([{ taskId: 'u1', reason: 'task', spent: 2, cap: 2 }])
  })

  it('charges the day cap to every active root task with a developer, and lets the task cap win', () => {
    const ownCap = task({ id: 't1', developerSession: 'dev-a', budgetUsd: 0.5 })
    const plain = task({ id: 't2', developerSession: 'dev-b' })
    const noDeveloper = task({ id: 't3', status: 'planning' })
    const turns = [turn('dev-a', 150, 1), turn('dev-b', 150, 4)]
    const breaches = budgetBreaches({
      tasks: [ownCap, plain, noDeveloper],
      budget: { perTaskUsd: 0, perDayUsd: 5 },
      turnsOf: turnsOf(turns),
      now: 300,
      dayStart: 100
    })
    expect(breaches).toEqual([
      { taskId: 't1', reason: 'task', spent: 1, cap: 0.5 },
      { taskId: 't2', reason: 'day', spent: 5, cap: 5 }
    ])
  })

  it('charges the day cap to a root task whose sub-task has a developer', () => {
    const root = task({ id: 'root', origin: 'techlead', status: 'review' })
    const child = task({ id: 'child', origin: 'techlead', parentId: 'root', developerSession: 'dev-a' })
    const turns = [turn('dev-a', 150, 2)]
    expect(
      budgetBreaches({
        tasks: [root, child],
        budget: { perTaskUsd: 0, perDayUsd: 1 },
        turnsOf: turnsOf(turns),
        now: 300,
        dayStart: 0
      })
    ).toEqual([{ taskId: 'root', reason: 'day', spent: 2, cap: 1 }])
  })

  it('charges the day cap to a root task whose only session is its Tester (D119)', () => {
    const root = task({ id: 'root', testerSession: 'qa-a' })
    const turns = [turn('qa-a', 150, 2)]
    expect(
      budgetBreaches({
        tasks: [root],
        budget: { perTaskUsd: 0, perDayUsd: 1 },
        turnsOf: turnsOf(turns),
        now: 300,
        dayStart: 0
      })
    ).toEqual([{ taskId: 'root', reason: 'day', spent: 2, cap: 1 }])
  })

  it('ignores spend outside the task window and outside the day', () => {
    const active = task({ id: 't1', developerSession: 'dev-a', createdAt: 500 })
    const turns = [turn('dev-a', 100, 5), turn('dev-a', 550, 0.1)]
    const breaches = (budget: OfficeBudgetSettings, dayStart: number): readonly string[] =>
      budgetBreaches({ tasks: [active], budget, turnsOf: turnsOf(turns), now: 700, dayStart }).map(
        (breach) => breach.reason
      )

    // The $5 turn started before the task existed: only the $0.10 one counts.
    expect(breaches({ perTaskUsd: 0.5, perDayUsd: 0 }, 400)).toEqual([])
    expect(breaches({ perTaskUsd: 0, perDayUsd: 0.05 }, 400)).toEqual(['day'])
    // The day starts after the only counted turn.
    expect(breaches({ perTaskUsd: 0, perDayUsd: 0.05 }, 560)).toEqual([])
  })
})

describe('localDayStart', () => {
  it('is midnight of the local day', () => {
    const start = localDayStart(new Date(2026, 10, 29, 15, 4, 5, 6).getTime())
    expect(new Date(start).getHours()).toBe(0)
    expect(new Date(start).getMinutes()).toBe(0)
    expect(new Date(start).getDate()).toBe(29)
    expect(start).toBeLessThan(new Date(2026, 10, 29, 15, 4).getTime())
    expect(start).toBeGreaterThan(new Date(2026, 10, 28, 23, 59).getTime())
  })
})

describe('budgetWarn', () => {
  it('D120: warns from 80% of a positive cap, and not at or over the cap', () => {
    expect(budgetWarn(0, 10)).toBe(false)
    expect(budgetWarn(7.99, 10)).toBe(false)
    expect(budgetWarn(8, 10)).toBe(true)
    expect(budgetWarn(9.99, 10)).toBe(true)
    // At the cap the budget rule pauses the task instead: that is a breach, not a warning.
    expect(budgetWarn(10, 10)).toBe(false)
    expect(budgetWarn(12, 10)).toBe(false)
  })

  it('never warns without a cap (absent or 0)', () => {
    expect(budgetWarn(5, undefined)).toBe(false)
    expect(budgetWarn(5, 0)).toBe(false)
    expect(budgetWarn(100, 0)).toBe(false)
  })
})
