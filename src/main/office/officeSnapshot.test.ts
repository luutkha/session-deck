import { describe, expect, it } from 'vitest'
import type { OfficeAdvisorRole, OfficeQuestion } from '../../shared/officeTypes'
import type { RuntimeState, Session } from '../../shared/types'
import type { OfficeTask } from './officeContract'
import { buildOfficeSnapshot, officeStateText, type OfficeSnapshotInput } from './officeSnapshot'

const NOW = 1_000_000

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
    ...partial
  }
}

function question(partial: Partial<OfficeQuestion> & Pick<OfficeQuestion, 'id' | 'status' | 'createdAt'>): OfficeQuestion {
  return { task: 'T1', askedBy: 'techlead', text: partial.id, context: '', ...partial }
}

const TITLES: Readonly<Record<OfficeAdvisorRole, string>> = {
  ba: 'Business Analyst',
  sa: 'Solution Architect',
  techlead: 'Tech Lead',
  dba: 'Database Administrator'
}

function input(overrides: Partial<OfficeSnapshotInput> = {}): OfficeSnapshotInput {
  return {
    sessions: [],
    runtimeOf: () => undefined,
    tasks: [],
    questions: [],
    settings: { hubRoot: '', questionHubPath: '', model: '' },
    resolvedHubRoot: 'C:\\hubs',
    resolvedQuestionHubPath: 'C:\\questions.json',
    templateTitle: (role) => TITLES[role],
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
      session: { sessionId: 'a-tl', name: 'TL', state: 'stopped' }
    })
    expect(snapshot.advisors[2]).toEqual({ role: 'sa', title: 'Solution Architect' })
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
    expect(snapshot.advisors[1].session).toEqual({ sessionId: 'new', name: 'New', state: 'idle' })
  })

  it('falls back to a closed adviser session when it is the only one', () => {
    const snapshot = buildOfficeSnapshot(
      input({ sessions: [session({ id: 'b', name: 'B', officeRole: 'ba', closedAt: NOW })] })
    )
    expect(snapshot.advisors[1].session).toEqual({ sessionId: 'b', name: 'B', state: 'closed' })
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
    expect(snapshot.developers).toEqual([{ sessionId: 'dev', name: 'Ada', state: 'working', taskId: 'active' }])
  })

  it('sorts tasks newest updated first and drops store fields the view does not need', () => {
    const snapshot = buildOfficeSnapshot(
      input({
        tasks: [
          task({ id: 'old', updatedAt: 10 }),
          task({ id: 'new', updatedAt: 30, status: 'review', developerSession: 'dev', notes: ['n'] }),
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
      updatedAt: 30
    })
    expect('createdAt' in snapshot.tasks[0]).toBe(false)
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
    const settings = { hubRoot: 'C:\\custom', questionHubPath: 'C:\\q.json', model: 'x' }
    const snapshot = buildOfficeSnapshot(input({ settings }))
    expect(snapshot.settings).toBe(settings)
    expect(snapshot.resolvedHubRoot).toBe('C:\\hubs')
    expect(snapshot.resolvedQuestionHubPath).toBe('C:\\questions.json')
  })
})
