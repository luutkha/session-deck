import { describe, expect, it, vi } from 'vitest'
import { createFolderBranchReader } from './folderBranch'

describe('createFolderBranchReader', () => {
  it('reads a folder once and reuses the answer within the TTL', async () => {
    let now = 1000
    const run = vi.fn(async (cwd: string) => (cwd === 'C:/repo' ? 'feat/notes' : null))
    const reader = createFolderBranchReader({ run, now: () => now, ttlMs: 5000 })
    expect(await reader.read('C:/repo')).toBe('feat/notes')
    now = 3000
    expect(await reader.read('C:/repo')).toBe('feat/notes')
    expect(run).toHaveBeenCalledTimes(1)
    now = 7000
    expect(await reader.read('C:/repo')).toBe('feat/notes')
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('caches null for a folder that is not a git repo and turns a throwing run into null', async () => {
    const run = vi.fn(async (cwd: string): Promise<string | null> => {
      if (cwd === 'C:/boom') throw new Error('no git')
      return null
    })
    const reader = createFolderBranchReader({ run, now: () => 0 })
    expect(await reader.read('C:/plain')).toBeNull()
    expect(await reader.read('C:/plain')).toBeNull()
    expect(await reader.read('C:/boom')).toBeNull()
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('drops the oldest cache entry past the cap', async () => {
    const run = vi.fn(async (cwd: string) => cwd)
    const reader = createFolderBranchReader({ run, now: () => 0, ttlMs: 0 })
    for (let i = 0; i < 205; i++) await reader.read(`C:/r${i}`)
    expect(run).toHaveBeenCalledTimes(205)
    await reader.read('C:/r204')
    expect(run).toHaveBeenCalledTimes(206)
  })
})
