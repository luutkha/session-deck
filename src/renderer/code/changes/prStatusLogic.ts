// D123: the PR pill's words and colour. Pure.
import type { WorktreePrStatus } from '../../../shared/types'

export type PrTone = 'pass' | 'fail' | 'pending' | 'merged' | 'closed' | 'neutral'

export interface PrPillView {
  readonly text: string
  readonly tone: PrTone
  readonly title: string
}

/** null = nothing to show (no GitHub remote, no gh, no branch, no PR yet, or unknown). */
export function prPill(status: WorktreePrStatus | null): PrPillView | null {
  const pr = status?.pr ?? null
  if (pr === null) return null
  const name = `PR #${String(pr.number)}${pr.title !== undefined ? ` · ${pr.title}` : ''}`
  if (pr.state === 'merged') return { text: `#${String(pr.number)}`, tone: 'merged', title: `${name}\nMerged` }
  if (pr.state === 'closed') return { text: `#${String(pr.number)}`, tone: 'closed', title: `${name}\nClosed without merging` }
  const draft = pr.draft === true ? 'Draft · ' : ''
  if (pr.checks === 'fail') {
    const failing = pr.failing !== undefined && pr.failing.length > 0 ? `: ${pr.failing.slice(0, 5).join(', ')}` : ''
    return { text: `#${String(pr.number)}`, tone: 'fail', title: `${name}\n${draft}Checks failing${failing}` }
  }
  if (pr.checks === 'pending') return { text: `#${String(pr.number)}`, tone: 'pending', title: `${name}\n${draft}Checks running` }
  if (pr.checks === 'pass') return { text: `#${String(pr.number)}`, tone: 'pass', title: `${name}\n${draft}Checks passing` }
  return { text: `#${String(pr.number)}`, tone: 'neutral', title: `${name}\n${draft}Open, no checks` }
}

/** The Changes panel line: "PR #12 · Checks failing (lint)" etc.; null = no line. */
export function prLine(status: WorktreePrStatus | null): string | null {
  const pill = prPill(status)
  if (pill === null || status?.pr == null) return null
  const pr = status.pr
  const what = pr.state === 'merged' ? 'Merged' : pr.state === 'closed' ? 'Closed'
    : pr.checks === 'fail' ? `Checks failing${pr.failing !== undefined && pr.failing.length > 0 ? ` (${pr.failing.slice(0, 3).join(', ')})` : ''}`
      : pr.checks === 'pending' ? 'Checks running' : pr.checks === 'pass' ? 'Checks passing' : 'No checks'
  return `PR #${String(pr.number)}${pr.draft === true ? ' (draft)' : ''} · ${what}`
}

export const PR_TONE_CLASS: Record<PrTone, string> = {
  pass: 'border-status-success/40 text-status-success',
  fail: 'border-destructive/50 text-destructive',
  pending: 'border-amber-500/50 text-amber-500',
  merged: 'border-violet-500/50 text-violet-500',
  closed: 'border-border text-muted-foreground',
  neutral: 'border-border text-muted-foreground'
}
