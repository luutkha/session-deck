import { describe, expect, it } from 'vitest'
import type { Session } from '../../../shared/types'
import type { OfficeTask } from '../officeContract'
import {
  OFFICE_IDLE_REMOVE_MS,
  OFFICE_TASK_DISK_TTL_MS,
  PM_ROUND_MS,
  asTaskAction,
  guessOfficeTaskIntent,
  idleOfficeSessionsToRemove,
  isDefaultIntegrationBranch,
  nextAutoStartBacklogTask,
  officeTasksDueForLifecycleCleanup,
  pmRoundPrompt
} from './tasks'
import { officeSession, task } from './testHelpers'

describe('asTaskAction', () => {
  it('accepts every action the screen offers and refuses anything else', () => {
    for (const action of ['retry', 'nudge', 'reroute', 'cancel', 'reopen', 'release', 'approve-plan', 'land'] as const) {
      expect(asTaskAction(action)).toBe(action)
    }
    expect(() => asTaskAction('delete')).toThrow(/retry/)
    expect(() => asTaskAction(42)).toThrow(/task action/)
  })
})

describe('D120 guessOfficeTaskIntent', () => {
  it('routes a plain description that mentions tests to build', () => {
    expect(guessOfficeTaskIntent('Fix the login test', '')).toBe('build')
    expect(guessOfficeTaskIntent('Add retry', 'Write tests for the parser')).toBe('build')
  })

  it('routes a clear testing phrase to test', () => {
    expect(guessOfficeTaskIntent('Test only: login', '')).toBe('test')
    expect(guessOfficeTaskIntent('retest SHGHL-1', '')).toBe('test')
    expect(guessOfficeTaskIntent('Regression testing', '')).toBe('test')
  })
})

// ---- D123: the PM round and the idle Office sessions -------------------------------------------------------------

const HOUR_MS = 60 * 60_000


describe('D123 pmRoundPrompt', () => {
  const now = 100 * HOUR_MS

  it('starts with the PM-round header and lists every open task with owner, silence and flags', () => {
    const prompt = pmRoundPrompt(
      [
        task({
          id: 't-1',
          title: 'Fix the login',
          status: 'in-progress',
          ownerRole: 'techlead',
          lastStep: { sessionId: 'tl-1', label: 'Hand-off', prompt: 'Do it.', at: now - 12 * 60_000 }
        }),
        task({
          id: 't-2',
          title: 'Dark mode',
          status: 'pending-question',
          updatedAt: now - 40 * 60_000,
          paused: { reason: 'quota', at: 1 },
          stuck: { role: 'pm', message: 'No progress for 40m; nudged owner', at: 1, count: 1 }
        }),
        task({ id: 't-done', title: 'Already done', status: 'done' }),
        task({ id: 't-backlog', title: 'Not started', status: 'backlog' })
      ],
      now
    )

    expect(PM_ROUND_MS).toBe(15 * 60_000)
    expect(prompt.startsWith('[Office] PM round (every 15 min):')).toBe(true)
    expect(prompt).toContain('2 open tasks on the board')
    expect(prompt).toContain('t-1')
    expect(prompt).toContain('Fix the login')
    expect(prompt).toContain('in-progress, owner techlead, 12m since last progress')
    expect(prompt).toContain('t-2')
    expect(prompt).toContain('pending-question, owner pm, 40m since last progress')
    expect(prompt).toContain('waiting for the person')
    expect(prompt).toContain('paused (quota)')
    expect(prompt).toContain('stuck (No progress for 40m; nudged owner)')
    expect(prompt).not.toContain('t-done')
    expect(prompt).not.toContain('t-backlog')
    // The instructions name the tool, the person wait, and the 1-3 line answer.
    expect(prompt).toContain('office_nudge')
    expect(prompt).toContain('office_handoff')
    expect(prompt).toContain('paused tasks alone')
    expect(prompt).toContain('1-3 line summary')
  })

  it('keeps the title short and says one task in the singular', () => {
    const prompt = pmRoundPrompt([task({ id: 't-1', title: 'x'.repeat(200), status: 'planning' })], now)

    expect(prompt).toContain('1 open task on the board')
    expect(prompt).not.toContain('x'.repeat(100))
  })
})

describe('D145 office lifecycle cleanup selection', () => {
  const day = 24 * 60 * 60_000
  const now = 10 * day

  it('names main and master as integration branches', () => {
    expect(isDefaultIntegrationBranch('main')).toBe(true)
    expect(isDefaultIntegrationBranch('Master')).toBe(true)
    expect(isDefaultIntegrationBranch('develop')).toBe(false)
    expect(OFFICE_TASK_DISK_TTL_MS).toBe(3 * day)
  })

  it('selects done/cancelled tasks past the 3-day TTL that still have sessions', () => {
    const due = officeTasksDueForLifecycleCleanup(
      [
        task({
          id: 'old-done',
          title: 'Old',
          status: 'done',
          updatedAt: now - 3 * day,
          developerSession: 'dev-1'
        }),
        task({
          id: 'fresh-done',
          title: 'Fresh',
          status: 'done',
          updatedAt: now - day,
          developerSession: 'dev-2'
        }),
        task({
          id: 'old-open',
          title: 'Open',
          status: 'in-progress',
          updatedAt: now - 10 * day,
          developerSession: 'dev-3'
        }),
        task({ id: 'no-session', title: 'Bare', status: 'cancelled', updatedAt: now - 10 * day })
      ],
      now
    )
    expect(due.map((item) => item.id)).toEqual(['old-done'])
  })

  it('includes tasks just merged into main/master even before the TTL', () => {
    const due = officeTasksDueForLifecycleCleanup(
      [
        task({
          id: 'merged',
          title: 'Merged',
          status: 'done',
          updatedAt: now,
          developerSession: 'dev-1'
        })
      ],
      now,
      new Set(['merged'])
    )
    expect(due.map((item) => item.id)).toEqual(['merged'])
  })
})

