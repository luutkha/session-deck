import { describe, expect, it } from 'vitest'
import type { GhRun } from '../git/pullRequest'
import {
  openTaskPr,
  prBody,
  prStatusFromJson,
  readPrStatus,
  type GitRun
} from './officePr'

function prJson(extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    url: 'https://github.com/o/r/pull/7',
    number: 7,
    state: 'OPEN',
    statusCheckRollup: [],
    ...extra
  })
}

describe('openTaskPr', () => {
  it('pushes the branch, opens the PR and reads its status', async () => {
    const gitCalls: string[][] = []
    const git: GitRun = async (args) => {
      gitCalls.push([...args])
      return { code: 0, stdout: '', stderr: '' }
    }
    const ghCalls: string[][] = []
    const gh: GhRun = async (args) => {
      ghCalls.push([...args])
      if (args[0] === 'pr' && args[1] === 'create') {
        return { code: 0, stdout: 'https://github.com/o/r/pull/42\n', stderr: '' }
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        return { code: 0, stdout: prJson({ number: 42, url: 'https://github.com/o/r/pull/42' }), stderr: '' }
      }
      return { code: 1, stdout: '', stderr: 'unexpected call' }
    }

    const result = await openTaskPr(
      { cwd: 'repo', branch: 'office-ada', base: 'main', title: 'Login fix', body: 'Body' },
      git,
      gh,
      () => 99
    )

    expect(gitCalls).toEqual([['push', '-u', 'origin', 'office-ada']])
    expect(ghCalls[0].slice(0, 2)).toEqual(['pr', 'create'])
    expect(ghCalls[0]).toContain('--head')
    expect(ghCalls[0]).toContain('office-ada')
    expect(ghCalls[1]).toEqual(['pr', 'view', '42', '--json', 'url,number,state,statusCheckRollup'])
    expect(result).toEqual({
      url: 'https://github.com/o/r/pull/42',
      number: 42,
      state: 'open',
      checks: 'none',
      checkedAt: 99
    })
  })

  it('throws the first stderr line when the push fails', async () => {
    const git: GitRun = async () => ({ code: 128, stdout: '', stderr: '\n  fatal: no upstream  \nsecond line' })
    const gh: GhRun = async () => ({ code: 0, stdout: '', stderr: '' })
    await expect(
      openTaskPr({ cwd: 'repo', branch: 'b', base: 'main', title: 'T', body: 'B' }, git, gh, () => 1)
    ).rejects.toThrow('fatal: no upstream')
  })

  it('throws when the PR URL has no number', async () => {
    const git: GitRun = async () => ({ code: 0, stdout: '', stderr: '' })
    const gh: GhRun = async () => ({ code: 0, stdout: 'https://github.com/o/r\n', stderr: '' })
    await expect(
      openTaskPr({ cwd: 'repo', branch: 'b', base: 'main', title: 'T', body: 'B' }, git, gh, () => 1)
    ).rejects.toThrow('pull request number')
  })
})

describe('readPrStatus', () => {
  it('throws the first stderr line when gh fails', async () => {
    const gh: GhRun = async () => ({ code: 1, stdout: '', stderr: '\ngh: not signed in\nmore' })
    await expect(readPrStatus('repo', 7, gh, () => 1)).rejects.toThrow('gh: not signed in')
  })

  it('throws on invalid JSON', async () => {
    const gh: GhRun = async () => ({ code: 0, stdout: 'not json', stderr: '' })
    await expect(readPrStatus('repo', 7, gh, () => 1)).rejects.toThrow('invalid JSON')
  })

  it('passes the parsed JSON and the clock to prStatusFromJson', async () => {
    const gh: GhRun = async () => ({ code: 0, stdout: prJson({ state: 'MERGED' }), stderr: '' })
    await expect(readPrStatus('repo', 7, gh, () => 123)).resolves.toMatchObject({ state: 'merged', checkedAt: 123 })
  })
})

