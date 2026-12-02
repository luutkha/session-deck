// D120: Office pushes a developer's branch, opens the pull request and reads its CI checks (landMode 'pr'). git and gh
// are injected; createPullRequest is reused so Office and the Changes panel open PRs the same way.
import { isRecord } from '../../shared/guards'
import type { OfficeTaskPr } from '../../shared/officeTypes'
import type { GhRun } from '../git/pullRequest'
import { createPullRequest } from '../git/pullRequest'
import type { OfficeTask } from './officeContract'

export type GitRun = (
  args: readonly string[],
  cwd: string
) => Promise<{ code: number; stdout: string; stderr: string }>

/** The gh conclusions that mean the checks failed; anything else finished is a pass. */
const FAIL_CONCLUSIONS = new Set(['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'])

function firstLine(text: string): string {
  return text.split(/\r?\n/).map((line) => line.trim()).find((line) => line.length > 0) ?? ''
}

/** One line of the PR body for a verdict, when the task has it. */
function verdictLine(label: string, verdict: string, summary: string): string {
  const text = summary.trim()
  return text.length > 0 ? `${label}: ${verdict} — ${text}` : `${label}: ${verdict}`
}

/**
 * D120: push the branch, open the PR and read its status. A failed push or a URL without a PR number throws a plain
 * Error, so the caller can show the reason on the card.
 */
export async function openTaskPr(
  input: { readonly cwd: string; readonly branch: string; readonly base: string; readonly title: string; readonly body: string },
  git: GitRun,
  gh: GhRun,
  now: () => number
): Promise<OfficeTaskPr> {
  const pushed = await git(['push', '-u', 'origin', input.branch], input.cwd)
  if (pushed.code !== 0) throw new Error(firstLine(pushed.stderr) || 'git push failed')

  const url = await createPullRequest(
    { cwd: input.cwd, base: input.base, branch: input.branch, title: input.title, body: input.body },
    gh
  )
  const match = /\/pull\/(\d+)/.exec(url)
  if (match === null) throw new Error('gh did not return the pull request number.')
  return readPrStatus(input.cwd, Number(match[1]), gh, now)
}

/** D120: a fresh `gh pr view` of one PR: state and the rolled-up checks. */
export async function readPrStatus(
  cwd: string,
  prNumber: number,
  gh: GhRun,
  now: () => number
): Promise<OfficeTaskPr> {
  const result = await gh(
    ['pr', 'view', String(prNumber), '--json', 'url,number,state,statusCheckRollup'],
    cwd
  )
  if (result.code !== 0) throw new Error(firstLine(result.stderr) || 'gh pr view failed')
  let json: unknown
  try {
    json = JSON.parse(result.stdout)
  } catch {
    throw new Error('gh pr view returned invalid JSON.')
  }
  return prStatusFromJson(json, now())
}

/** How one rolled-up check stands: a failed conclusion/state wins over a still-running one. */
function checkVerdict(item: Record<string, unknown>): 'fail' | 'pending' | 'pass' {
  const conclusion = typeof item.conclusion === 'string' ? item.conclusion.toUpperCase() : undefined
  const state = typeof item.state === 'string' ? item.state.toUpperCase() : undefined
  if (conclusion !== undefined && FAIL_CONCLUSIONS.has(conclusion)) return 'fail'
  if (state === 'FAILURE' || state === 'ERROR') return 'fail'
  // CheckRun: anything not COMPLETED is still running. StatusContext: PENDING/EXPECTED is still running.
  if (typeof item.status === 'string' && item.status.toUpperCase() !== 'COMPLETED') return 'pending'
  if (state === 'PENDING' || state === 'EXPECTED') return 'pending'
  return 'pass'
}

/** D120: the stored shape from `gh pr view --json url,number,state,statusCheckRollup`. A bad shape throws. */
export function prStatusFromJson(json: unknown, now: number): OfficeTaskPr {
  if (!isRecord(json)) throw new Error('gh pr view returned no pull request.')
  if (typeof json.url !== 'string' || json.url.trim().length === 0) throw new Error('The pull request has no URL.')
  if (typeof json.number !== 'number' || !Number.isInteger(json.number) || json.number <= 0) {
    throw new Error('The pull request has no number.')
  }
  const rawState = typeof json.state === 'string' ? json.state.toUpperCase() : ''
  const state = rawState === 'OPEN' ? 'open' : rawState === 'MERGED' ? 'merged' : rawState === 'CLOSED' ? 'closed' : undefined
  if (state === undefined) throw new Error(`Unknown pull request state ${String(json.state)}.`)
  const rollup = json.statusCheckRollup
  if (rollup !== undefined && rollup !== null && !Array.isArray(rollup)) {
    throw new Error('The pull request checks have a bad shape.')
  }
  const items = Array.isArray(rollup) ? rollup : []

  const failing: string[] = []
  let failed = false
  let pending = false
  for (const item of items) {
    if (!isRecord(item)) continue
    const verdict = checkVerdict(item)
    if (verdict === 'fail') {
      failed = true
      const name =
        typeof item.name === 'string' && item.name.trim().length > 0
          ? item.name.trim()
          : typeof item.context === 'string' && item.context.trim().length > 0
            ? item.context.trim()
            : ''
      if (name.length > 0) failing.push(name)
    } else if (verdict === 'pending') {
      pending = true
    }
  }

  const checks = failed ? 'fail' : pending ? 'pending' : items.length === 0 ? 'none' : 'pass'
  return {
    url: json.url.trim(),
    number: json.number,
    state,
    checks,
    ...(failed && failing.length > 0 ? { failing } : {}),
    checkedAt: now
  }
}

/**
 * D120: the PR body: the brief, the acceptance criteria as a checklist (a Tester pass ticks them), the verdicts, and who
 * opened it.
 */
export function prBody(
  task: Pick<OfficeTask, 'id' | 'title' | 'description' | 'acceptance' | 'test' | 'review'>
): string {
  const lines: string[] = []
  const description = task.description.trim()
  if (description.length > 0) lines.push(description, '')

  const acceptance = task.acceptance ?? []
  if (acceptance.length > 0) {
    lines.push('## Acceptance criteria')
    for (const [index, criterion] of acceptance.entries()) {
      const checked = task.test?.criteria?.some((item) => item.index === index && item.pass) === true
      lines.push(`- [${checked ? 'x' : ' '}] ${criterion}`)
    }
    lines.push('')
  }

  if (task.test !== undefined) lines.push(verdictLine('Test', task.test.verdict, task.test.summary), '')
  if (task.review !== undefined) lines.push(verdictLine('Review', task.review.verdict, task.review.summary), '')
  lines.push(`Opened by SessionDeck Office (task ${task.id}).`)
  return lines.join('\n')
}