describe('D145 nextAutoStartBacklogTask', () => {
  it('returns undefined when auto-start is off or the board still has open work', () => {
    const backlog = task({ id: 'b-1', title: 'Backlog', status: 'backlog', createdAt: 10 })
    expect(nextAutoStartBacklogTask([backlog], false)).toBeUndefined()
    expect(
      nextAutoStartBacklogTask(
        [backlog, task({ id: 'open', title: 'Open', status: 'planning', createdAt: 1 })],
        true
      )
    ).toBeUndefined()
  })

  it('picks priority high first, then oldest createdAt within a priority (FIFO)', () => {
    const tasks = [
      task({ id: 'none-new', title: 'n', status: 'backlog', createdAt: 60 }),
      task({ id: 'high-new', title: 'h', status: 'backlog', priority: 3, createdAt: 40 }),
      task({ id: 'high-old', title: 'h', status: 'backlog', priority: 3, createdAt: 20 }),
      task({ id: 'done', title: 'd', status: 'done', createdAt: 1 }),
      task({ id: 'normal', title: 'm', status: 'backlog', priority: 2, createdAt: 30 })
    ]
    expect(nextAutoStartBacklogTask(tasks, true)?.id).toBe('high-old')
  })

  it('returns undefined when the backlog is empty', () => {
    expect(nextAutoStartBacklogTask([task({ id: 'done', title: 'd', status: 'done' })], true)).toBeUndefined()
  })
})

describe('D123 idleOfficeSessionsToRemove', () => {
  const now = 100 * HOUR_MS
  const idleDev = officeSession({
    id: 'dev-1',
    name: 'Dev',
    officeRole: 'developer',
    createdAt: now - 5 * HOUR_MS
  })
  const doneTask = task({ id: 't-1', title: 'Done work', status: 'done', developerSession: 'dev-1' })

  const decide = (
    sessions: readonly Session[],
    tasks: readonly OfficeTask[],
    cleanableDeveloperIds: readonly string[] = [],
    activeOf: (id: string) => string | null | undefined = () => undefined
  ): readonly string[] => idleOfficeSessionsToRemove({ sessions, tasks, cleanableDeveloperIds, activeOf, now })

  it('removes an idle, cleanable developer and uses the 4h window', () => {
    expect(OFFICE_IDLE_REMOVE_MS).toBe(4 * HOUR_MS)
    expect(decide([idleDev], [doneTask], ['dev-1'])).toEqual(['dev-1'])
  })

  it('keeps a developer with unfinished work and one that is not cleanable', () => {
    const open = task({ id: 't-1', title: 'Open work', status: 'in-progress', developerSession: 'dev-1' })
    expect(decide([idleDev], [open], [])).toEqual([])
    // Done but not landed worktree work is not cleanable either (the wiring passes cleanableDevelopers' list).
    expect(decide([idleDev], [doneTask], [])).toEqual([])
  })

  it('removes an idle developer that never got a task (cleanableDevelopers skips those)', () => {
    expect(decide([idleDev], [], [])).toEqual(['dev-1'])
  })

  it('keeps a developer idle only 3h59m', () => {
    const almost = officeSession({
      id: 'dev-1',
      name: 'Dev',
      officeRole: 'developer',
      createdAt: now - 10 * HOUR_MS,
      lastActiveAt: now - (4 * HOUR_MS - 60_000)
    })
    expect(decide([almost], [doneTask], ['dev-1'])).toEqual([])
  })

  it('keeps a working session, however old', () => {
    expect(decide([idleDev], [doneTask], ['dev-1'], () => 'working')).toEqual([])
  })

  it('keeps a Tester of an open task and removes one whose tasks are finished', () => {
    const tester = officeSession({
      id: 'tester-1',
      name: 'Tester · SHGHL-9',
      officeRole: 'tester',
      createdAt: now - 5 * HOUR_MS
    })
    const openTest = task({ id: 't-1', title: 'QA', status: 'in-progress', testerSession: 'tester-1' })
    expect(decide([tester], [openTest])).toEqual([])
    expect(decide([tester], [task({ id: 't-2', title: 'QA done', status: 'done', testerSession: 'tester-1' })])).toEqual([
      'tester-1'
    ])
  })

  it('removes an idle adviser only when no non-backlog task is open', () => {
    const pm = officeSession({ id: 'pm-1', name: 'Project Manager', officeRole: 'pm', createdAt: now - 5 * HOUR_MS })
    expect(decide([pm], [])).toEqual(['pm-1'])
    expect(decide([pm], [task({ id: 't-1', title: 'Later', status: 'backlog' })])).toEqual(['pm-1'])
    expect(decide([pm], [doneTask])).toEqual(['pm-1'])
    expect(decide([pm], [task({ id: 't-2', title: 'Open', status: 'review' })])).toEqual([])
  })

  it('never removes Jarvis or a session that is not an Office session', () => {
    const jarvis = officeSession({
      id: 'jarvis-1',
      name: 'Jarvis',
      role: 'jarvis',
      officeRole: 'pm',
      createdAt: now - 5 * HOUR_MS
    })
    const plain = officeSession({ id: 'plain-1', name: 'Normal', createdAt: now - 5 * HOUR_MS })
    expect(decide([jarvis, plain], [])).toEqual([])
  })
})
