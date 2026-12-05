import { describe, expect, it } from 'vitest'
import type { OfficeActivityEntry, OfficeQuestion } from '../../shared/officeTypes'
import type { OfficeTask } from './officeContract'
import { computeMetrics } from './officeMetrics'

const DAY = 86_400_000
const MINUTE = 60_000
/** A fixed Thursday noon: every expected number below is plain arithmetic. */
const NOW = Date.UTC(2026, 11, 3, 12)

function task(id: string, extra: Partial<OfficeTask> = {}): OfficeTask {
  return {
    id,
    title: `Task ${id}`,
    description: '',
    status: 'done',
    notes: [],
    createdAt: NOW - 10 * DAY,
    updatedAt: NOW - DAY,
    origin: 'user',
    ...extra
  }
}

function question(id: string, taskId: string): OfficeQuestion {
  return {
    id,
    task: taskId,
    askedBy: 'techlead',
    text: 'Which way?',
    context: '',
    status: 'open',
    createdAt: NOW - 2 * DAY
  }
}

function flow(taskId: string, at: number, text: string): OfficeActivityEntry {
  return { at, taskId, actor: 'Office', kind: 'flow', text }
}

describe('computeMetrics', () => {
  it('computes every field over the finished user tasks and their sub-tasks', () => {
    const from = NOW - 10 * DAY
    const tasks: OfficeTask[] = [
      task('u1', {
        status: 'done',
        createdAt: from,
        updatedAt: NOW - 2 * DAY,
        attempt: 3,
        adviserCostUsd: 2,
        test: { verdict: 'pass', summary: 'latest', at: NOW - 6 * DAY },
        events: [
          { at: NOW - 9 * DAY, text: 'Status: planning → in-progress' },
          { at: NOW - 8 * DAY, text: 'Tested by Tester: PASS — All green.' },
          { at: NOW - 7 * DAY, text: 'Status: review → in-progress' },
          { at: NOW - 6 * DAY, text: 'Tested by Tester: PASS — All green again.' },
          { at: NOW - 2 * DAY, text: 'Status: in-progress → done' }
        ],
        review: {
          verdict: 'changes',
          summary: 'Two blockers',
          at: NOW - 8 * DAY,
          by: 'techlead',
          findings: [
            { path: 'a.ts', severity: 'blocking', note: 'null check' },
            { path: 'b.ts', severity: 'blocking', note: 'error path' },
            { path: 'c.ts', severity: 'should', note: 'naming' }
          ]
        }
      }),
      task('u2', {
        status: 'done',
        createdAt: NOW - 8 * DAY,
        updatedAt: NOW - 3 * DAY,
        attempt: 1,
        test: { verdict: 'pass', summary: 'green', at: NOW - 6 * DAY }
      }),
      task('u3', {
        status: 'cancelled',
        createdAt: NOW - 20 * DAY,
        updatedAt: NOW - DAY,
        attempt: 1,
        events: [{ at: NOW - DAY, text: 'Status: planning → cancelled' }]
      }),
      // Finished before the window: never counted.
      task('u4', {
        status: 'done',
        createdAt: NOW - 30 * DAY,
        updatedAt: NOW - 11 * DAY,
        attempt: 5,
        events: [{ at: NOW - 11 * DAY, text: 'Status: in-progress → done' }]
      }),
      // A sub-task's earlier FAIL makes u1's first verdict a fail; its own attempt adds rework.
      task('s1', {
        parentId: 'u1',
        origin: 'techlead',
        status: 'done',
        createdAt: NOW - 9 * DAY,
        updatedAt: NOW - 8 * DAY,
        attempt: 2,
        events: [{ at: NOW - 9 * DAY, text: 'Tested by Tester: FAIL — 1 red' }]
      }),
      task('s2', {
        parentId: 'u1',
        origin: 'techlead',
        status: 'done',
        createdAt: NOW - 9 * DAY,
        updatedAt: NOW - 8 * DAY,
        attempt: 1,
        review: {
          verdict: 'changes',
          summary: 'Polish',
          at: NOW - 8 * DAY,
          by: 'techlead',
          findings: [
            { path: 'd.ts', severity: 'should', note: 'docs' },
            { path: 'e.ts', severity: 'should', note: 'tests' },
            { path: 'f.ts', severity: 'minor', note: 'typo' }
          ]
        }
      }),
      // A Tech Lead task with no user parent: not a finished user task.
      task('t1', { origin: 'techlead', updatedAt: NOW - DAY })
    ]

    const activity: OfficeActivityEntry[] = [
      flow('u1', NOW - 9 * DAY, 'Worktree setup finished: npm install'),
      flow('u1', NOW - 9 * DAY + 10 * MINUTE, 'Sent u1 to the Tester (attempt 1)'),
      flow('u1', NOW - 9 * DAY + 25 * MINUTE, 'Sent u1 to Ada for review'),
      flow('u1', NOW - 9 * DAY + 40 * MINUTE, 'Sent u1 back to the developer (test, attempt 2)'),
      flow('u1', NOW - 9 * DAY + 55 * MINUTE, 'Waiting for your approval of u1'),
      flow('u1', NOW - 9 * DAY + 65 * MINUTE, 'Opened PR #7'),
      flow('u1', NOW - 9 * DAY + 85 * MINUTE, 'Merged PR #7'),
      flow('u2', NOW - 4 * DAY, 'Sent u2 to the Tester (attempt 1)'),
      flow('u2', NOW - 4 * DAY + 30 * MINUTE, 'Closed u2 as done')
    ]

    const questions: OfficeQuestion[] = [
      question('q1', 'u1'),
      question('q2', 's1'),
      question('q3', 'u3'),
      question('q4', 'u4')
    ]

    const metrics = computeMetrics({
      tasks,
      questions,
      activity,
      costByTask: new Map([['u1', 10]]),
      days: 10,
      now: NOW
    })

    expect(metrics).toEqual({
      days: 10,
      from,
      to: NOW,
      tasksFinished: 3,
      tasksDone: 2,
      // u1's first verdict is s1's fail, u2's only verdict is a pass.
      firstPassRate: 0.5,
      // One "back to the developer" line (u1); attempts do not count (a Tester dispatch bumps them too); over 3 tasks.
      avgRework: 1 / 3,
      // u1: 10 developer + 2 adviser. u2 has no cost, u3 is cancelled.
      avgCostUsd: 12,
      // u1: 8 days from createdAt to the done event; u2: 5 days from createdAt to updatedAt.
      avgMinutesToDone: 9360,
      // test: (15 + 30) / 2; review/develop/approve/land from u1 only.
      minutesPerStep: { test: 22.5, review: 15, develop: 15, approve: 10, land: 20 },
      // u1: 2 blocking + 1 should; s2: 2 should + 1 minor; one dispatch after u1's review.
      findings: { blocking: 2, should: 3, minor: 1, blockingActedOn: 2 },
      // u1 (q1/q2) and u3 (q3); q4's task is outside the window.
      personTouches: 2
    })
  })

  it('counts the window edges in and leaves everything outside out', () => {
    const from = NOW - DAY
    const tasks: OfficeTask[] = [
      task('start', { createdAt: NOW - 3 * DAY, events: [{ at: from, text: 'Status: review → done' }] }),
      task('end', {
        status: 'cancelled',
        createdAt: NOW - 3 * DAY,
        events: [{ at: NOW, text: 'Status: planning → cancelled' }]
      }),
      // No event: updatedAt is the finish time, here exactly the window start.
      task('no-event', { createdAt: NOW - 1.5 * DAY, updatedAt: from }),
      task('before', { createdAt: NOW - 5 * DAY, events: [{ at: from - 1, text: 'Status: review → done' }] }),
      task('after', { createdAt: NOW - 3 * DAY, events: [{ at: NOW + 1, text: 'Status: review → done' }] }),
      task('lead', { origin: 'techlead', createdAt: NOW - 3 * DAY, events: [{ at: NOW, text: 'Created' }] })
    ]

    const metrics = computeMetrics({
      tasks,
      questions: [],
      activity: [],
      costByTask: new Map([['already-done', 99]]),
      days: 1,
      now: NOW
    })

    expect(metrics).toEqual({
      days: 1,
      from,
      to: NOW,
      tasksFinished: 3,
      tasksDone: 2,
      // No test verdict anywhere: firstPassRate is absent rather than 0.
      avgRework: 0,
      // start: 2 days, no-event: half a day (the cancelled task is not a done task).
      avgMinutesToDone: 1800,
      minutesPerStep: {},
      findings: { blocking: 0, should: 0, minor: 0, blockingActedOn: 0 },
      personTouches: 0
    })
    expect('firstPassRate' in metrics).toBe(false)
    expect('avgCostUsd' in metrics).toBe(false)
  })

  it('returns empty counts and no optional fields for empty input', () => {
    const metrics = computeMetrics({
      tasks: [],
      questions: [],
      activity: [],
      costByTask: new Map(),
      days: 7,
      now: NOW
    })

    expect(metrics).toEqual({
      days: 7,
      from: NOW - 7 * DAY,
      to: NOW,
      tasksFinished: 0,
      tasksDone: 0,
      minutesPerStep: {},
      findings: { blocking: 0, should: 0, minor: 0, blockingActedOn: 0 },
      personTouches: 0
    })
    expect('firstPassRate' in metrics).toBe(false)
    expect('avgRework' in metrics).toBe(false)
    expect('avgCostUsd' in metrics).toBe(false)
    expect('avgMinutesToDone' in metrics).toBe(false)
  })

  it('reads a verdict from the activity log when the task has no test event, and prefers it over test.verdict', () => {
    const tasks: OfficeTask[] = [
      task('t1', {
        test: { verdict: 'fail', summary: 'old summary', at: NOW - 3 * DAY },
        events: [{ at: NOW - DAY, text: 'Status: in-progress → done' }]
      })
    ]
    const activity: OfficeActivityEntry[] = [
      { at: NOW - 2 * DAY, taskId: 't1', actor: 'Tester', kind: 'tool', text: 'office_test_report: Tester reported PASS on t1' }
    ]

    const metrics = computeMetrics({ tasks, questions: [], activity, costByTask: new Map(), days: 7, now: NOW })

    expect(metrics.firstPassRate).toBe(1)
  })

  it('counts blocking findings as acted on when a dispatch follows the review, or when the attempt went up', () => {
    const review = {
      verdict: 'changes' as const,
      summary: 'Blocked',
      at: NOW - 2 * DAY,
      by: 'techlead' as const,
      findings: [{ path: 'a.ts', severity: 'blocking' as const, note: 'must fix' }]
    }
    const tasks: OfficeTask[] = [
      // A status change back to in-progress after the review proves the work went back.
      task('dispatched', {
        attempt: 1,
        review,
        events: [
          { at: NOW - 2 * DAY, text: 'Status: review → changes' },
          { at: NOW - 1.5 * DAY, text: 'Status: review → in-progress' }
        ]
      }),
      // No event and no activity: the attempt above 1 is the fallback.
      task('fallback', { attempt: 2, review }),
      // Nothing moved after the review.
      task('ignored', { attempt: 1, review })
    ]

    const metrics = computeMetrics({
      tasks,
      questions: [],
      activity: [],
      costByTask: new Map(),
      days: 7,
      now: NOW
    })

    expect(metrics.findings).toEqual({ blocking: 3, should: 0, minor: 0, blockingActedOn: 2 })
  })

  it('refuses a days value that is not a whole number from 1 to 365', () => {
    const base = { tasks: [], questions: [], activity: [], costByTask: new Map(), now: NOW }
    for (const days of [0, 366, 1.5, -1, Number.NaN]) {
      expect(() => computeMetrics({ ...base, days })).toThrow('days must be a whole number from 1 to 365.')
    }
    expect(() => computeMetrics({ ...base, days: 1 })).not.toThrow()
    expect(() => computeMetrics({ ...base, days: 365 })).not.toThrow()
  })
})
