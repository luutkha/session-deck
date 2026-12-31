import { describe, expect, it } from 'vitest'
import type { OfficeAdvisorRole, OfficeQuestion } from '../../shared/officeTypes'
import { defaultOfficeSettingsFile } from '../../shared/officeWorkflow'
import type { RuntimeState, Session, TimelineTurn } from '../../shared/types'
import type { OfficeTask } from './officeContract'
import { buildOfficeSnapshot, officeStateText, type OfficeSnapshotInput } from './officeSnapshot'

const NOW = 1_000_000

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

function session(partial: Partial<Session> & Pick<Session, 'id' | 'name'>): Session {
  return {
    cwd: 'C:\\work',
    groupId: null,
    statusId: null,
    order: 0,
    createdAt: NOW,
    claudeArgs: [],
    ...partial
  }
}

function runtime(partial: Partial<RuntimeState> & Pick<RuntimeState, 'sessionId' | 'run'>): RuntimeState {
  return { exitCode: null, attention: null, ...partial }
}

function task(partial: Partial<OfficeTask> & Pick<OfficeTask, 'id' | 'updatedAt'>): OfficeTask {
  return {
    title: partial.id,
    description: '',
    status: 'assigned',
    notes: [],
    createdAt: NOW,
    origin: 'user',
    ...partial
  }
}

function question(partial: Partial<OfficeQuestion> & Pick<OfficeQuestion, 'id' | 'status' | 'createdAt'>): OfficeQuestion {
  return { task: 'T1', askedBy: 'techlead', text: partial.id, context: '', ...partial }
}

const TITLES: Readonly<Record<OfficeAdvisorRole, string>> = {
  pm: 'Project Manager',
  ba: 'Business Analyst',
  sa: 'Solution Architect',
  techlead: 'Tech Lead',
  dba: 'Database Administrator',
  tester: 'Tester'
}

/** The workflow's advisers in view order: Tech Lead first, then the built-ins. */
const ADVISOR_ROLES: readonly OfficeAdvisorRole[] = ['techlead', 'ba', 'sa', 'dba']

function input(overrides: Partial<OfficeSnapshotInput> = {}): OfficeSnapshotInput {
  return {
    sessions: [],
    runtimeOf: () => undefined,
    tasks: [],
    questions: [],
    settings: defaultOfficeSettingsFile(),
    resolvedHubRoot: 'C:\\hubs',
    resolvedQuestionHubPath: 'C:\\questions.json',
    templateTitle: (role) => TITLES[role] ?? role,
    advisorAgent: () => 'claude',
    advisorRoles: ADVISOR_ROLES,
    developerConfigs: new Map(),
    errors: [],
    remote: { enabled: false, urls: [] },
    lessonsCount: 0,
    turnsOf: () => [],
    now: NOW,
    ...overrides
  }
}

describe('officeStateText', () => {
  it('reports closed, sleeping, working, needs input, idle and stopped', () => {
    const open = session({ id: 's', name: 'S' })
    expect(officeStateText({ ...open, closedAt: NOW }, runtime({ sessionId: 's', run: 'running' }))).toBe('closed')
    expect(officeStateText(open, runtime({ sessionId: 's', run: 'running', sleeping: true }))).toBe('sleeping')
    expect(officeStateText(open, runtime({ sessionId: 's', run: 'running', activity: 'working' }))).toBe('working')
    expect(officeStateText(open, runtime({ sessionId: 's', run: 'running', activity: 'needs-input' }))).toBe('needs input')
    expect(officeStateText(open, runtime({ sessionId: 's', run: 'running', activity: 'finished' }))).toBe('idle')
    expect(officeStateText(open, runtime({ sessionId: 's', run: 'running' }))).toBe('idle')
    expect(officeStateText(open, runtime({ sessionId: 's', run: 'exited' }))).toBe('stopped')
    expect(officeStateText(open, undefined)).toBe('stopped')
  })
})

