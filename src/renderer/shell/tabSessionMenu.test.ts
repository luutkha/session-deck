import { describe, expect, it, vi } from 'vitest'
import type { RuntimeState, Session, StoreData } from '../../shared/types'
import { buildTabSessionItems, type TabSessionMenuContext } from './tabSessionMenu'
import { registerSidebarHost } from '../Sidebar/sidebarHost'

const s = (id: string, extra: Partial<Session> = {}): Session =>
  ({ id, name: id, cwd: '/w', groupId: null, statusId: null, order: 0, createdAt: 1, claudeArgs: [], ...extra } as Session)

function ctx(over: Partial<TabSessionMenuContext> = {}, sessions: Session[] = [s('a'), s('b', { groupId: 'g' })]): TabSessionMenuContext {
  const data = { version: 1, sessions, groups: [{ id: 'g', name: 'G', collapsed: false }], statuses: [], groupOrder: ['g'] } as unknown as StoreData
  const runtime = new Map<string, RuntimeState>([['a', { sessionId: 'a', run: 'running', exitCode: null, attention: null } as RuntimeState]])
  return {
    data, runtime, mode: 'ops',
    actions: { setSessionStatus: vi.fn(async () => undefined), moveSession: vi.fn(async () => undefined) },
    wake: vi.fn(), forkSession: vi.fn(), viewChanges: vi.fn(), moveToCode: vi.fn(),
    ...over
  }
}
const handlers = { startRename: vi.fn(), close: vi.fn() }

describe('buildTabSessionItems (D154)', () => {
  it('gives the sidebar card rows for an Ops session: groups, sleep, fork, move to Code', () => {
    const c = ctx()
    const items = buildTabSessionItems(c, 'a', handlers)!
    expect(items.groups.map((g) => g.id)).toEqual(['g'])
    expect(items.canSleep).toBe(true)
    expect(items.onFork).toBeDefined()
    expect(items.moveToCodeId).toBe('a')
    expect(items.onViewChanges).toBeUndefined()
    items.onRename()
    expect(handlers.startRename).toHaveBeenCalled()
    items.onMoveToGroup('g')
    expect(c.actions.moveSession).toHaveBeenCalledWith('a', 'g', 1) // at the end of the group (b is in it)
  })

  it('Code mode: no groups, no move to Code, View changes for a worktree session', () => {
    const items = buildTabSessionItems(ctx({ mode: 'code' }, [s('w', { worktreeId: 'wt' })]), 'w', handlers)!
    expect(items.groups).toEqual([])
    expect(items.moveToCodeId).toBeUndefined()
    expect(items.onViewChanges).toBeDefined()
  })

  it('a Shell session cannot be forked; a gone session gives no rows', () => {
    expect(buildTabSessionItems(ctx({}, [s('sh', { agent: 'shell' })]), 'sh', handlers)!.onFork).toBeUndefined()
    expect(buildTabSessionItems(ctx(), 'missing', handlers)).toBeNull()
  })

  it('Remove and New group go through the sidebar on screen', () => {
    const host = { requestRemoveSession: vi.fn(), createGroupAndMove: vi.fn() }
    const off = registerSidebarHost(host)
    const items = buildTabSessionItems(ctx(), 'a', handlers)!
    items.onRemoveSession()
    items.onNewGroupAndMove()
    expect(host.requestRemoveSession).toHaveBeenCalledWith('a')
    expect(host.createGroupAndMove).toHaveBeenCalledWith('a')
    off()
  })
})
