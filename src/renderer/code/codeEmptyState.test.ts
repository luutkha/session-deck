import { describe, expect, it } from 'vitest'
import { codeEmptyCopy } from './codeEmptyState'

describe('codeEmptyCopy (D142)', () => {
  it('asks for a repository first when there is none', () => {
    const copy = codeEmptyCopy(0)
    expect(copy.action).toBe('add-repository')
    expect(copy.buttonLabel).toBe('Add repository')
  })

  it('offers a new worktree once a repository exists', () => {
    const copy = codeEmptyCopy(2)
    expect(copy.action).toBe('new-worktree')
    expect(copy.buttonLabel).toBe('New worktree')
  })
})