describe('prStatusFromJson', () => {
  it('maps the states', () => {
    expect(prStatusFromJson(JSON.parse(prJson({ state: 'OPEN' })), 1).state).toBe('open')
    expect(prStatusFromJson(JSON.parse(prJson({ state: 'MERGED' })), 1).state).toBe('merged')
    expect(prStatusFromJson(JSON.parse(prJson({ state: 'CLOSED' })), 1).state).toBe('closed')
  })

  it('reports no checks when the rollup is empty, absent or null', () => {
    expect(prStatusFromJson(JSON.parse(prJson()), 1).checks).toBe('none')
    expect(prStatusFromJson({ url: 'u', number: 1, state: 'OPEN' }, 1).checks).toBe('none')
    expect(prStatusFromJson(JSON.parse(prJson({ statusCheckRollup: null })), 1).checks).toBe('none')
  })

  it('passes when every check finished green', () => {
    const json = JSON.parse(
      prJson({
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS' },
          { __typename: 'StatusContext', context: 'ci/lint', state: 'SUCCESS' }
        ]
      })
    )
    expect(prStatusFromJson(json, 1).checks).toBe('pass')
  })

  it('fails on a failing conclusion and names the check', () => {
    const json = JSON.parse(
      prJson({
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'build', status: 'COMPLETED', conclusion: 'FAILURE' },
          { __typename: 'CheckRun', name: 'docs', status: 'COMPLETED', conclusion: 'SUCCESS' }
        ]
      })
    )
    expect(prStatusFromJson(json, 1)).toMatchObject({ checks: 'fail', failing: ['build'] })
  })

  it.each(['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'])(
    'fails on the %s conclusion',
    (conclusion) => {
      const json = JSON.parse(
        prJson({ statusCheckRollup: [{ __typename: 'CheckRun', name: 'build', conclusion }] })
      )
      expect(prStatusFromJson(json, 1).checks).toBe('fail')
    }
  )

  it('fails a status context in ERROR and names its context', () => {
    const json = JSON.parse(
      prJson({ statusCheckRollup: [{ __typename: 'StatusContext', context: 'ci/test', state: 'ERROR' }] })
    )
    expect(prStatusFromJson(json, 1)).toMatchObject({ checks: 'fail', failing: ['ci/test'] })
  })

  it('is pending while a check or a status context is still running', () => {
    const checkRun = JSON.parse(
      prJson({ statusCheckRollup: [{ __typename: 'CheckRun', name: 'build', status: 'IN_PROGRESS' }] })
    )
    expect(prStatusFromJson(checkRun, 1).checks).toBe('pending')
    const queued = JSON.parse(prJson({ statusCheckRollup: [{ __typename: 'CheckRun', name: 'build', status: 'QUEUED' }] }))
    expect(prStatusFromJson(queued, 1).checks).toBe('pending')
    const context = JSON.parse(
      prJson({ statusCheckRollup: [{ __typename: 'StatusContext', context: 'ci', state: 'EXPECTED' }] })
    )
    expect(prStatusFromJson(context, 1).checks).toBe('pending')
  })

  it('lets a failure win over a still-running check', () => {
    const json = JSON.parse(
      prJson({
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'build', status: 'IN_PROGRESS' },
          { __typename: 'CheckRun', name: 'unit', status: 'COMPLETED', conclusion: 'FAILURE' }
        ]
      })
    )
    expect(prStatusFromJson(json, 1)).toMatchObject({ checks: 'fail', failing: ['unit'] })
  })

  it('throws on a bad shape', () => {
    expect(() => prStatusFromJson(null, 1)).toThrow('no pull request')
    expect(() => prStatusFromJson({ url: '', number: 1, state: 'OPEN' }, 1)).toThrow('no URL')
    expect(() => prStatusFromJson({ url: 'u', number: 0, state: 'OPEN' }, 1)).toThrow('no number')
    expect(() => prStatusFromJson({ url: 'u', number: 1, state: 'DRAFT' }, 1)).toThrow('Unknown pull request state')
    expect(() => prStatusFromJson({ url: 'u', number: 1, state: 'OPEN', statusCheckRollup: 'x' }, 1)).toThrow(
      'bad shape'
    )
  })
})

describe('prBody', () => {
  it('builds the description, a ticked checklist, the verdicts and the footer', () => {
    const body = prBody({
      id: 't1',
      title: 'Login fix',
      description: 'Fix the login crash.',
      acceptance: ['Login works', 'No crash'],
      test: {
        verdict: 'pass',
        summary: 'Checked.',
        at: 1,
        criteria: [
          { index: 0, pass: true, note: '' },
          { index: 1, pass: false, note: 'still crashes' }
        ]
      },
      review: { verdict: 'approve', summary: 'Fine.', at: 2, by: 'sa' }
    })
    expect(body).toContain('Fix the login crash.')
    expect(body).toContain('## Acceptance criteria')
    expect(body).toContain('- [x] Login works')
    expect(body).toContain('- [ ] No crash')
    expect(body).toContain('Test: pass — Checked.')
    expect(body).toContain('Review: approve — Fine.')
    expect(body.endsWith('Opened by SessionDeck Office (task t1).')).toBe(true)
  })

  it('leaves every criterion unchecked without a Tester result', () => {
    const body = prBody({
      id: 't2',
      title: 'T',
      description: '',
      acceptance: ['One', 'Two']
    })
    expect(body).toContain('- [ ] One')
    expect(body).toContain('- [ ] Two')
    expect(body).not.toContain('Test:')
    expect(body).not.toContain('Review:')
    expect(body.endsWith('Opened by SessionDeck Office (task t2).')).toBe(true)
  })

  it('omits the checklist when the task has no acceptance criteria', () => {
    const body = prBody({ id: 't3', title: 'T', description: 'Do it.' })
    expect(body).not.toContain('## Acceptance criteria')
    expect(body).toBe('Do it.\n\nOpened by SessionDeck Office (task t3).')
  })
})
