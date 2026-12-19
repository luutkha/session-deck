import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createLinkStatusReader, e2eLinkStatusRun, statusFromGitHubJson, statusFromGitLabJson, type LinkStatusRun, type ToolResult } from './linkStatus'

const GH_URL = 'https://github.com/acme/app/pull/12'
const GL_URL = 'https://gitlab.com/acme/app/-/merge_requests/7'
const now = 1_700_000_000_000

describe('statusFromGitHubJson', () => {
  it('reads an open PR with passing checks and an approval', () => {
    const status = statusFromGitHubJson({
      url: GH_URL, number: 12, state: 'OPEN', isDraft: false, reviewDecision: 'APPROVED',
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }]
    }, GH_URL, now)
    expect(status).toEqual({ url: GH_URL, ok: true, state: 'open', checks: 'passing', review: 'approved', checkedAt: now })
  })

  it('marks a draft PR and keeps failing check names', () => {
    const status = statusFromGitHubJson({
      url: GH_URL, number: 12, state: 'OPEN', isDraft: true, reviewDecision: 'CHANGES_REQUESTED',
      statusCheckRollup: [
        { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' },
        { __typename: 'StatusContext', context: 'build', state: 'ERROR' },
        { __typename: 'CheckRun', name: 'test', status: 'IN_PROGRESS', conclusion: null }
      ]
    }, GH_URL, now)
    expect(status).toMatchObject({ ok: true, state: 'draft', checks: 'failing', review: 'changes', failing: ['lint', 'build'] })
  })

  it('reports pending checks, merged/closed states and review required', () => {
    const pending = statusFromGitHubJson({
      url: GH_URL, number: 12, state: 'OPEN', isDraft: false, reviewDecision: 'REVIEW_REQUIRED',
      statusCheckRollup: [{ __typename: 'StatusContext', context: 'ci', state: 'PENDING' }]
    }, GH_URL, now)
    expect(pending).toMatchObject({ state: 'open', checks: 'pending', review: 'required' })
    expect(statusFromGitHubJson({ url: GH_URL, number: 12, state: 'MERGED', isDraft: false, statusCheckRollup: [] }, GH_URL, now))
      .toMatchObject({ state: 'merged', checks: 'none' })
    expect(statusFromGitHubJson({ url: GH_URL, number: 12, state: 'CLOSED', statusCheckRollup: null }, GH_URL, now))
      .toMatchObject({ state: 'closed', checks: 'none' })
  })

  it('throws on a bad shape', () => {
    expect(() => statusFromGitHubJson(null, GH_URL, now)).toThrow('returned no pull request')
    expect(() => statusFromGitHubJson({ state: 'WEIRD' }, GH_URL, now)).toThrow('unknown state')
    expect(() => statusFromGitHubJson({ state: 'OPEN', statusCheckRollup: 'x' }, GH_URL, now)).toThrow('bad shape')
  })
})

describe('statusFromGitLabJson', () => {
  it('reads opened, draft, merged and closed merge requests with the pipeline verdict', () => {
    expect(statusFromGitLabJson({ state: 'opened', draft: false, pipeline: { status: 'success' } }, GL_URL, now))
      .toEqual({ url: GL_URL, ok: true, state: 'open', checks: 'passing', checkedAt: now })
    expect(statusFromGitLabJson({ state: 'opened', draft: true, pipeline: { status: 'running' } }, GL_URL, now))
      .toMatchObject({ state: 'draft', checks: 'pending' })
    expect(statusFromGitLabJson({ state: 'opened', work_in_progress: true, pipeline: { status: 'failed' } }, GL_URL, now))
      .toMatchObject({ state: 'draft', checks: 'failing' })
    expect(statusFromGitLabJson({ state: 'merged', pipeline: null }, GL_URL, now)).toMatchObject({ state: 'merged', checks: 'none' })
    expect(statusFromGitLabJson({ state: 'closed', head_pipeline: { status: 'canceled' } }, GL_URL, now)).toMatchObject({ state: 'closed', checks: 'failing' })
    expect(statusFromGitLabJson({ state: 'opened', pipeline: { status: 'skipped' } }, GL_URL, now)).toMatchObject({ checks: 'none' })
  })

  it('throws on a bad shape', () => {
    expect(() => statusFromGitLabJson('x', GL_URL, now)).toThrow('returned no merge request')
    expect(() => statusFromGitLabJson({ state: 'nope' }, GL_URL, now)).toThrow('unknown state')
  })
})

function fakeRun(handler: (tool: string, args: readonly string[], cwd: string) => ToolResult | Promise<ToolResult>): { run: LinkStatusRun; calls: Array<{ tool: string; args: readonly string[]; cwd: string }> } {
  const calls: Array<{ tool: string; args: readonly string[]; cwd: string }> = []
  const run: LinkStatusRun = async (tool, args, cwd) => {
    calls.push({ tool, args, cwd })
    return handler(tool, args, cwd)
  }
  return { run, calls }
}

