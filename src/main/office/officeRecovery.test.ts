import { describe, expect, it } from 'vitest'
import type { OfficeTask } from './officeContract'
import {
  activeTaskOfSession,
  cleanableDevelopers,
  tasksPausedForQuota,
  tasksPausedForRestart,
  tasksToPauseOnStart,
  testsStaleAfterLanding,
  type SessionActivity
} from './officeRecovery'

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

const step = (sessionId: string): NonNullable<OfficeTask['lastStep']> => ({
  sessionId,
  label: 'Assignment',
  prompt: 'Do it',
  at: 1
})

describe('tasksToPauseOnStart', () => {
  it('pauses a recoverable task whose last step is not running any more', () => {
    const activity: Record<string, SessionActivity> = { a: 'idle', b: 'working', c: 'missing' }
    const read = (sessionId: string): SessionActivity => activity[sessionId] ?? 'missing'
    const tasks = [
      task({ id: 'idle', status: 'planning', lastStep: step('a') }),
      task({ id: 'working', status: 'in-progress', lastStep: step('b') }),
      task({ id: 'review-missing', status: 'review', lastStep: step('c') }),
      task({ id: 'assigned-missing', status: 'assigned', lastStep: step('d') }),
      task({ id: 'no-step', status: 'in-progress' }),
      task({ id: 'already-paused', status: 'in-progress', lastStep: step('c'), paused: { reason: 'restart', at: 2 } }),
      task({ id: 'on-hold', status: 'pending-question', lastStep: step('c') }),
      task({ id: 'backlog', status: 'backlog', lastStep: step('c') }),
      task({ id: 'done', status: 'done', lastStep: step('c') })
    ]
    expect(tasksToPauseOnStart(tasks, read)).toEqual(['idle', 'review-missing', 'assigned-missing'])
  })
})

describe('cleanableDevelopers', () => {
  it('keeps the ones with nothing left to do', () => {
    const tasks = [
      task({ id: 'a-done', status: 'done', developerSession: 'dev-a', landed: { at: 2, message: 'Merged.' } }),
      task({ id: 'b-done', status: 'done', developerSession: 'dev-b' }),
      task({ id: 'c-active', status: 'in-progress', developerSession: 'dev-c' }),
      task({ id: 'd-backlog', status: 'backlog', developerSession: 'dev-d' }),
      task({ id: 'e-done', status: 'done', developerSession: 'dev-e' }),
      task({ id: 'e-cancelled', status: 'cancelled', developerSession: 'dev-e' }),
      task({ id: 'f-done', status: 'done', developerSession: 'dev-f' }),
      task({ id: 'g-done', status: 'done', developerSession: 'dev-g' })
    ]
    const developers = [
      { sessionId: 'dev-a', worktreeId: 'w1' },
      { sessionId: 'dev-b', worktreeId: 'w2' },
      { sessionId: 'dev-c', worktreeId: 'w3' },
      { sessionId: 'dev-d' },
      { sessionId: 'dev-e', worktreeId: 'w5' },
      { sessionId: 'dev-f' },
      { sessionId: 'dev-g', worktreeId: 'w7' },
      { sessionId: 'dev-nobody' }
    ]
    expect(cleanableDevelopers(tasks, developers)).toEqual(['dev-a', 'dev-d', 'dev-f'])
  })

  it('does not block a developer whose only task is in the backlog', () => {
    const tasks = [task({ status: 'backlog', developerSession: 'dev-a' })]
    expect(cleanableDevelopers(tasks, [{ sessionId: 'dev-a', worktreeId: 'w1' }])).toEqual(['dev-a'])
  })
})

