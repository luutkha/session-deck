// D105: GitHub issues as backlog tasks. Pure: gh is run by the wiring, this file only reads its JSON and plans the
// import, so a re-import updates a backlog task's title and description and never duplicates one.
import { isRecord } from '../../shared/guards'
import type { OfficeTask } from './officeContract'

/** One gh call for an office repo: open issues only, 50 at most, just the fields the import needs. */
export const GH_ISSUE_LIST_ARGS: readonly string[] = [
  'issue',
  'list',
  '--state',
  'open',
  '--limit',
  '50',
  '--json',
  'number,title,body,url,labels'
]

export interface GhIssue {
  readonly number: number
  readonly title: string
  readonly body: string
  readonly url: string
  readonly labels: readonly string[]
}

/** The body keeps room for the issue link the import appends under the store's own description cap. */
export const ISSUE_BODY_MAX = 7000
export const ISSUE_TITLE_MAX = 120

const NOT_A_LIST = 'gh returned something that is not an issue list.'

/** One gh entry, or null when it lacks what a task needs (number, title, url): a broken entry is dropped alone. */
function parseIssue(raw: unknown): GhIssue | null {
  if (!isRecord(raw)) return null
  if (typeof raw.number !== 'number' || !Number.isInteger(raw.number) || raw.number <= 0) return null
  if (typeof raw.title !== 'string' || raw.title.trim().length === 0) return null
  if (typeof raw.url !== 'string' || raw.url.trim().length === 0) return null

  const labels: string[] = []
  if (Array.isArray(raw.labels)) {
    for (const label of raw.labels) {
      if (!isRecord(label) || typeof label.name !== 'string') continue
      const name = label.name.trim()
      if (name.length > 0) labels.push(name)
    }
  }
  return {
    number: raw.number,
    title: raw.title.trim(),
    body: typeof raw.body === 'string' ? raw.body : '',
    url: raw.url.trim(),
    labels
  }
}

/** Throws a plain Error for anything that is not a JSON array (gh's own text, an error page), skips broken entries. */
export function parseGhIssues(jsonText: string): readonly GhIssue[] {
  let raw: unknown
  try {
    raw = JSON.parse(jsonText)
  } catch {
    throw new Error(NOT_A_LIST)
  }
  if (!Array.isArray(raw)) throw new Error(NOT_A_LIST)
  return raw.map(parseIssue).filter((issue): issue is GhIssue => issue !== null)
}

function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max).trimEnd() : text
}

/** The body, then the link the person can open and the labels: both stay with the task for later. */
function issueDescription(issue: GhIssue): string {
  const body = clip(issue.body.trim(), ISSUE_BODY_MAX)
  const footer = [
    `GitHub issue #${issue.number}: ${issue.url}`,
    ...(issue.labels.length > 0 ? [`Labels: ${issue.labels.join(', ')}`] : [])
  ].join('\n')
  return body.length > 0 ? `${body}\n\n${footer}` : footer
}

/** Only a real web link is worth keeping on a task: anything else (a local path, a scheme gh invented) is skipped. */
function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

export interface IssueImportPlan {
  readonly create: readonly {
    readonly title: string
    readonly description: string
    readonly repoId: string
    readonly issue: { readonly number: number; readonly url: string }
  }[]
  readonly update: readonly { readonly taskId: string; readonly title: string; readonly description: string }[]
}

/**
 * What importing the issues into one repo does: a new issue becomes a backlog task, a changed one updates its task only
 * while that task is still in the backlog (a task someone works on is never touched, and never duplicated).
 */
export function planIssueImport(
  existing: readonly OfficeTask[],
  issues: readonly GhIssue[],
  repoId: string
): IssueImportPlan {
  const create: {
    readonly title: string
    readonly description: string
    readonly repoId: string
    readonly issue: { readonly number: number; readonly url: string }
  }[] = []
  const update: { readonly taskId: string; readonly title: string; readonly description: string }[] = []
  const seen = new Set<number>()

  for (const issue of issues) {
    if (!isHttpUrl(issue.url)) continue
    if (seen.has(issue.number)) continue
    seen.add(issue.number)

    const title = clip(issue.title.trim(), ISSUE_TITLE_MAX)
    const description = issueDescription(issue)
    const current = existing.find((task) => task.repoId === repoId && task.issue?.number === issue.number)
    if (current === undefined) {
      create.push({ title, description, repoId, issue: { number: issue.number, url: issue.url.trim() } })
      continue
    }
    if (current.status !== 'backlog') continue
    if (current.title === title && current.description === description) continue
    update.push({ taskId: current.id, title, description })
  }
  return { create, update }
}
