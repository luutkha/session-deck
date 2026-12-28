import { appendFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { isCompareRef } from '../../shared/types'
import { readCompareChoices, resolveCompareRef } from './compareRef'
import { discardHunk } from './discard'
import { addWorktree, cleanupTempDirs, git, makeRepo } from './testRepo'
import { readWorktreeChanges, type WorktreeRef } from './worktreeChanges'
import { readFileDiff } from './worktreeFileDiff'

const now = (): number => 1
let repo = ''
let mainSha = ''

beforeAll(() => {
  ;({ repo, mainSha } = makeRepo('compare'))
})
afterAll(() => cleanupTempDirs())

describe('compare refs (D123 #8)', () => {
  it('accepts branches, tags, shas and ~ / ^ forms; refuses options, ranges, reflog and spaces', () => {
    for (const ok of ['main', 'origin/main', 'v1.2.0', 'main~3', 'HEAD^', 'a'.repeat(40), 'feature/x-y_z']) expect(isCompareRef(ok)).toBe(true)
    for (const bad of ['', '-p', '--output=x', 'main..dev', 'main...dev', 'main@{1}', 'a b', 'x;rm', 'a'.repeat(201), 42]) expect(isCompareRef(bad)).toBe(false)
  })

  it('resolves a ref to its commit and refuses one git does not know', async () => {
    expect(await resolveCompareRef(repo, 'main')).toBe(mainSha)
    await expect(resolveCompareRef(repo, 'no-such-branch')).rejects.toThrow('"no-such-branch" is not a branch, tag or commit')
    await expect(resolveCompareRef(repo, '--all')).rejects.toThrow('is not a branch')
  })

  it('compares the worktree with the chosen ref instead of the base, and says so', async () => {
    const { dir, baseCommit } = addWorktree(repo, 'cmp-1', 'main')
    git(dir, 'tag', 'start')
    appendFileSync(path.join(dir, 'a.txt'), 'one\n')
    git(dir, 'commit', '-am', 'one')
    git(dir, 'tag', 'after-one')
    appendFileSync(path.join(dir, 'b.txt'), 'two\n')
    const wt: WorktreeRef = { id: 'w1', path: dir, baseBranch: 'main', baseCommit }
    const base = await readWorktreeChanges(wt, now)
    expect(base.files.map((f) => f.path)).toEqual(['a.txt', 'b.txt'])
    expect(base.compareRef).toBeUndefined()
    expect(base.baseBranch).toBe('main')
    const after = await readWorktreeChanges({ ...wt, compareRef: 'after-one' }, now)
    expect(after.files.map((f) => f.path)).toEqual(['b.txt'])
    expect(after.compareRef).toBe('after-one')
    const diff = await readFileDiff({ ...wt, compareRef: 'after-one' }, 'b.txt', after)
    expect(diff.diff).toContain('+two')
    // A ref that is gone is a readable error, not a crash.
    const gone = await readWorktreeChanges({ ...wt, compareRef: 'deleted-tag' }, now)
    expect(gone.error).toContain('"deleted-tag" is not a branch, tag or commit')
    // Hunk discard is refused while comparing with another ref.
    const refused = await discardHunk({ ...wt, compareRef: 'after-one' }, 'b.txt', 0, diff.diff.split('\n').find((l) => l.startsWith('@@')) ?? '', after)
    expect(refused.ok).toBe(false)
    expect(refused.error).toContain('only while comparing with the base')
  })

  it('lists branches, tags and the last commits for the picker', async () => {
    const { dir } = addWorktree(repo, 'cmp-2', 'main')
    git(dir, 'tag', 'v9')
    const choices = await readCompareChoices(dir, 'main', null)
    expect(choices.branches).toEqual(expect.arrayContaining(['main', 'cmp-2']))
    expect(choices.tags).toContain('v9')
    expect(choices.commits[0]?.sha).toMatch(/^[0-9a-f]{40}$/)
    expect(choices.commits[0]?.subject.length).toBeGreaterThan(0)
    expect(choices.baseBranch).toBe('main')
    expect(choices.compareRef).toBeNull()
  })
})