describe('testsStaleAfterLanding', () => {
  it('marks the other open passing tasks of the same repo', () => {
    const landed = task({ id: 'landed', repoId: 'r1', status: 'done', landed: { at: 2, message: 'Merged.' } })
    const tasks = [
      landed,
      task({ id: 'stale', repoId: 'r1', status: 'review', test: { verdict: 'pass', summary: 'ok', at: 1 } }),
      task({ id: 'already-stale', repoId: 'r1', status: 'review', test: { verdict: 'pass', summary: 'ok', at: 1 }, testStale: true }),
      task({ id: 'failed', repoId: 'r1', status: 'review', test: { verdict: 'fail', summary: 'no', at: 1 } }),
      task({ id: 'done', repoId: 'r1', status: 'done', test: { verdict: 'pass', summary: 'ok', at: 1 } }),
      task({ id: 'other-repo', repoId: 'r2', status: 'review', test: { verdict: 'pass', summary: 'ok', at: 1 } }),
      task({ id: 'no-test', repoId: 'r1', status: 'review' })
    ]
    expect(testsStaleAfterLanding(tasks, landed)).toEqual(['stale'])
  })

  it('finds nothing for a task without a repo', () => {
    const landed = task({ id: 'landed', status: 'done' })
    const other = task({ id: 'open', repoId: 'r1', test: { verdict: 'pass', summary: 'ok', at: 1 } })
    expect(testsStaleAfterLanding([landed, other], landed)).toEqual([])
  })
})

describe('tasksPausedForQuota', () => {
  it('returns only the quota pauses', () => {
    const tasks = [
      task({ id: 'q1', paused: { reason: 'quota', at: 1 } }),
      task({ id: 'restart', paused: { reason: 'restart', at: 1 } }),
      task({ id: 'budget', paused: { reason: 'budget', at: 1 } }),
      task({ id: 'q2', paused: { reason: 'quota', at: 1 } }),
      task({ id: 'none' })
    ]
    expect(tasksPausedForQuota(tasks)).toEqual(['q1', 'q2'])
  })
})

describe('tasksPausedForRestart (D120)', () => {
  it('returns only restart pauses, priority high to low then oldest first', () => {
    const tasks = [
      task({ id: 'quota', paused: { reason: 'quota', at: 1 } }),
      task({ id: 'low-old', paused: { reason: 'restart', at: 1 }, priority: 1, createdAt: 1 }),
      task({ id: 'high-new', paused: { reason: 'restart', at: 1 }, priority: 3, createdAt: 9 }),
      task({ id: 'high-old', paused: { reason: 'restart', at: 1 }, priority: 3, createdAt: 5 }),
      task({ id: 'none', priority: 3 }),
      task({ id: 'normal', paused: { reason: 'restart', at: 1 }, priority: 2, createdAt: 1 })
    ]
    expect(tasksPausedForRestart(tasks)).toEqual(['high-old', 'high-new', 'normal', 'low-old'])
  })

  it('treats a missing priority as none and an empty list as nothing', () => {
    const tasks = [
      task({ id: 'plain', paused: { reason: 'restart', at: 1 }, createdAt: 2 }),
      task({ id: 'low', paused: { reason: 'restart', at: 1 }, priority: 1, createdAt: 3 })
    ]
    expect(tasksPausedForRestart(tasks)).toEqual(['low', 'plain'])
    expect(tasksPausedForRestart([])).toEqual([])
  })
})

describe('activeTaskOfSession', () => {
  it('returns the newest non-finished, non-backlog task of the session', () => {
    const tasks = [
      task({ id: 'older', developerSession: 'dev-a', updatedAt: 10 }),
      task({ id: 'newer', developerSession: 'dev-a', updatedAt: 20 }),
      task({ id: 'done', developerSession: 'dev-a', status: 'done', updatedAt: 30 }),
      task({ id: 'backlog', developerSession: 'dev-a', status: 'backlog', updatedAt: 40 }),
      task({ id: 'other', developerSession: 'dev-b', updatedAt: 50 })
    ]
    expect(activeTaskOfSession(tasks, 'dev-a')?.id).toBe('newer')
    expect(activeTaskOfSession(tasks, 'dev-nobody')).toBeUndefined()
  })
})
