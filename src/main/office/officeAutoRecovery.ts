// D143: Office auto recovery rules, pure so every timing is unit tested. officeWiring.ts runs them on its 1-minute
// watchdog and its 15-minute PM tick. Nothing here sends anything: each function says what is due.
import type { AgentKind } from '../../shared/types'
import type { OfficeTask } from './officeContract'
import { isOpenOfficeTask } from './officeWiringLogic'

/** First nudge of an idle owner after this long without progress. */
export const STUCK_NUDGE_MS = 5 * 60_000
/** Between the ladder's steps (nudge -> resend the last step -> PM or the person). */
export const STUCK_STEP_GAP_MS = 5 * 60_000
/** After "left for the person": one cheap nudge this often, while the owner stays idle. */
export const STUCK_SLOW_CHECK_MS = 30 * 60_000
export const STUCK_SLOW_CHECKS_MAX = 3

/**
 * D143: the stuck ladder's stage, kept in `task.stuck.count`. 0 = nothing yet, 1 = nudged, 2 = last step resent,
 * 3 = left for the person (a non-PM owner is handed to the PM instead, which starts the PM's own ladder at 0),
 * 4..6 = slow checks done.
 */
export const STAGE_NUDGED = 1
export const STAGE_RESENT = 2
export const STAGE_LEFT = 3
export const STAGE_LAST = STAGE_LEFT + STUCK_SLOW_CHECKS_MAX

export type StuckAction = 'none' | 'nudge' | 'resend' | 'reroute' | 'notify' | 'slow-check'

export interface StuckLadderInput {
  /** Since the task's last real step (or its last update when it has none). */
  readonly idleMs: number
  /** Since the ladder's last move (`task.stuck.at`); ignored at stage 0. */
  readonly sinceMarkMs: number
  readonly stage: number
  /** A PM-owned task is never handed on: it is left for the person instead. */
  readonly pmOwned: boolean
}

export interface StuckDecision {
  readonly action: StuckAction
  /** The stage to store after the action (unchanged for 'none'). */
  readonly stage: number
}

/** D143: what the watchdog does next for an idle owner. Called only while the owner is not working. */
export function nextStuckAction(input: StuckLadderInput): StuckDecision {
  const stage = Number.isFinite(input.stage) && input.stage > 0 ? Math.floor(input.stage) : 0
  if (stage === 0) {
    return input.idleMs >= STUCK_NUDGE_MS ? { action: 'nudge', stage: STAGE_NUDGED } : { action: 'none', stage }
  }
  if (stage === STAGE_NUDGED) {
    return input.sinceMarkMs >= STUCK_STEP_GAP_MS ? { action: 'resend', stage: STAGE_RESENT } : { action: 'none', stage }
  }
  if (stage === STAGE_RESENT) {
    if (input.sinceMarkMs < STUCK_STEP_GAP_MS) return { action: 'none', stage }
    return input.pmOwned ? { action: 'notify', stage: STAGE_LEFT } : { action: 'reroute', stage: 0 }
  }
  if (stage < STAGE_LAST && input.sinceMarkMs >= STUCK_SLOW_CHECK_MS) return { action: 'slow-check', stage: stage + 1 }
  return { action: 'none', stage }
}

/** D143: when the ladder moves next (for the card's "Next auto check"), or undefined once it has nothing left. */
export function nextStuckCheckAt(input: { readonly lastAt: number; readonly markAt?: number; readonly stage: number }): number | undefined {
  const stage = input.stage > 0 ? Math.floor(input.stage) : 0
  if (stage === 0) return input.lastAt + STUCK_NUDGE_MS
  const markAt = input.markAt ?? input.lastAt
  if (stage === STAGE_NUDGED || stage === STAGE_RESENT) return markAt + STUCK_STEP_GAP_MS
  if (stage < STAGE_LAST) return markAt + STUCK_SLOW_CHECK_MS
  return undefined
}

// ---- Temporary API errors ------------------------------------------------------------------------------------------