describe('createLinkStatusReader', () => {
  it('asks gh for a GitHub PR and glab for a GitLab MR, skipping other URLs and duplicates', async () => {
    const { run, calls } = fakeRun((tool) => ({
      code: 0,
      stdout: tool === 'gh'
        ? JSON.stringify({ url: GH_URL, number: 12, state: 'OPEN', isDraft: false, statusCheckRollup: [] })
        : JSON.stringify({ state: 'opened', pipeline: { status: 'success' } }),
      stderr: ''
    }))
    const reader = createLinkStatusReader({ run, now: () => now })
    const statuses = await reader.read(['https://acme.atlassian.net/browse/JIRA-1', GH_URL, GH_URL, GL_URL], 'C:/work/app')
    expect(statuses.map((s) => [s.url, s.state, s.checks])).toEqual([
      [GH_URL, 'open', 'none'],
      [GL_URL, 'open', 'passing']
    ])
    expect(calls).toHaveLength(2)
    expect(calls[0]).toEqual({ tool: 'gh', args: ['pr', 'view', GH_URL, '--json', 'url,number,state,isDraft,statusCheckRollup,reviewDecision'], cwd: 'C:/work/app' })
    expect(calls[1]).toEqual({ tool: 'glab', args: ['mr', 'view', GL_URL, '--output', 'json'], cwd: 'C:/work/app' })
  })

  it('turns a missing CLI, a timeout, a sign-in error and bad JSON into an unavailable status', async () => {
    const answers: Record<string, ToolResult> = {
      [GH_URL]: { code: -1, stdout: '', stderr: '' },
      [GL_URL]: { code: -1, stdout: '', stderr: '' }
    }
    const reader = createLinkStatusReader({ run: fakeRun((_tool, args) => answers[args[2]]).run, now: () => now })
    const missing = await reader.read([GH_URL, GL_URL], 'C:/work/app')
    expect(missing).toEqual([
      { url: GH_URL, ok: false, reason: 'GitHub CLI (gh) is not installed.', checkedAt: now },
      { url: GL_URL, ok: false, reason: 'GitLab CLI (glab) is not installed.', checkedAt: now }
    ])

    const unavailable = async (url: string, result: ToolResult | Error): Promise<string> => {
      const reader2 = createLinkStatusReader({
        run: fakeRun(() => { if (result instanceof Error) throw result; return result }).run,
        now: () => now,
        ttlMs: 0
      })
      const [status] = await reader2.read([url], 'C:/work/app')
      return status.ok ? 'ok' : status.reason ?? ''
    }
    expect(await unavailable(GH_URL, { code: -2, stdout: '', stderr: '' })).toBe('GitHub CLI (gh) did not answer in time.')
    expect(await unavailable(GH_URL, { code: 1, stdout: '', stderr: 'To get started with GitHub CLI, please run: gh auth login\nmore' }))
      .toBe('To get started with GitHub CLI, please run: gh auth login')
    expect(await unavailable(GH_URL, { code: 1, stdout: '', stderr: '' })).toBe('GitHub CLI (gh) exited with code 1.')
    expect(await unavailable(GH_URL, { code: 0, stdout: 'not json', stderr: '' })).toBe('gh returned invalid JSON.')
    expect(await unavailable(GH_URL, { code: 0, stdout: '{"state":"WEIRD"}', stderr: '' })).toBe('gh pr view returned an unknown state.')
    expect(await unavailable(GH_URL, new Error('spawn failed'))).toBe('spawn failed')
  })

  it('caches one read per URL for the ttl, and always asks again with ttl 0', async () => {
    let clock = now
    const { run, calls } = fakeRun(() => ({
      code: 0,
      stdout: JSON.stringify({ url: GH_URL, number: 12, state: 'OPEN', isDraft: false, statusCheckRollup: [] }),
      stderr: ''
    }))
    const reader = createLinkStatusReader({ run, now: () => clock })
    await reader.read([GH_URL], 'C:/work/app')
    await reader.read([GH_URL], 'C:/work/app')
    expect(calls).toHaveLength(1)
    clock += 60_001
    await reader.read([GH_URL], 'C:/work/app')
    expect(calls).toHaveLength(2)

    const fresh = fakeRun(() => ({
      code: 0,
      stdout: JSON.stringify({ url: GH_URL, number: 12, state: 'MERGED', isDraft: false, statusCheckRollup: [] }),
      stderr: ''
    }))
    const noCache = createLinkStatusReader({ run: fresh.run, now: () => clock, ttlMs: 0 })
    await noCache.read([GH_URL], 'C:/work/app')
    await noCache.read([GH_URL], 'C:/work/app')
    expect(fresh.calls).toHaveLength(2)
  })
})

describe('e2eLinkStatusRun', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('answers from the seam file by tool|url and reports missing keys or files as a missing CLI', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sd-link-status-'))
    dirs.push(dir)
    const file = join(dir, 'status.json')
    const ghJson = JSON.stringify({ url: GH_URL, number: 12, state: 'OPEN', isDraft: false, statusCheckRollup: [] })
    writeFileSync(file, JSON.stringify({
      [`gh|${GH_URL}`]: { code: 0, stdout: ghJson, stderr: '' },
      [`glab|${GL_URL}`]: { code: 1, stdout: '', stderr: 'not logged in' }
    }))
    const run = e2eLinkStatusRun(file)
    expect(await run('gh', ['pr', 'view', GH_URL, '--json', 'x'], 'C:/work')).toEqual({ code: 0, stdout: ghJson, stderr: '' })
    expect(await run('glab', ['mr', 'view', GL_URL, '--output', 'json'], 'C:/work')).toEqual({ code: 1, stdout: '', stderr: 'not logged in' })
    expect(await run('gh', ['pr', 'view', 'https://github.com/acme/app/pull/99', '--json', 'x'], 'C:/work')).toEqual({ code: -1, stdout: '', stderr: '' })
    const missing = e2eLinkStatusRun(join(dir, 'nope.json'))
    expect(await missing('gh', ['pr', 'view', GH_URL], 'C:/work')).toEqual({ code: -1, stdout: '', stderr: '' })
  })
})
