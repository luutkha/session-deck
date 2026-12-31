import { describe, expect, it } from 'vitest'
import { createBlockedReason, moreOptionsSummary, recentFolders } from './newSessionQuick'

const s = (cwd: string, createdAt: number, lastActiveAt?: number) => ({ cwd, createdAt, ...(lastActiveAt !== undefined ? { lastActiveAt } : {}) })

describe('recentFolders (D142)', () => {
  it('lists distinct folders, most recently used first', () => {
    const list = recentFolders([s('C:/a', 1), s('C:/b', 2), s('C:/a', 3), s('C:/c', 0, 10)])
    expect(list).toEqual(['C:/c', 'C:/a', 'C:/b'])
  })

  it('treats folders that differ only by case or a trailing slash as one on Windows paths', () => {
    expect(recentFolders([s('C:/Repo/', 2), s('c:/repo', 1)])).toEqual(['C:/Repo/'])
  })

  it('skips empty folders and caps the list', () => {
    const many = Array.from({ length: 12 }, (_, i) => s(`C:/f${i}`, i))
    expect(recentFolders([s('  ', 99), ...many])).toHaveLength(8)
    expect(recentFolders(many, 3)).toEqual(['C:/f11', 'C:/f10', 'C:/f9'])
  })
})

describe('moreOptionsSummary (D142)', () => {
  const empty = { groupName: null, statusName: null, argsRaw: '', remoteControl: false, askPermissions: false }

  it('is empty for a plain form', () => {
    expect(moreOptionsSummary(empty)).toBe('Group, status, extra args')
  })

  it('names what is set', () => {
    const set = { groupName: 'Work', statusName: 'Review', argsRaw: ' --verbose ', remoteControl: true, askPermissions: false }
    expect(moreOptionsSummary(set)).toBe('Work · Review · --verbose · Remote Control')
  })

  it('names ask permissions', () => {
    expect(moreOptionsSummary({ ...empty, askPermissions: true })).toBe('Ask before tools')
  })
})

describe('createBlockedReason (D142)', () => {
  it('asks for a folder first', () => {
    expect(createBlockedReason({ folder: ' ', modelError: null, busy: false })).toBe('Pick a folder to create the session.')
  })
  it('points at a bad model', () => {
    expect(createBlockedReason({ folder: 'C:/x', modelError: 'bad', busy: false })).toBe('Fix the model name to create the session.')
  })
  it('is null when the form can be sent or while busy', () => {
    expect(createBlockedReason({ folder: 'C:/x', modelError: null, busy: false })).toBeNull()
    expect(createBlockedReason({ folder: '', modelError: null, busy: true })).toBeNull()
  })
})