/** D143: waits before each automatic retry of a turn that ended on a temporary error; then the ladder takes over. */
export const API_RETRY_DELAYS_MS: readonly number[] = [60_000, 3 * 60_000, 10 * 60_000]
/** A retry count is forgotten once no new error came for this long (the work went on). */
export const API_RETRY_FORGET_MS = 30 * 60_000

export interface AgentErrorState {
  readonly reason: string
  /** When the latest error was seen. */
  readonly errorAt: number
  /** Retries sent for this run of errors. */
  readonly retries: number
  /** When the latest retry was sent (absent = none yet for this run). */
  readonly retriedAt?: number
}

export type ApiRetryDecision = 'none' | 'wait' | 'retry' | 'exhausted'

/**
 * D143: whether a session's latest temporary error is due a retry now. 'wait' = an error is pending but its delay has
 * not passed (the stuck ladder holds off); 'exhausted' = three retries did not help (the ladder takes over).
 */
export function apiRetryDecision(state: AgentErrorState | undefined, now: number): ApiRetryDecision {
  if (state === undefined) return 'none'
  // The latest error was already answered with a retry: nothing new to do.
  if (state.retriedAt !== undefined && state.retriedAt > state.errorAt) return 'none'
  const delay = API_RETRY_DELAYS_MS[state.retries]
  if (delay === undefined) return 'exhausted'
  return now - state.errorAt >= delay ? 'retry' : 'wait'
}

/** D143: a new error on a session: a run of errors keeps counting, an old one starts again from the first delay. */
export function nextAgentErrorState(previous: AgentErrorState | undefined, reason: string, now: number): AgentErrorState {
  const stale = previous === undefined || now - (previous.retriedAt ?? previous.errorAt) >= API_RETRY_FORGET_MS
  return stale ? { reason, errorAt: now, retries: 0 } : { ...previous, reason, errorAt: now }
}

/** D143: the text typed into the session for a retry. */
export function apiRetryPrompt(taskId: string, reason: string, attempt: number): string {
  return (
    `[Office] Your last turn on task ${taskId} stopped on a temporary error (${reason}). ` +
    `Automatic retry ${String(attempt)} of ${String(API_RETRY_DELAYS_MS.length)}: continue exactly where you left off.`
  )
}

// ---- Hung turns ----------------------------------------------------------------------------------------------------

/** D143: a "working" session whose screen has not changed for this long is treated as hung. */
export const HANG_QUIET_MS = 10 * 60_000

/**
 * D143: a working turn with no screen output for HANG_QUIET_MS. A live Claude or OpenCode turn redraws its spinner and
 * timer every second, even during a long build, so a fully quiet screen means the turn hangs. Unknown output = not hung.
 */
export function isHung(input: {
  readonly activity: string | null | undefined
  readonly lastOutputAt: number | undefined
  readonly activityAt: number | undefined
  readonly now: number
}): boolean {
  if (input.activity !== 'working' || input.lastOutputAt === undefined) return false
  const quietSince = Math.max(input.lastOutputAt, input.activityAt ?? 0)
  return input.now - quietSince >= HANG_QUIET_MS
}

/** D143: after Esc, the wait before "continue" is typed, so the interrupted turn has settled. */
export const HANG_ESC_SETTLE_MS = 1500

export const HANG_CONTINUE_PROMPT =
  '[Office] Your last turn stopped responding, so it was interrupted. Continue exactly where you left off.'

// ---- Quota pauses --------------------------------------------------------------------------------------------------

/** Claude's rolling usage window. */
export const CLAUDE_WINDOW_MS = 5 * 60 * 60_000
/** D143: an OpenCode / Cursor limit has no window the app knows: the task tries again this long after its pause. */
export const OTHER_AGENT_QUOTA_RETRY_MS = 30 * 60_000
/** D143: after a failed automatic resume or summary, the same thing is not tried again for this long. */
export const AUTO_RETRY_BACKOFF_MS = 30 * 60_000

/** Slack after a reset so the first turn does not race the server's own clock. */
export const QUOTA_RESUME_SLACK_MS = 60_000

