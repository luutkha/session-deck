import { describe, expect, it } from 'vitest'
import type { Session, StoreData } from './types'
import { applyStorePatch, diffStore, isEmptyPatch } from './storePatch'

const s = (id: string, extra: Partial<Session> = {}): Session => ({ id, name: id, cwd: '/w', groupId: null, statusId: null, order: 0, createdAt: 1, claudeArgs: [], ...extra } as Session)
const data = (sessions: Session[], extra: Partial<StoreData> = {}): StoreData => ({ version: 1, sessions, groups: [], statuses: [], groupOrder: [], ...extra } as StoreData)

describe('store patches (D123 Wave 5 M4)', () => {
  it('sends only the changed session and nothing else', () => {
    const a = s('a'); const b = s('b')
    const prev = data([a, b])
    const next = { ...prev, sessions: [a, { ...b, name: 'B2' }] }
    const patch = diffStore(prev, next, 3, 4)
    expect(patch).toEqual({ rev: 4, base: 3, upsert: [{ ...b, name: 'B2' }], remove: [], top: {} })
    const applied = applyStorePatch(prev, patch)
    expect(applied).toEqual(next)
    expect(applied.sessions[0]).toBe(a)
  })

  it('handles add, remove, reorder and top-level parts', () => {
    const a = s('a'); const b = s('b'); const c = s('c')
    const prev = data([a, b, c])
    const groups = [{ id: 'g', name: 'G', collapsed: false }]
    const next = { ...prev, sessions: [c, a, s('d')], groups }
    const patch = diffStore(prev, next, 0, 1)
    expect(patch.remove).toEqual(['b'])
    expect(patch.upsert.map((x) => x.id)).toEqual(['d'])
    expect(patch.order).toEqual(['c', 'a', 'd'])
    expect(patch.top).toEqual({ groups })
    expect(applyStorePatch(prev, patch)).toEqual(next)
  })

  it('a removed top-level key is removed; an unchanged store is an empty patch', () => {
    const prev = data([s('a')], { repos: [] } as Partial<StoreData>)
    const next = { ...prev } as Record<string, unknown>
    delete next.repos
    const patch = diffStore(prev, next as unknown as StoreData, 0, 1)
    expect('repos' in applyStorePatch(prev, patch)).toBe(false)
    expect(isEmptyPatch(diffStore(prev, prev, 1, 2))).toBe(true)
  })
})
