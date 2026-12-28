import { describe, expect, it } from 'vitest'
import type { GitRun } from './gitRunner'
import type { GhRun } from './pullRequest'
import { readWorktreePr } from './prStatus'

const wt = { id: 'w1', path: '/repo/wt' }
const now = (): number => 42

function git(opts: { head?: string; upstream?: string; remotes?: string[]; url?: string }): GitRun {
  return async (args) => {
    const out = (stdout: string) => ({ stdout, stderr: '', code: 0 })
    if (args[0] === 'symbolic-ref') return opts.head === undefined ? { stdout: '', stderr: '', code: 1 } : out(opts.head + '\n')
    if (args[0] === 'for-each-ref') return out((opts.upstream ?? '') + '\n')
    if (args[0] === 'remote' && args.length === 1) return out((opts.remotes ?? []).join('\n'))
    if (args[0] === 'remote' && args[1] === 'get-url') return out((opts.url ?? '') + '\n')
    throw new Error('unexpected ' + args.join(' '))
  }
}

const ghJson = (json: unknown): GhRun => async () => ({ code: 0, stdout: JSON.stringify(json), stderr: '' })
const ready = async (): Promise<boolean> => true
const GH = { head: 'feat', remotes: ['origin'], url: 'git@github.com:me/app.git' }

describe('worktree PR status (D123)', () => {
  it('reads the PR of the branch with its checks, title and draft flag', async () => {
    const calls: string[][] = []
    const gh: GhRun = async (args) => { calls.push([...args]); return ghJson({ url: 'https://github.com/me/app/pull/7', number: 7, state: 'OPEN', title: 'Add login', isDraft: true, statusCheckRollup: [{ name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' }, { name: 'test', status: 'IN_PROGRESS' }] })(args, '') }
    const status = await readWorktreePr(wt, { ghReady: ready, gh, run: git(GH), now })
    expect(status).toEqual({ worktreeId: 'w1', checkedAt: 42, pr: { url: 'https://github.com/me/app/pull/7', number: 7, state: 'open', checks: 'fail', failing: ['lint'], checkedAt: 42, title: 'Add login', draft: true } })
    expect(calls[0]?.slice(0, 3)).toEqual(['pr', 'view', 'feat'])
  })

  it('gives a reason instead of a PR: detached, not GitHub, no gh, no PR, gh error', async () => {
    const gh = ghJson({})
    expect((await readWorktreePr(wt, { ghReady: ready, gh, run: git({ ...GH, head: undefined }), now })).reason).toBe('no-branch')
    expect((await readWorktreePr(wt, { ghReady: ready, gh, run: git({ ...GH, url: 'https://gitlab.com/me/app.git' }), now })).reason).toBe('not-github')
    expect((await readWorktreePr(wt, { ghReady: ready, gh, run: git({ head: 'feat', remotes: [] }), now })).reason).toBe('not-github')
    expect((await readWorktreePr(wt, { ghReady: async () => false, gh, run: git(GH), now })).reason).toBe('no-gh')
    const none: GhRun = async () => ({ code: 1, stdout: '', stderr: 'no pull requests found for branch "feat"' })
    expect(await readWorktreePr(wt, { ghReady: ready, gh: none, run: git(GH), now })).toEqual({ worktreeId: 'w1', checkedAt: 42, pr: null, reason: 'none' })
    const broken: GhRun = async () => ({ code: 1, stdout: '', stderr: 'HTTP 502\nmore' })
    expect(await readWorktreePr(wt, { ghReady: ready, gh: broken, run: git(GH), now })).toMatchObject({ pr: null, reason: 'error', error: 'HTTP 502' })
    expect((await readWorktreePr(wt, { ghReady: ready, gh: ghJson({ number: 'x' }), run: git(GH), now })).reason).toBe('error')
  })

  it('uses the upstream remote first', async () => {
    const seen: string[] = []
    const run: GitRun = async (args, o) => { if (args[0] === 'remote' && args[1] === 'get-url') seen.push(String(args[2])); return git({ ...GH, upstream: 'fork', remotes: ['origin', 'fork'] })(args, o) }
    await readWorktreePr(wt, { ghReady: ready, gh: ghJson({ url: 'u', number: 1, state: 'MERGED' }), run, now })
    expect(seen).toEqual(['fork'])
  })
})