/**
 * D143: whether a task paused by a usage limit may continue now, without the reset notice (which the person may have
 * turned off). Claude: once a window that started after the pause is seen, or a full window has passed since it.
 * Other agents: OTHER_AGENT_QUOTA_RETRY_MS after the pause (a limit that still holds just pauses it again).
 */
export function quotaPauseDue(input: {
  readonly pausedAt: number
  readonly agent: AgentKind | undefined
  /** Epoch ms when Claude's current 5-hour window resets, when known. */
  readonly claudeResetAt: number | null
  readonly now: number
}): boolean {
  const since = input.now - input.pausedAt
  if (input.agent !== undefined && input.agent !== 'claude') return since >= OTHER_AGENT_QUOTA_RETRY_MS
  if (since >= CLAUDE_WINDOW_MS + QUOTA_RESUME_SLACK_MS) return true
  const resetAt = input.claudeResetAt
  if (resetAt === null || !Number.isFinite(resetAt)) return false
  // The window that cut the turn has ended: either the poll already shows the next one, or its reset time is past.
  const windowStart = resetAt - CLAUDE_WINDOW_MS
  if (windowStart > input.pausedAt && input.now >= windowStart + QUOTA_RESUME_SLACK_MS) return true
  return resetAt > input.pausedAt && input.now >= resetAt + QUOTA_RESUME_SLACK_MS
}

// ---- The PM's 15-minute round --------------------------------------------------------------------------------------

/** D143: tasks the PM can act on: open, not paused, not waiting for the person's answers. */
export function pmActionableTasks(tasks: readonly OfficeTask[]): readonly OfficeTask[] {
  return tasks.filter((task) => isOpenOfficeTask(task) && task.paused === undefined && task.status !== 'pending-question')
}

/**
 * D143: what the PM round would report, reduced to what matters: each actionable task's status, owner, last real step
 * and stuck stage. The same signature as the last round = nothing new = no PM turn.
 */
export function pmRoundSignature(tasks: readonly OfficeTask[]): string {
  return pmActionableTasks(tasks)
    .map(
      (task) =>
        `${task.id}:${task.status}:${task.ownerRole ?? ''}:${String(task.lastStep?.at ?? '')}:${String(task.stuck?.count ?? 0)}`
    )
    .sort()
    .join('|')
}

/** D143: the PM gets a round only when something it can act on exists and changed since the round before. */
export function pmRoundNeeded(tasks: readonly OfficeTask[], lastSignature: string | undefined): boolean {
  const signature = pmRoundSignature(tasks)
  return signature.length > 0 && signature !== lastSignature
}

// ---- Long adviser conversations ------------------------------------------------------------------------------------

/** D143: from this many turns an idle adviser is summarized and started fresh by itself (the card hint's threshold). */
export const ADVISER_FRESH_AT_TURNS = 40

export interface AdviserFreshCandidate {
  readonly role: string
  readonly turns: number
  readonly working: boolean
}

/**
 * D143: the one adviser to summarize and start fresh now, or undefined: 40+ turns, not working, not the Tester (its
 * sessions are ticket-bound), not answering an ask, and owning no open task (its conversation is that task's context).
 * One per tick, so two advisers never spend their summary turns at once.
 */
export function adviserToRefresh(input: {
  readonly advisers: readonly AdviserFreshCandidate[]
  readonly tasks: readonly OfficeTask[]
  readonly askingRoles: ReadonlySet<string>
}): string | undefined {
  // No ownerRole while planning = still with the PM; later it means the developer has it, which no adviser owns.
  const owning = new Set(
    input.tasks
      .filter(isOpenOfficeTask)
      .flatMap((task) => (task.ownerRole !== undefined ? [task.ownerRole] : task.status === 'planning' ? ['pm'] : []))
  )
  const pick = input.advisers
    .filter(
      (adviser) =>
        adviser.role !== 'tester' &&
        adviser.turns >= ADVISER_FRESH_AT_TURNS &&
        !adviser.working &&
        !input.askingRoles.has(adviser.role) &&
        !owning.has(adviser.role)
    )
    .sort((a, b) => b.turns - a.turns)[0]
  return pick?.role
}
