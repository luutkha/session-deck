// D149: the GitHub check rollup (from `gh pr view --json statusCheckRollup`) summarised for Office PR cards (D120) and
// the notes link chips (D149). Moved out of office/officePr.ts so both read the same verdicts.
import { isRecord } from '../../shared/guards'

/** The gh conclusions that mean the checks failed; anything else finished is a pass. */
const FAIL_CONCLUSIONS = new Set(['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'])

export type CheckRollupTone = 'pass' | 'fail' | 'pending' | 'none'

export interface CheckRollupSummary {
  readonly checks: CheckRollupTone
  readonly failing: readonly string[]
}

/** How one rolled-up check stands: a failed conclusion/state wins over a still-running one. */
export function checkVerdict(item: Record<string, unknown>): 'fail' | 'pending' | 'pass' {
  const conclusion = typeof item.conclusion === 'string' ? item.conclusion.toUpperCase() : undefined
  const state = typeof item.state === 'string' ? item.state.toUpperCase() : undefined
  if (conclusion !== undefined && FAIL_CONCLUSIONS.has(conclusion)) return 'fail'
  if (state === 'FAILURE' || state === 'ERROR') return 'fail'
  // CheckRun: anything not COMPLETED is still running. StatusContext: PENDING/EXPECTED is still running.
  if (typeof item.status === 'string' && item.status.toUpperCase() !== 'COMPLETED') return 'pending'
  if (state === 'PENDING' || state === 'EXPECTED') return 'pending'
  return 'pass'
}

/** The rolled-up checks as one verdict plus the names of the failing checks. */
export function summarizeCheckRollup(rollup: unknown): CheckRollupSummary {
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
  return { checks: failed ? 'fail' : pending ? 'pending' : items.length === 0 ? 'none' : 'pass', failing }
}
