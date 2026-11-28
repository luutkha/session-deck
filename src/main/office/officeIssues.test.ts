import { describe, expect, it } from 'vitest'
import type { OfficeTask } from './officeContract'
import {
  GH_ISSUE_LIST_ARGS,
  ISSUE_BODY_MAX,
  ISSUE_TITLE_MAX,
  parseGhIssues,
  planIssueImport,
  type GhIssue
} from './officeIssues'

const URL_7 = 'https://github.com/o/r/issues/7'

function issue(extra: Partial<GhIssue> = {}): GhIssue {
  return { number: 7, title: 'Crash on start', body: 'Steps to reproduce', url: URL_7, labels: [], ...extra }
}

function task(extra: Partial<OfficeTask> = {}): OfficeTask {
  return {
    id: 't1',
    title: 'Crash on start',
    description: `Steps to reproduce\n\nGitHub issue #7: ${URL_7}`,
    status: 'backlog',
    notes: [],
    createdAt: 1,
    updatedAt: 1,
    origin: 'user',
    repoId: 'repo-1',
    issue: { number: 7, url: URL_7 },
    ...extra
  }
}

describe('GH_ISSUE_LIST_ARGS', () => {
  it('lists open issues, 50 at most, with the fields the import needs', () => {
    expect(GH_ISSUE_LIST_ARGS).toEqual([
      'issue',
      'list',
      '--state',
      'open',
      '--limit',
      '50',
      '--json',
      'number,title,body,url,labels'
    ])
  })
})

describe('parseGhIssues', () => {
  it('reads the entries and their label names', () => {
    const json = JSON.stringify([
      {
        number: 7,
        title: ' Crash ',
        body: 'Steps',
        url: URL_7,
        labels: [{ name: 'bug' }, { name: ' ui ' }, { nope: 1 }, 'string']
      },
      { number: 8, title: 'No body', url: 'https://github.com/o/r/issues/8' }
    ])
    expect(parseGhIssues(json)).toEqual([
      { number: 7, title: 'Crash', body: 'Steps', url: URL_7, labels: ['bug', 'ui'] },
      { number: 8, title: 'No body', body: '', url: 'https://github.com/o/r/issues/8', labels: [] }
    ])
  })

  it('skips broken entries, not the whole list', () => {
    const json = JSON.stringify([
      { number: 1, title: 'ok', body: '', url: 'https://example.test/1', labels: [] },
      { number: '2', title: 'bad number', url: 'https://example.test/2' },
      { number: 0, title: 'zero', url: 'https://example.test/0' },
      { number: 3, url: 'https://example.test/3' },
      { number: 4, title: '   ', url: 'https://example.test/4' },
      { number: 5, title: 'no url' },
      'text',
      null
    ])
    expect(parseGhIssues(json).map((entry) => entry.number)).toEqual([1])
  })

  it('throws a plain Error for anything that is not an issue list', () => {
    for (const text of ['', 'not json', '{}', '"list"', '42', 'null']) {
      expect(() => parseGhIssues(text)).toThrow('gh returned something that is not an issue list.')
    }
  })
})

describe('planIssueImport', () => {
  it('creates a backlog task with the body, the link and the labels', () => {
    const plan = planIssueImport([], [issue({ labels: ['bug', 'ui'] })], 'repo-1')
    expect(plan).toEqual({
      create: [
        {
          title: 'Crash on start',
          description: `Steps to reproduce\n\nGitHub issue #7: ${URL_7}\nLabels: bug, ui`,
          repoId: 'repo-1',
          issue: { number: 7, url: URL_7 }
        }
      ],
      update: []
    })
  })

  it('clips the title and the body', () => {
    const plan = planIssueImport([], [issue({ title: 'T'.repeat(200), body: 'B'.repeat(8000) })], 'repo-1')
    const created = plan.create[0]
    expect(created?.title).toHaveLength(ISSUE_TITLE_MAX)
    expect(created?.description.startsWith('B'.repeat(ISSUE_BODY_MAX))).toBe(true)
    expect(created?.description).toContain(`\n\nGitHub issue #7: ${URL_7}`)
  })

  it('updates a backlog task whose title or description changed', () => {
    const existing = [task({ title: 'Old title', description: 'Old body' })]
    const plan = planIssueImport(existing, [issue()], 'repo-1')
    expect(plan.create).toEqual([])
    expect(plan.update).toEqual([
      { taskId: 't1', title: 'Crash on start', description: `Steps to reproduce\n\nGitHub issue #7: ${URL_7}` }
    ])
  })

  it('skips a backlog task that already matches, without creating a duplicate', () => {
    const plan = planIssueImport([task()], [issue()], 'repo-1')
    expect(plan).toEqual({ create: [], update: [] })
  })

  it('never touches a task in progress', () => {
    const existing = [task({ status: 'in-progress', title: 'Old title' })]
    const plan = planIssueImport(existing, [issue()], 'repo-1')
    expect(plan).toEqual({ create: [], update: [] })
  })

  it('only matches tasks of the same repo and issue number', () => {
    const existing = [task({ repoId: 'repo-2' }), task({ id: 't2', issue: { number: 8, url: 'https://x.test/8' } })]
    const plan = planIssueImport(existing, [issue()], 'repo-1')
    expect(plan.create.map((entry) => entry.issue.number)).toEqual([7])
    expect(plan.update).toEqual([])
  })

  it('skips issues whose url is not http(s), and lists an issue once', () => {
    const issues = [
      issue({ number: 1, url: 'file:///tmp/1' }),
      issue({ number: 2, url: 'github.com/o/r/issues/2' }),
      issue({ number: 3, url: 'http://example.test/3' }),
      issue({ number: 3, url: 'http://example.test/3' })
    ]
    const plan = planIssueImport([], issues, 'repo-1')
    expect(plan.create.map((entry) => entry.issue.number)).toEqual([3])
  })

  it('omits the labels line when there are no labels', () => {
    const plan = planIssueImport([], [issue({ body: '' })], 'repo-1')
    expect(plan.create[0]?.description).toBe(`GitHub issue #7: ${URL_7}`)
  })
})
