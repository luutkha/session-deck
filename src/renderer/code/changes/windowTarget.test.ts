import { describe, expect, it } from 'vitest'
import type { RuntimeState, Session, StoreData } from '../../../shared/types'
import { pickTarget, targetSessions, toTarget } from './windowTarget'

const s = (id: string, extra: Partial<Session> = {}): Session => ({ id, name: id.toUpperCase(), cwd: '/w', createdAt: 1, groupId: null, statusId: null, notes: '', worktreeId: 'w1', agent: 'claude', ...extra } as Session)
const data = (sessions: Session[]): StoreData => ({ sessions } as unknown as StoreData)

describe('detached Changes window target (D151 #3)', () => {
  it('offers the agent sessions of the worktree, most recent first', () => {
    const list = targetSessions(data([
      s('a', { lastActiveAt: 5 }), s('b', { lastActiveAt: 9 }), s('sh', { agent: 'shell' }), s('j', { role: 'jarvis' }),
      s('gone', { closedAt: 3 }), s('other', { worktreeId: 'w2' }), s('oc', { agent: 'opencode', createdAt: 7 })
    ]), 'w1')
    expect(list.map((x) => x.id)).toEqual(['b', 'oc', 'a'])
    expect(targetSessions(null, 'w1')).toEqual([])
  })

  it('keeps the remembered session while it is offered, else the most recent', () => {
    const list = [s('b'), s('a')]
    expect(pickTarget(list, 'a')?.id).toBe('a')
    expect(pickTarget(list, 'gone')?.id).toBe('b')
    expect(pickTarget([], null)).toBeNull()
  })

  it('a target is active only while running and awake', () => {
    const rt = (run: string, sleeping?: boolean): RuntimeState => ({ sessionId: 'a', run, exitCode: null, attention: null, ...(sleeping !== undefined ? { sleeping } : {}) } as RuntimeState)
    expect(toTarget(s('a'), [rt('running')])).toEqual({ sessionId: 'a', agent: 'claude', active: true, name: 'A' })
    expect(toTarget(s('a'), [rt('running', true)]).active).toBe(false)
    expect(toTarget(s('a'), []).active).toBe(false)
  })
})
