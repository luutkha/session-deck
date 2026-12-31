// D149: live GitHub / GitLab pull request status for the notes link chips (item 5 of the D148 list).
// Pure URL recognition and badge text, shared by main (notes/linkStatus.ts) and the renderer (NoteDetailsSection.tsx).

export type PrState = 'open' | 'draft' | 'merged' | 'closed'
export type PrChecks = 'passing' | 'failing' | 'pending' | 'none'
export type PrReview = 'approved' | 'changes' | 'required'

export interface PrTarget {
  readonly provider: 'github' | 'gitlab'
  readonly url: string
  readonly number: number
  /** Short name for tooltips: "PR #12" on GitHub, "MR !7" on GitLab. */
  readonly label: string
}

/** One live status read for a note link URL; `ok: false` carries the reason the status is unknown. */
export interface NoteLinkStatus {
  readonly url: string
  readonly ok: boolean
  readonly state?: PrState
  readonly checks?: PrChecks
  readonly review?: PrReview
  readonly failing?: readonly string[]
  readonly reason?: string
  readonly checkedAt: number
}

const GITHUB_PR = /^https?:\/\/(?:www\.)?github\.com\/[^/\s?#]+\/[^/\s?#]+\/pull\/(\d+)(?:[/?#].*)?$/i
// Any host with GitLab's /-/merge_requests/<n> path (gitlab.com and self-hosted), but never github.com.
const GITLAB_MR = /^https?:\/\/(?:www\.)?(?!github\.com\/)[^/\s?#]+\/.+\/-\/merge_requests\/(\d+)(?:[/?#].*)?$/i

/** The PR / MR a link URL points at, or null for any other URL. */
export function prTargetOf(url: string): PrTarget | null {
  const value = typeof url === 'string' ? url.trim() : ''
  if (value.length === 0) return null
  const gh = GITHUB_PR.exec(value)
  if (gh !== null) {
    const number = Number(gh[1])
    return { provider: 'github', url: value, number, label: `PR #${number}` }
  }
  const gl = GITLAB_MR.exec(value)
  if (gl !== null) {
    const number = Number(gl[1])
    return { provider: 'gitlab', url: value, number, label: `MR !${number}` }
  }
  return null
}

export function prStateLabel(state: PrState): string {
  switch (state) {
    case 'open':
      return 'Open'
    case 'draft':
      return 'Draft'
    case 'merged':
      return 'Merged'
    case 'closed':
      return 'Closed'
  }
}

/** The one-glyph checks mark on the badge; '' when the repo has no checks. */
export function prChecksMark(checks: PrChecks): string {
  switch (checks) {
    case 'passing':
      return '✓'
    case 'failing':
      return '✗'
    case 'pending':
      return '…'
    case 'none':
      return ''
  }
}

export function prChecksLabel(checks: PrChecks): string {
  switch (checks) {
    case 'passing':
      return 'checks passing'
    case 'failing':
      return 'checks failing'
    case 'pending':
      return 'checks running'
    case 'none':
      return 'no checks'
  }
}

export function prReviewLabel(review: PrReview): string {
  switch (review) {
    case 'approved':
      return 'approved'
    case 'changes':
      return 'changes requested'
    case 'required':
      return 'review required'
  }
}

/** The badge text on the link chip: the state and, when there are checks, a mark (✓ / ✗ / …). */
export function prStatusBadge(status: NoteLinkStatus): string {
  if (!status.ok || status.state === undefined) return ''
  const mark = status.checks === undefined ? '' : prChecksMark(status.checks)
  const state = prStateLabel(status.state)
  return mark.length === 0 ? state : `${state} ${mark}`
}

/** Hover text of the badge: what it is, its state, checks, failing names and review. */
export function prStatusTitle(status: NoteLinkStatus): string {
  const target = prTargetOf(status.url)
  const head = target !== null ? target.label : 'Pull request'
  if (!status.ok || status.state === undefined) {
    const reason = status.reason !== undefined && status.reason.length > 0 ? ` — ${status.reason}` : ''
    return `${head}: status unavailable${reason}`
  }
  const parts: string[] = [prStateLabel(status.state)]
  if (status.checks !== undefined) {
    const failing = status.failing !== undefined && status.failing.length > 0
      ? ` (${status.failing.slice(0, 3).join(', ')}${status.failing.length > 3 ? ', …' : ''})`
      : ''
    parts.push(prChecksLabel(status.checks) + failing)
  }
  if (status.review !== undefined) parts.push(prReviewLabel(status.review))
  return `${head}: ${parts.join(' · ')}`
}
