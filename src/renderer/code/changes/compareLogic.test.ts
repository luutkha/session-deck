import { describe, expect, it } from 'vitest'
import type { CompareChoices, WorktreeChanges } from '../../../shared/types'
import { compareLabel, compareOptions, shortRef, typedRef } from './compareLogic'

const SHA = 'abcdef0123456789abcdef0123456789abcdef01'
const changes = (extra: Partial<WorktreeChanges>): WorktreeChanges => ({ worktreeId: 'w', files: [], truncated: false, additions: 0, deletions: 0, computedAt: 1, ...extra })
const choices: CompareChoices = { baseBranch: 'main', compareRef: null, branches: ['main', 'dev', 'origin/main'], tags: ['v1'], commits: [{ sha: SHA, subject: 'Fix login' }] }

describe('Compare picker (D123 #8)', () => {
  it('labels what the list is compared with', () => {
    expect(compareLabel(null)).toBe('Compared with the base')
    expect(compareLabel(changes({ baseBranch: 'main' }))).toBe('Compared with base (main)')
    expect(compareLabel(changes({ baseBranch: 'main', compareRef: 'dev' }))).toBe('Compared with dev')
    expect(compareLabel(changes({ compareRef: SHA }))).toBe('Compared with abcdef0')
    expect(shortRef('dev')).toBe('dev')
  })

  it('offers branches (not the base), tags and commits, filtered by the typed text', () => {
    expect(compareOptions(choices, '').map((o) => o.ref)).toEqual(['dev', 'origin/main', 'v1', SHA])
    expect(compareOptions(choices, 'LOGIN').map((o) => o.label)).toEqual(['abcdef0 Fix login'])
    expect(compareOptions(choices, 'orig').map((o) => o.group)).toEqual(['Branches'])
    expect(compareOptions(null, '')).toEqual([])
  })

  it('Enter takes a typed ref only when git could read it as one revision', () => {
    expect(typedRef(' main~2 ')).toBe('main~2')
    expect(typedRef('-x')).toBeNull()
    expect(typedRef('a..b')).toBeNull()
    expect(typedRef('')).toBeNull()
  })
})
