// Shared contract: the turn timeline and the "while you were away" summary (D29).
// Split out of the old single-file contract; this file is re-exported by ../types.ts, so every caller keeps
// the same import path.

import type { Id } from './base'



export const TIMELINE_PROMPT_MAX = 200

export const TIMELINE_MAX_TURNS_PER_SESSION = 200

export const TIMELINE_MAX_AGE_DAYS = 30


/** How a turn ended. A permission request is not an end: it sets neededYou and the turn goes on. */
export type TurnEnd = 'finished' | 'limit' | 'slept' | 'closed' | 'exited'


export interface TimelineTurn {
  /** Unique within the session. */
  readonly id: string
  readonly sessionId: Id
  /** Start of the prompt (max TIMELINE_PROMPT_MAX chars); '' when unknown (OpenCode does not report it). */
  readonly prompt: string
  readonly startedAt: number // epoch ms
  readonly endedAt: number | null // null = still running
  readonly end: TurnEnd | null // null while running
  /** Cost of this turn in USD (session cost delta); null = unknown. Never negative. */
  readonly costUsd: number | null
  /** A permission request or question happened during this turn. */
  readonly neededYou: boolean
}

/** D151 (#13): token counts (Claude transcripts). */
export interface TokenCounts {
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
}

/** D151 (#13): tokens of the last N days: per day (oldest first, the last is today), per session and per model. */
export interface TokenReport {
  readonly days: readonly (TokenCounts & { readonly dayStart: number })[]
  readonly sessions: readonly (TokenCounts & { readonly sessionId: Id })[]
  readonly models: readonly (TokenCounts & { readonly model: string })[]
  /** Transcripts over 50 MB that were not read. */
  readonly skipped: number
  readonly computedAt: number
}

/** D151 (#18): the morning brief (local data, no tokens). */
export interface MorningBrief {
  readonly since: number
  readonly until: number
  readonly finished: readonly { readonly sessionId: Id; readonly name: string; readonly count: number; readonly lastPrompt: string }[]
  readonly stopped: readonly { readonly sessionId: Id; readonly name: string; readonly why: 'limit' | 'exited' }[]
  readonly needsYou: readonly { readonly sessionId: Id; readonly name: string; readonly why: 'question' }[]
  readonly queued: readonly { readonly sessionId: Id; readonly name: string; readonly count: number }[]
  readonly sleeping: number
  readonly costUsd: number
  readonly costTodayUsd: number
}


export interface AwaySessionSummary {
  readonly sessionId: Id
  readonly name: string
  /** Turns that ended 'finished' inside the away window. */
  readonly finished: number
  /** Pending 'permission' attention right now, or a turn inside the window needed the user. */
  readonly needsYou: boolean
  readonly hitLimit: boolean
  /** It was put to sleep inside the window (a turn ended 'slept', or it is asleep now and was not before). */
  readonly slept: boolean
  /** Sum of known turn costs inside the window; null = none known. */
  readonly costUsd: number | null
  /** Prompt of the newest turn inside the window ('' when unknown). */
  readonly lastPrompt: string
  /** Epoch ms of the newest event inside the window (sorting, newest first). */
  readonly lastAt: number
}


export interface AwaySummary {
  readonly since: number // epoch ms: the last user input before going away
  readonly until: number // epoch ms: the input that ended the away time
  /** Only sessions with something to report, newest lastAt first. Empty = nothing happened (no panel). */
  readonly sessions: readonly AwaySessionSummary[]
  readonly totals: {
    readonly finished: number
    readonly needsYou: number
    readonly slept: number
    readonly hitLimit: number
    readonly costUsd: number // sum of known costs, 0 when none
  }
}
