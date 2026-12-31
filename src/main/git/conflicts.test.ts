import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { abortOperation, continueOperation, markConflictResolved, readConflictFile, readConflictOperation, writeConflictPicks } from './conflicts'
import { addWorktree, cleanupTempDirs, git, makeRepo } from './testRepo'
import { readWorktreeChanges, type WorktreeRef } from './worktreeChanges'

const now = (): number => 1
afterAll(() => cleanupTempDirs())

/** A worktree whose branch and main both changed a.txt line 2 and its branch deleted b.txt that main edited; merging main stops. */
function conflictedMerge(label: string): WorktreeRef {
  const { repo } = makeRepo(label)
  const { dir, baseCommit } = addWorktree(repo, `${label}-wt`, 'main')
  writeFileSync(path.join(repo, 'a.txt'), 'a.txt line 1\nfrom main\nline 3\n')
  writeFileSync(path.join(repo, 'b.txt'), 'b edited on main\n')
  git(repo, 'commit', '-qam', 'main side')
  writeFileSync(path.join(dir, 'a.txt'), 'a.txt line 1\nfrom branch\nline 3\n')
  git(dir, 'rm', '-q', 'b.txt')
  git(dir, 'commit', '-qam', 'branch side')
  try { git(dir, 'merge', 'main') } catch { /* stops on conflicts */ }
  return { id: label, path: dir, baseBranch: 'main', baseCommit }
}

describe('conflicts (D151 #9)', () => {
  it('lists conflicted files with the merge in progress', async () => {
    const wt = conflictedMerge('cf-list')
    expect(await readConflictOperation(wt.path)).toBe('merge')
    const changes = await readWorktreeChanges(wt, now)
    expect(changes.operation).toBe('merge')
    expect(changes.files.filter((f) => f.conflict === true).map((f) => f.path).sort()).toEqual(['a.txt', 'b.txt'])
  })

  it('reads a conflicted file, writes picks, marks it resolved, then commits the merge', async () => {
    const wt = conflictedMerge('cf-flow')
    let changes = await readWorktreeChanges(wt, now)
    const file = await readConflictFile(wt, 'a.txt', changes)
    expect(file.text).toContain('<<<<<<<')
    await expect(readConflictFile(wt, 'c.txt', changes)).rejects.toThrow('no conflict')
    // Marking resolved while markers remain is refused.
    expect((await markConflictResolved(wt, 'a.txt', 'keep', changes)).error).toContain('markers are still in the file')
    expect(await writeConflictPicks(wt, 'a.txt', ['theirs'], changes)).toEqual({ ok: true })
    expect(readFileSync(path.join(wt.path, 'a.txt'), 'utf8')).toBe('a.txt line 1\nfrom main\nline 3\n')
    // A stale pick list (wrong block count) changes nothing.
    expect((await writeConflictPicks(wt, 'a.txt', ['ours'], changes)).error).toContain('changed since it was shown')
    expect(await markConflictResolved(wt, 'a.txt', 'keep', changes)).toEqual({ ok: true })
    // b.txt was deleted on our side: git leaves their version without markers; Continue is refused while it is unmerged.
    changes = await readWorktreeChanges(wt, now)
    expect((await readConflictFile(wt, 'b.txt', changes)).text).toBe('b edited on main\n')
    expect((await continueOperation(wt, changes)).error).toContain('Resolve every conflicted file first')
    expect(await markConflictResolved(wt, 'b.txt', 'delete', changes)).toEqual({ ok: true })
    changes = await readWorktreeChanges(wt, now)
    expect(changes.files.some((f) => f.conflict === true)).toBe(false)
    expect(await continueOperation(wt, changes)).toEqual({ ok: true })
    expect(await readConflictOperation(wt.path)).toBeNull()
    expect(git(wt.path, 'log', '-1', '--format=%P').split(' ')).toHaveLength(2)
    expect(existsSync(path.join(wt.path, 'b.txt'))).toBe(false)
  })

  it('Abort puts the worktree back; with nothing in progress both are refused', async () => {
    const wt = conflictedMerge('cf-abort')
    const before = git(wt.path, 'rev-parse', 'HEAD')
    expect(await abortOperation(wt)).toEqual({ ok: true })
    expect(await readConflictOperation(wt.path)).toBeNull()
    expect(git(wt.path, 'rev-parse', 'HEAD')).toBe(before)
    expect(readFileSync(path.join(wt.path, 'a.txt'), 'utf8')).toContain('from branch')
    const clean = await readWorktreeChanges(wt, now)
    expect(clean.operation).toBeUndefined()
    expect((await abortOperation(wt)).error).toContain('No merge, rebase')
    expect((await continueOperation(wt, clean)).error).toContain('No merge, rebase')
  })

  it('a rebase stopped on a conflict is seen and continues without an editor', async () => {
    const { repo } = makeRepo('cf-rebase')
    const { dir, baseCommit } = addWorktree(repo, 'cf-rebase-wt', 'main')
    writeFileSync(path.join(repo, 'a.txt'), 'main\n')
    git(repo, 'commit', '-qam', 'main')
    writeFileSync(path.join(dir, 'a.txt'), 'branch\n')
    git(dir, 'commit', '-qam', 'branch')
    try { git(dir, 'rebase', 'main') } catch { /* stops */ }
    const wt: WorktreeRef = { id: 'r', path: dir, baseBranch: 'main', baseCommit }
    let changes = await readWorktreeChanges(wt, now)
    expect(changes.operation).toBe('rebase')
    expect(await writeConflictPicks(wt, 'a.txt', ['both'], changes)).toEqual({ ok: true })
    expect(await markConflictResolved(wt, 'a.txt', 'keep', changes)).toEqual({ ok: true })
    changes = await readWorktreeChanges(wt, now)
    expect(await continueOperation(wt, changes)).toEqual({ ok: true })
    expect(await readConflictOperation(dir)).toBeNull()
    expect(readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('main\nbranch\n')
  })
})
