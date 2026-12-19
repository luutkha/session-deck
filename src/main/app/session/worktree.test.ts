// Code mode (D88): the worktrees and their sessions, and the move of a session into a worktree (and back into
// Ops). The folder of a worktree session is always the worktree folder.

import { describe, it, expect, vi, afterEach } from 'vitest'
import { resolve } from 'node:path'
import type { Session } from '../../../shared/types'
import { addWorktree, cleanupCodeTempDirs, codeHarness, codeTempDir } from './testHelpers.code'

afterEach(async () => {
  await cleanupCodeTempDirs()
  vi.restoreAllMocks()
})

describe('removeWorktree and removeRepo', () => {
  async function twoWorktreesWithOps() {
    const h = codeHarness()
    const first = await addWorktree(h.store, 'first')
    const second = await addWorktree(h.store, 'second')
    const inFirst = h.controller.createSession({ cwd: first.path, worktreeId: first.worktreeId, agent: 'shell' })
    const inSecond = h.controller.createSession({ cwd: second.path, worktreeId: second.worktreeId, agent: 'shell' })
    const ops = h.controller.createSession({ cwd: await codeTempDir() })
    return { h, first, second, inFirst, inSecond, ops }
  }

  it('removeWorktree stops and removes that worktree\'s sessions only', async () => {
    const { h, first, second, inFirst, inSecond, ops } = await twoWorktreesWithOps()
    h.controller.removeWorktree(first.worktreeId)
    expect(h.pty.killed).toContain(inFirst.id)
    expect(h.store.getWorktree(first.worktreeId)).toBeUndefined()
    const ids = h.store.get().sessions.map((s: Session) => s.id)
    expect(ids).toEqual([inSecond.id, ops.id])
    expect(h.store.getWorktree(second.worktreeId)).toBeDefined()
  })

  it('removeRepo removes each of its worktrees with their sessions, and the repo', async () => {
    const { h, first, inFirst, inSecond, ops } = await twoWorktreesWithOps()
    h.controller.removeRepo(first.repoId)
    expect(h.store.getRepo(first.repoId)).toBeUndefined()
    expect(h.store.get().worktrees?.map((w) => w.repoId)).not.toContain(first.repoId)
    expect(h.pty.killed).toContain(inFirst.id)
    expect(h.store.get().sessions.map((s: Session) => s.id)).not.toContain(inFirst.id)
    expect(h.store.get().sessions.map((s: Session) => s.id)).toEqual(expect.arrayContaining([inSecond.id, ops.id]))
  })

  it('an unknown worktree or repo id changes nothing', async () => {
    const { h, ops } = await twoWorktreesWithOps()
    const before = h.store.get()
    h.controller.removeWorktree('missing')
    h.controller.removeRepo('missing')
    expect(h.store.get()).toEqual(before)
    expect(h.store.get().sessions.map((s: Session) => s.id)).toContain(ops.id)
  })
})

describe('moveToWorktree (D88)', () => {
  it('restarts a running shell session in the worktree, keeps its card, and leaves its Ops group', async () => {
    const h = codeHarness()
    const wt = await addWorktree(h.store, 'target')
    const group = h.store.createGroup('Work')
    const session = h.controller.createSession({ cwd: await codeTempDir(), agent: 'shell', name: 'Keep me', groupId: group.id })
    const moved = h.controller.moveToWorktree(session.id, wt.worktreeId)
    expect(moved).toMatchObject({ id: session.id, name: 'Keep me', cwd: wt.path, worktreeId: wt.worktreeId, groupId: null })
    expect(h.pty.killed).toContain(session.id)
    expect(h.pty.starts.at(-1)?.cwd).toBe(wt.path)
    expect(h.runtime.get(session.id)?.run).toBe('running')
  })

  it('a Claude session starts a NEW conversation in the worktree (new --session-id, never --resume of the old one)', async () => {
    const h = codeHarness()
    const wt = await addWorktree(h.store, 'target')
    const session = h.controller.createSession({ cwd: await codeTempDir(), agent: 'claude' })
    const oldConversation = session.claudeSessionId
    expect(oldConversation).toBeDefined()
    h.controller.moveToWorktree(session.id, wt.worktreeId)
    const started = h.pty.starts.at(-1)
    expect(started?.cwd).toBe(wt.path)
    expect(started?.internalArgs).not.toContain('--resume')
    expect(started?.internalArgs).toContain('--session-id')
    const after = h.store.get().sessions.find((s: Session) => s.id === session.id)
    expect(after?.claudeSessionId).toBeDefined()
    expect(after?.claudeSessionId).not.toBe(oldConversation)
  })

  it('a closed session only changes folder: nothing starts', async () => {
    const h = codeHarness()
    const wt = await addWorktree(h.store, 'target')
    const session = h.controller.createSession({ cwd: await codeTempDir(), agent: 'shell' })
    h.controller.closeSession(session.id)
    const startsBefore = h.pty.starts.length
    h.controller.moveToWorktree(session.id, wt.worktreeId)
    expect(h.pty.starts.length).toBe(startsBefore)
    expect(h.store.get().sessions.find((s: Session) => s.id === session.id)?.worktreeId).toBe(wt.worktreeId)
  })

  it('moveToOps sends a Code session back to a folder and restarts it there', async () => {
    const h = codeHarness()
    const wt = await addWorktree(h.store, 'target')
    const folder = await codeTempDir()
    const session = h.controller.createSession({ cwd: wt.path, worktreeId: wt.worktreeId, agent: 'shell' })
    const back = h.controller.moveToOps(session.id, folder, null)
    expect(back.worktreeId).toBeUndefined()
    expect(resolve(back.cwd)).toBe(resolve(folder))
    expect(h.pty.starts.at(-1)?.cwd).toBe(resolve(folder))
    expect(() => h.controller.moveToOps(session.id, folder, null)).toThrow('not a Code session')
  })

  it('refuses an unknown session or worktree, a session already there, and changes nothing', async () => {
    const h = codeHarness()
    const wt = await addWorktree(h.store, 'target')
    const session = h.controller.createSession({ cwd: await codeTempDir(), agent: 'shell' })
    expect(() => h.controller.moveToWorktree('missing', wt.worktreeId)).toThrow('Unknown session')
    expect(() => h.controller.moveToWorktree(session.id, 'missing')).toThrow('Worktree not found')
    h.controller.moveToWorktree(session.id, wt.worktreeId)
    const before = h.store.get()
    expect(() => h.controller.moveToWorktree(session.id, wt.worktreeId)).toThrow('already in this worktree')
    expect(h.store.get()).toEqual(before)
  })
})