describe('buildOfficeSnapshot', () => {
  it('lists advisers in Tech Lead first order with their session and title', () => {
    const snapshot = buildOfficeSnapshot(
      input({
        sessions: [
          session({ id: 'a-ba', name: 'BA', officeRole: 'ba' }),
          session({ id: 'a-tl', name: 'TL', officeRole: 'techlead' })
        ]
      })
    )
    expect(snapshot.advisors.map((advisor) => advisor.role)).toEqual(['techlead', 'ba', 'sa', 'dba'])
    expect(snapshot.advisors[0]).toEqual({
      role: 'techlead',
      title: 'Tech Lead',
      agent: 'claude',
      session: { sessionId: 'a-tl', name: 'TL', state: 'stopped', agent: 'claude' },
      turns: 0
    })
    expect(snapshot.advisors[2]).toEqual({ role: 'sa', title: 'Solution Architect', agent: 'claude' })
  })

  it('lists the custom advisers the workflow has, and hides a role that is switched off', () => {
    const snapshot = buildOfficeSnapshot(
      input({
        advisorRoles: ['techlead', 'custom-ux', 'dba'],
        sessions: [
          session({ id: 'ux-1', name: 'UX', officeRole: 'custom-ux' }),
          // Switched off after it was started: its session exists but the screen must not show it as an adviser.
          session({ id: 'sa-1', name: 'SA', officeRole: 'sa' })
        ],
        templateTitle: (role) => TITLES[role] ?? 'UX Reviewer'
      })
    )
    expect(snapshot.advisors.map((advisor) => advisor.role)).toEqual(['techlead', 'custom-ux', 'dba'])
    expect(snapshot.advisors[1]).toEqual({
      role: 'custom-ux',
      title: 'UX Reviewer',
      agent: 'claude',
      session: { sessionId: 'ux-1', name: 'UX', state: 'stopped', agent: 'claude' },
      turns: 0
    })
    expect(snapshot.advisors.some((advisor) => advisor.role === 'sa')).toBe(false)
  })

  it('prefers an open adviser session over a closed duplicate', () => {
    const snapshot = buildOfficeSnapshot(
      input({
        sessions: [
          session({ id: 'old', name: 'Old', officeRole: 'ba', closedAt: NOW }),
          session({ id: 'new', name: 'New', officeRole: 'ba' })
        ],
        runtimeOf: (id) => runtime({ sessionId: id, run: id === 'new' ? 'running' : 'exited' })
      })
    )
    expect(snapshot.advisors[1].session).toEqual({ sessionId: 'new', name: 'New', state: 'idle', agent: 'claude' })
  })

  it('falls back to a closed adviser session when it is the only one', () => {
    const snapshot = buildOfficeSnapshot(
      input({ sessions: [session({ id: 'b', name: 'B', officeRole: 'ba', closedAt: NOW })] })
    )
    expect(snapshot.advisors[1].session).toEqual({ sessionId: 'b', name: 'B', state: 'closed', agent: 'claude' })
  })

  it('shows the agent a template asks for and the one its session actually runs on (D108)', () => {
    const snapshot = buildOfficeSnapshot(
      input({
        advisorAgent: (role) => (role === 'ba' ? 'opencode' : 'claude'),
        sessions: [session({ id: 'ba-1', name: 'BA', officeRole: 'ba', agent: 'opencode' })]
      })
    )
    // The template's agent is what the card offers; the session may still be the old one until it is replaced.
    expect(snapshot.advisors[1]).toMatchObject({
      role: 'ba',
      agent: 'opencode',
      session: { sessionId: 'ba-1', agent: 'opencode' }
    })
    expect(snapshot.advisors[0].agent).toBe('claude')
    expect(snapshot.advisors[2].agent).toBe('claude')
  })

  it('counts the turns of an adviser’s current session, and omits them when there is no session (D119)', () => {
    const snapshot = buildOfficeSnapshot(
      input({
        sessions: [session({ id: 'a-ba', name: 'BA', officeRole: 'ba' })],
        turnsOf: (id) => (id === 'a-ba' ? [turn('a-ba', 1, null), turn('a-ba', 2, null)] : [])
      })
    )
    expect(snapshot.advisors[1]).toMatchObject({ role: 'ba', turns: 2 })
    expect(snapshot.advisors[0]).toEqual({ role: 'techlead', title: 'Tech Lead', agent: 'claude' })
    expect('turns' in (snapshot.advisors[0] ?? {})).toBe(false)
  })

  it('lists developers with their state and the first active task', () => {
    const snapshot = buildOfficeSnapshot(
      input({
        sessions: [session({ id: 'dev', name: 'Ada', officeRole: 'developer' }), session({ id: 'normal', name: 'Plain' })],
        runtimeOf: (id) => runtime({ sessionId: id, run: 'running', activity: 'working' }),
        tasks: [
          task({ id: 'done', developerSession: 'dev', status: 'done', updatedAt: 1 }),
          task({ id: 'active', developerSession: 'dev', status: 'in-progress', updatedAt: 2 })
        ]
      })
    )
    expect(snapshot.developers).toEqual([
      { sessionId: 'dev', name: 'Ada', state: 'working', taskId: 'active', agent: 'claude' }
    ])
  })

  it('shows a developer its own config and worktree when it has them', () => {
    const config = { model: 'opus', extraInstructions: 'Use tabs.' }
    const snapshot = buildOfficeSnapshot(
      input({
        sessions: [
          session({ id: 'dev-1', name: 'Ada', officeRole: 'developer', worktreeId: 'wt-9' }),
          session({ id: 'dev-2', name: 'Grace', officeRole: 'developer' })
        ],
        developerConfigs: new Map([['dev-1', config]])
      })
    )
    expect(snapshot.developers[0]).toEqual({
      sessionId: 'dev-1',
      name: 'Ada',
      state: 'stopped',
      agent: 'claude',
      config,
      worktreeId: 'wt-9'
    })
    expect(snapshot.developers[1]).toEqual({ sessionId: 'dev-2', name: 'Grace', state: 'stopped', agent: 'claude' })
    expect('config' in snapshot.developers[1]).toBe(false)
    expect('worktreeId' in snapshot.developers[1]).toBe(false)
  })

  it('shows the agent a developer runs on, Claude when it has none', () => {
    const snapshot = buildOfficeSnapshot(
      input({
        sessions: [
          session({ id: 'dev-1', name: 'Ada', officeRole: 'developer', agent: 'opencode' }),
          session({ id: 'dev-2', name: 'Grace', officeRole: 'developer' }),
          session({ id: 'dev-3', name: 'Linus', officeRole: 'developer', agent: 'cursor' })
        ]
      })
    )
    // D106/D107: Claude, OpenCode and Cursor are Office developer agents; an odd leftover reads as Claude.
    expect(snapshot.developers.map((view) => view.agent)).toEqual(['opencode', 'claude', 'cursor'])
  })

  it('sorts tasks newest updated first and drops store fields the view does not need', () => {
    const snapshot = buildOfficeSnapshot(
      input({
        tasks: [
          task({ id: 'old', updatedAt: 10 }),
          task({ id: 'new', updatedAt: 30, status: 'review', developerSession: 'dev', notes: ['n'], heldFrom: 'in-progress' }),
          task({ id: 'mid', updatedAt: 20 })
        ]
      })
    )
    expect(snapshot.tasks.map((view) => view.id)).toEqual(['new', 'mid', 'old'])
    expect(snapshot.tasks[0]).toEqual({
      id: 'new',
      title: 'new',
      description: '',
      status: 'review',
      developerSession: 'dev',
      notes: ['n'],
      createdAt: NOW,
      updatedAt: 30,
      origin: 'user'
    })
    expect('heldFrom' in snapshot.tasks[0]).toBe(false)
  })

  it('copies the consulted advisers (only when there are some) and the Tester verdict', () => {
    const test = { verdict: 'fail' as const, summary: '2 tests failed', at: NOW }
    const snapshot = buildOfficeSnapshot(
      input({
        tasks: [
          task({ id: 'plain', updatedAt: 10, consulted: [] }),
          task({ id: 'advised', updatedAt: 20, consulted: ['ba', 'tester'], test })
        ]
      })
    )
    expect(snapshot.tasks[0]).toMatchObject({ id: 'advised', consulted: ['ba', 'tester'], test })
    expect('consulted' in snapshot.tasks[1]).toBe(false)
    expect('test' in snapshot.tasks[1]).toBe(false)
  })

  it('lists open questions first, then answered, newest first in each group', () => {
    const snapshot = buildOfficeSnapshot(
      input({
        questions: [
          question({ id: 'answered-old', status: 'answered', createdAt: 1, answer: 'a' }),
          question({ id: 'open-old', status: 'open', createdAt: 2 }),
          question({ id: 'answered-new', status: 'answered', createdAt: 3, answer: 'b' }),
          question({ id: 'open-new', status: 'open', createdAt: 4 })
        ]
      })
    )
    expect(snapshot.questions.map((item) => item.id)).toEqual(['open-new', 'open-old', 'answered-new', 'answered-old'])
  })

  it('passes the settings and resolved paths through', () => {
    const settings = { ...defaultOfficeSettingsFile(), hubRoot: 'C:\\custom', questionHubPath: 'C:\\q.json', model: 'x' }
    const snapshot = buildOfficeSnapshot(input({ settings }))
    expect(snapshot.settings).toBe(settings)
    expect(snapshot.resolvedHubRoot).toBe('C:\\hubs')
    expect(snapshot.resolvedQuestionHubPath).toBe('C:\\questions.json')
  })

  it('passes the office and available repos through, empty when none are given', () => {
    const repo = { id: 'repo-7', name: 'SessionDeck', path: 'C:\\code\\session-deck' }
    const withRepos = buildOfficeSnapshot(input({ repos: [repo], availableRepos: [repo] }))
    expect(withRepos.repos).toEqual([repo])
    expect(withRepos.availableRepos).toEqual([repo])

    const withoutRepos = buildOfficeSnapshot(input())
    expect(withoutRepos.repos).toEqual([])
    expect(withoutRepos.availableRepos).toEqual([])
  })

  it('shows every repo of a task that spans several (absent when it is one)', () => {
    const snapshot = buildOfficeSnapshot(
      input({
        tasks: [
          task({ id: 'multi', updatedAt: 10, repoId: 'r1', repoIds: ['r1', 'r2'] }),
          task({ id: 'single', updatedAt: 20, repoId: 'r1' })
        ]
      })
    )
    const byId = new Map(snapshot.tasks.map((view) => [view.id, view]))
    expect(byId.get('multi')).toMatchObject({ repoId: 'r1', repoIds: ['r1', 'r2'] })
    expect('repoIds' in (byId.get('single') ?? {})).toBe(false)
  })

  it('passes the timeline, dependencies, plan and landing through, and names what still blocks a task', () => {
    const events = [
      { at: 1, text: 'Created by the user' },
      { at: 2, text: 'Plan sent for approval' }
    ]
    const plan = { text: '# Plan', at: 2, status: 'waiting' as const }
    const landed = { at: 3, message: 'Merged office-ada into main.' }
    const snapshot = buildOfficeSnapshot(
      input({
        tasks: [
          task({ id: 'done-dep', updatedAt: 10, status: 'done' }),
          task({
            id: 'open-dep',
            updatedAt: 20,
            status: 'in-progress',
            dependsOn: ['done-dep', 'open-dep-self', 'gone'],
            events,
            plan,
            landed
          })
        ]
      })
    )
    const view = snapshot.tasks[0]
    expect(view).toMatchObject({ id: 'open-dep', events, dependsOn: ['done-dep', 'open-dep-self', 'gone'], plan, landed })
    // Done is not blocking; a still active dependency and a missing one are.
    expect(view.blockedBy).toEqual(['open-dep-self', 'gone'])
    expect('blockedBy' in snapshot.tasks[1]).toBe(false)
    expect('landed' in snapshot.tasks[1]).toBe(false)
  })

  it("shows the developer session's worktree on the task, when it has one", () => {
    const snapshot = buildOfficeSnapshot(
      input({
        sessions: [
          session({ id: 'dev-1', name: 'Ada', officeRole: 'developer', worktreeId: 'wt-9' }),
          session({ id: 'dev-2', name: 'Grace', officeRole: 'developer' })
        ],
        tasks: [
          task({ id: 'with-worktree', updatedAt: 10, developerSession: 'dev-1' }),
          task({ id: 'no-worktree', updatedAt: 20, developerSession: 'dev-2' }),
          task({ id: 'no-developer', updatedAt: 30 })
        ]
      })
    )
    const byId = new Map(snapshot.tasks.map((view) => [view.id, view]))
    expect(byId.get('with-worktree')).toMatchObject({ worktreeId: 'wt-9' })
    expect('worktreeId' in (byId.get('no-worktree') ?? {})).toBe(false)
    expect('worktreeId' in (byId.get('no-developer') ?? {})).toBe(false)
  })

  it('flags a done task that still sits on an unlanded developer worktree (D119)', () => {
    const snapshot = buildOfficeSnapshot(
      input({
        sessions: [
          session({ id: 'dev-1', name: 'Ada', officeRole: 'developer', worktreeId: 'wt-9' }),
          session({ id: 'dev-2', name: 'Grace', officeRole: 'developer' })
        ],
        tasks: [
          task({ id: 'needs-merge', updatedAt: 10, status: 'done', developerSession: 'dev-1' }),
          task({ id: 'landed', updatedAt: 20, status: 'done', developerSession: 'dev-1', landed: { at: 5, message: 'Merged.' } }),
          task({ id: 'active', updatedAt: 30, status: 'in-progress', developerSession: 'dev-1' }),
          task({ id: 'no-worktree', updatedAt: 40, status: 'done', developerSession: 'dev-2' }),
          task({ id: 'no-developer', updatedAt: 50, status: 'done' })
        ]
      })
    )
    const byId = new Map(snapshot.tasks.map((view) => [view.id, view]))
    expect(byId.get('needs-merge')?.needsMerge).toBe(true)
    for (const id of ['landed', 'active', 'no-worktree', 'no-developer']) {
      expect('needsMerge' in (byId.get(id) ?? {}), id).toBe(false)
    }
  })

  it('passes a test-only task’s ref through and leaves it off when there is none (D119)', () => {
    const snapshot = buildOfficeSnapshot(
      input({
        tasks: [
          task({ id: 'ref', updatedAt: 10, intent: 'test', testRef: 'release/2.4' }),
          task({ id: 'no-ref', updatedAt: 20, intent: 'test' })
        ]
      })
    )
    const byId = new Map(snapshot.tasks.map((view) => [view.id, view]))
    expect(byId.get('ref')).toMatchObject({ intent: 'test', testRef: 'release/2.4' })
    expect('testRef' in (byId.get('no-ref') ?? {})).toBe(false)
  })

  it('flags a hold with no open question left, on the task or any of its sub-tasks', () => {
    const snapshot = buildOfficeSnapshot(
      input({
        tasks: [
          task({ id: 'T1', updatedAt: 10, status: 'pending-question' }),
          task({ id: 'T2', updatedAt: 20, status: 'pending-question' }),
          task({ id: 'T3', updatedAt: 30, status: 'pending-question' }),
          task({ id: 'T4', updatedAt: 40, status: 'assigned' }),
          task({ id: 'T2-child', updatedAt: 25, status: 'pending-question', parentId: 'T2' })
        ],
        questions: [
          // An answered question no longer waits for anyone.
          question({ id: 'q1', status: 'answered', createdAt: 1, task: 'T1', answer: 'Dark.' }),
          // A question on a sub-task keeps the parent on hold.
          question({ id: 'q2', status: 'open', createdAt: 2, task: 'T2-child' }),
          question({ id: 'q3', status: 'withdrawn', createdAt: 3, task: 'T3' })
        ]
      })
    )
    const byId = new Map(snapshot.tasks.map((view) => [view.id, view]))
    expect(byId.get('T1')?.holdWithoutQuestions).toBe(true)
    expect(byId.get('T2')?.holdWithoutQuestions).toBeUndefined()
    expect(byId.get('T3')?.holdWithoutQuestions).toBe(true)
    expect(byId.get('T4')?.holdWithoutQuestions).toBeUndefined()
    // The child's own hold still has its open question.
    expect(byId.get('T2-child')?.holdWithoutQuestions).toBeUndefined()
  })

  it('adds up the developer turns inside the task lifetime, a user task including its sub-tasks', () => {
    const turns = {
      'dev-1': [
        turn('dev-1', NOW - 1, 0.9),
        turn('dev-1', NOW, 0.5),
        turn('dev-1', NOW + 50, null),
        turn('dev-1', NOW + 100, 0.25),
        turn('dev-1', NOW + 600, 0.4)
      ],
      'dev-2': [turn('dev-2', NOW + 20, 0.25), turn('dev-2', NOW + 700, 5)],
      'dev-3': [turn('dev-3', NOW + 30, 0.1)]
    }
    const snapshot = buildOfficeSnapshot(
      input({
        now: NOW + 500,
        turnsOf: (id) => turns[id as keyof typeof turns] ?? [],
        tasks: [
          // Finished at updatedAt: the later turns of dev-1 and dev-2 are not this task's.
          task({ id: 'user-task', updatedAt: NOW + 500, status: 'done', developerSession: 'dev-1' }),
          task({ id: 'child-1', updatedAt: NOW + 400, parentId: 'user-task', developerSession: 'dev-2' }),
          // The same developer twice must not count twice.
          task({ id: 'child-2', updatedAt: NOW + 400, parentId: 'user-task', developerSession: 'dev-2' }),
          // A sub-task of the Tech Lead counts its own developer only.
          task({ id: 'techlead-task', updatedAt: NOW + 400, status: 'in-progress', origin: 'techlead', developerSession: 'dev-2' }),
          task({ id: 'nobody', updatedAt: NOW + 400, status: 'in-progress' }),
          task({ id: 'unknown-cost', updatedAt: NOW + 400, status: 'in-progress', developerSession: 'dev-4' })
        ]
      })
    )
    const byId = new Map(snapshot.tasks.map((view) => [view.id, view]))
    // dev-1: 0.5 + 0.25; dev-2: 0.25 (once, and nothing after now).
    expect(byId.get('user-task')?.costUsd).toBeCloseTo(1)
    expect(byId.get('techlead-task')?.costUsd).toBeCloseTo(0.25)
    expect(byId.get('nobody')?.costUsd).toBeUndefined()
    expect(byId.get('unknown-cost')?.costUsd).toBeUndefined()
  })

  it('adds the Tester turns to the task and to the day (D119)', () => {
    const turns = {
      'dev-1': [turn('dev-1', NOW, 1)],
      'qa-1': [turn('qa-1', NOW + 10, 2)]
    }
    const snapshot = buildOfficeSnapshot(
      input({
        now: NOW + 100,
        turnsOf: (id) => turns[id as keyof typeof turns] ?? [],
        tasks: [task({ id: 't', updatedAt: NOW + 100, status: 'in-progress', developerSession: 'dev-1', testerSession: 'qa-1' })]
      })
    )
    expect(snapshot.tasks[0]?.costUsd).toBeCloseTo(3)
    expect(snapshot.todayCostUsd).toBeCloseTo(3)
  })

  it('lists the Office errors, the phone page and the project memory count', () => {
    const errors = [{ id: 'e1', at: 2, where: 'Start team', message: 'x' }]
    const remote = { enabled: true, urls: ['http://192.168.1.5:47821/?t=tok'] }
    const snapshot = buildOfficeSnapshot(input({ errors, remote, lessonsCount: 7 }))
    expect(snapshot.errors).toEqual(errors)
    expect(snapshot.remote).toEqual(remote)
    expect(snapshot.lessonsCount).toBe(7)
  })

  it('passes the D105 task fields through and shows the effective spend cap', () => {
    const settings = { ...defaultOfficeSettingsFile(), budget: { perTaskUsd: 0.5, perDayUsd: 0 } }
    const issue = { number: 12, url: 'https://github.com/o/r/issues/12' }
    const snapshot = buildOfficeSnapshot(
      input({
        settings,
        tasks: [
          task({
            id: 'root',
            updatedAt: 20,
            paused: { reason: 'budget', at: 5 },
            priority: 2,
            issue,
            reviewed: { at: 6 },
            budgetUsd: 2,
            testStale: true
          }),
          // A sub-task has no cap of its own: its parent's cap covers it.
          task({ id: 'child', updatedAt: 10, parentId: 'root', status: 'assigned' }),
          // No cap anywhere: absent, not 0.
          task({ id: 'uncapped', updatedAt: 5, priority: 0 })
        ]
      })
    )
    const byId = new Map(snapshot.tasks.map((view) => [view.id, view]))
    expect(byId.get('root')).toMatchObject({
      paused: { reason: 'budget', at: 5 },
      priority: 2,
      issue,
      reviewed: { at: 6 },
      budgetUsd: 2,
      budgetCapUsd: 2,
      testStale: true
    })
    expect(byId.get('child')?.budgetCapUsd).toBe(2)
    // The settings' per-task cap fills in when the task has no own cap.
    const plain = buildOfficeSnapshot(input({ settings, tasks: [task({ id: 'plain', updatedAt: 1 })] }))
    expect(plain.tasks[0]?.budgetCapUsd).toBe(0.5)
    expect(byId.get('uncapped')?.budgetCapUsd).toBe(0.5)
    expect(byId.get('uncapped')?.priority).toBe(0)
    expect('paused' in (byId.get('uncapped') ?? {})).toBe(false)
    // No cap anywhere (0 = off): absent, not 0.
    const noCaps = buildOfficeSnapshot(
      input({ settings: defaultOfficeSettingsFile(), tasks: [task({ id: 'free', updatedAt: 1 })] })
    )
    expect('budgetCapUsd' in (noCaps.tasks[0] ?? {})).toBe(false)
  })

  it('adds up the developers spend of the local day', () => {
    const snapshot = buildOfficeSnapshot(
      input({
        tasks: [task({ id: 't', updatedAt: 10, developerSession: 'dev-1' })],
        turnsOf: (id) => (id === 'dev-1' ? [turn('dev-1', NOW - 1_000, 0.25), turn('dev-1', NOW, 0.5)] : []),
        now: NOW
      })
    )
    expect(snapshot.todayCostUsd).toBeCloseTo(0.75)
  })

  it('marks a developer the cleanup rule may close and passes the templates through', () => {
    const templates = [{ id: 'tpl-1', title: 'Dark mode', description: '', priority: 2 as const }]
    const snapshot = buildOfficeSnapshot(
      input({
        sessions: [session({ id: 'dev-1', name: 'Ada', officeRole: 'developer' })],
        cleanableDeveloperIds: ['dev-1'],
        templates
      })
    )
    expect(snapshot.developers[0]?.cleanable).toBe(true)
    expect(snapshot.templates).toEqual(templates)
    expect(buildOfficeSnapshot(input()).templates).toEqual([])
  })

  it('D120: passes the Tester criteria, review, PR, attempt, queued developer and brief path through, only when present', () => {
    const acceptance = ['Login works', 'Logout works']
    const review = { verdict: 'approve' as const, summary: 'LGTM', at: NOW, by: 'sa' as const }
    const pr = {
      url: 'https://github.com/o/r/pull/12',
      number: 12,
      state: 'open' as const,
      checks: 'pass' as const,
      checkedAt: NOW
    }
    const queuedDeveloper = { name: 'Ada', at: NOW }
    const snapshot = buildOfficeSnapshot(
      input({
        tasks: [
          task({ id: 'rich', updatedAt: 20, acceptance, review, pr, attempt: 2, queuedDeveloper, briefPath: 'C:\\briefs\\t.md' }),
          task({ id: 'plain', updatedAt: 10 })
        ]
      })
    )
    const byId = new Map(snapshot.tasks.map((view) => [view.id, view]))
    expect(byId.get('rich')).toMatchObject({
      acceptance,
      review,
      pr,
      attempt: 2,
      queuedDeveloper,
      briefPath: 'C:\\briefs\\t.md'
    })
    for (const key of ['acceptance', 'review', 'pr', 'attempt', 'queuedDeveloper', 'briefPath']) {
      expect(key in (byId.get('plain') ?? {}), key).toBe(false)
    }
  })

  it('D120: flags the 80% budget warning, but not at or over the cap', () => {
    const settings = { ...defaultOfficeSettingsFile(), budget: { perTaskUsd: 10, perDayUsd: 0 } }
    const turns: Readonly<Record<string, readonly TimelineTurn[]>> = {
      'dev-warn': [turn('dev-warn', NOW + 10, 8)],
      'dev-ok': [turn('dev-ok', NOW + 10, 7.99)],
      'dev-over': [turn('dev-over', NOW + 10, 10)]
    }
    const snapshot = buildOfficeSnapshot(
      input({
        settings,
        now: NOW + 100,
        turnsOf: (id) => turns[id] ?? [],
        tasks: [
          task({ id: 'warn', updatedAt: NOW + 100, status: 'in-progress', developerSession: 'dev-warn' }),
          task({ id: 'ok', updatedAt: NOW + 100, status: 'in-progress', developerSession: 'dev-ok' }),
          task({ id: 'over', updatedAt: NOW + 100, status: 'in-progress', developerSession: 'dev-over' })
        ]
      })
    )
    const byId = new Map(snapshot.tasks.map((view) => [view.id, view]))
    expect(byId.get('warn')?.budgetWarn).toBe(true)
    expect('budgetWarn' in (byId.get('ok') ?? {})).toBe(false)
    // At the cap the budget rule pauses the task; no warning flag.
    expect('budgetWarn' in (byId.get('over') ?? {})).toBe(false)
  })

  it('D120: shows the day cap in force and the developer slots, counting queued tasks when only running/max are passed', () => {
    const tasks = [
      task({ id: 'q1', updatedAt: 1, queuedDeveloper: { name: 'Ada', at: NOW } }),
      task({ id: 'q2', updatedAt: 2, queuedDeveloper: { name: 'Grace', at: NOW } }),
      task({ id: 'running', updatedAt: 3, developerSession: 'dev-1' })
    ]
    const slots = buildOfficeSnapshot(input({ tasks, developerSlots: { running: 1, max: 3 } }))
    expect(slots.developerSlots).toEqual({ running: 1, max: 3, queued: 2 })
    expect('todayCapUsd' in slots).toBe(false)

    const explicit = buildOfficeSnapshot(
      input({ dayCapUsd: 12.5, developerSlots: { running: 2, max: 0, queued: 0 } })
    )
    expect(explicit.todayCapUsd).toBe(12.5)
    expect(explicit.developerSlots).toEqual({ running: 2, max: 0, queued: 0 })

    // 0 = no cap: absent, like a missing input.
    expect('todayCapUsd' in buildOfficeSnapshot(input({ dayCapUsd: 0 }))).toBe(false)
    expect('developerSlots' in buildOfficeSnapshot(input())).toBe(false)
  })
})

describe('buildOfficeSnapshot auto recovery (D143)', () => {
  it('gives a stuck task the time of its next automatic step, and none while paused or on hold', () => {
    const stuck = { role: 'ba' as const, message: 'No progress for 6m; nudged the owner', at: NOW - 60_000, count: 1 }
    const snapshot = buildOfficeSnapshot(
      input({
        tasks: [
          task({ id: 't-1', updatedAt: NOW - 600_000, status: 'in-progress', stuck }),
          task({ id: 't-2', updatedAt: NOW, status: 'in-progress', stuck, paused: { reason: 'budget', at: NOW } }),
          task({ id: 't-3', updatedAt: NOW, status: 'in-progress' })
        ]
      })
    )
    const byId = new Map(snapshot.tasks.map((view) => [view.id, view]))
    expect(byId.get('t-1')?.autoCheckAt).toBe(NOW - 60_000 + 5 * 60_000)
    expect(byId.get('t-2')?.autoCheckAt).toBeUndefined()
    expect(byId.get('t-3')?.autoCheckAt).toBeUndefined()
  })
})
