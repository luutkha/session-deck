import { describe, expect, it, vi } from 'vitest'
import type { Session } from '../../shared/types'
import { closedBulkConfirm, filterClosed, foldText, removeInTurn } from './closedLogic'

const session = (id: string, name: string, cwd: string): Session =>
  ({ id, name, cwd, createdAt: 0, closedAt: 1 }) as unknown as Session

const list = [
  session('1', 'Billing fix', '/Users/me/work/billing'),
  session('2', 'Bản vẽ', '/Users/me/docs/plans'),
  session('3', 'Login page', 'C:\\work\\web')
]

describe('foldText (D123 #16)', () => {
  it('drops accents and case and collapses spaces', () => {
    expect(foldText('  Bản   Vẽ ')).toBe('ban ve')
  })
})

describe('filterClosed', () => {
  it('keeps everything for an empty query, in order', () => {
    expect(filterClosed(list, '  ')).toBe(list)
  })

  it('matches the name or the folder, every word, ignoring accents and case', () => {
    expect(filterClosed(list, 'billing').map((s) => s.id)).toEqual(['1'])
    expect(filterClosed(list, 'ban ve').map((s) => s.id)).toEqual(['2'])
    expect(filterClosed(list, 'web login').map((s) => s.id)).toEqual(['3'])
    expect(filterClosed(list, 'work').map((s) => s.id)).toEqual(['1', '3'])
    expect(filterClosed(list, 'nothing here')).toEqual([])
  })
})

describe('closedBulkConfirm', () => {
  it('says how many and that a delete is forever', () => {
    const del = closedBulkConfirm('delete', 3, false)
    expect(del.title).toBe('Delete 3 sessions')
    expect(del.message).toContain('all 3 closed sessions')
    expect(del.message).toContain('cannot be undone')
    expect(del.confirmLabel).toBe('Delete forever')
  })

  it('names a filtered list and a single session', () => {
    const restore = closedBulkConfirm('restore', 1, true)
    expect(restore.title).toBe('Restore 1 session')
    expect(restore.message).toContain('the 1 closed session that matches the search')
    expect(restore.confirmLabel).toBe('Restore')
  })
})

describe('removeInTurn', () => {
  it('removes one after another and goes on after a failure', async () => {
    const order: string[] = []
    const remove = vi.fn(async (id: string) => {
      order.push(id)
      if (id === 'b') throw new Error('gone')
    })
    await removeInTurn(['a', 'b', 'c'], remove)
    expect(order).toEqual(['a', 'b', 'c'])
  })
})
