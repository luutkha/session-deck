// Opt-in auto-answer for Claude Code's "Do you trust the files in this folder?" prompt (W6). The text and the
// answer sequence are the exact ones the e2e harness has used against the real TUI: "No, exit" starts selected, so
// Down moves to "Yes, I trust this folder" and Enter (a separate write) confirms it.
//
// Scope rules (all must hold): the user turned the setting on, the session is Claude, it lives in a Code-mode
// worktree, and this process was started fresh (a resumed conversation never asks again). One answer per process.
// D53: the Jarvis session is always answered (its folder is SessionDeck's own <userData>/jarvis).
// D101: every Office session is answered too. Office sessions run in SessionDeck's own folders
// (<userData>/office/workspace) or in a developer folder the user chose, and nobody sits at those terminals, so the
// question would otherwise hang the session before any task can reach it.
import type { AgentKind, Id } from '../../shared/types'
import { stripAnsi } from './outputSignals'

/** Claude's menu labels, whitespace-tolerant because the TUI emits cursor moves between words. */
const TRUST_YES_PATTERN = /Yes,\s*I\s*trust\s*this\s*folder/i
const TRUST_NO_PATTERN = /No,\s*exit/i

/**
 * Down (move from the preselected "No, exit" to "Yes"), then Enter as a SEPARATE write. Checked with the real
 * Claude Code 2.1.316: an Enter that arrives in the same write as the arrow is dropped and the menu stays open.
 */
export const TRUST_ANSWER_KEYS: readonly string[] = ['\x1b[B', '\r']
/** Pause after the menu appears (it must be ready for input), then between the two keys. */
export const TRUST_ANSWER_DELAY_MS = 500
export const TRUST_KEY_GAP_MS = 400

/** How much recent output is kept per session so a prompt split across writes is still recognised. */
export const TRUST_BUFFER_MAX = 4000

export function isTrustPrompt(text: string): boolean {
  const plain = stripAnsi(text)
  return TRUST_YES_PATTERN.test(plain) && TRUST_NO_PATTERN.test(plain)
}

/**
 * D122: Claude Code 2.1.337 also asks before it uses a folder given with --add-dir that it has not worked in ("Adding a
 * new directory ... No, start without it / Yes, add it"). Office advisers get the Office repos that way, so a repo the
 * person just added to Office hung every adviser at start. "No, start without it" starts selected, so the answer is
 * the same Down then Enter.
 */
const ADD_DIR_YES_PATTERN = /Yes,\s*add\s*it/i
const ADD_DIR_NO_PATTERN = /No,\s*start\s*without\s*it/i
/** At most this many folders are accepted per process (Office passes one per Office repo). */
export const ADD_DIR_ANSWERS_MAX = 20

export function isAddDirPrompt(text: string): boolean {
  const plain = stripAnsi(text)
  return ADD_DIR_YES_PATTERN.test(plain) && ADD_DIR_NO_PATTERN.test(plain)
}

/**
 * D122: only an Office Claude session started fresh is answered: its extra folders are the repos the person added to
 * Office, so adding them is what the person already asked for. Any other session keeps the question for the person.
 */
export function shouldAnswerAddDirPrompt(context: {
  readonly agent: AgentKind | undefined
  readonly office: boolean
  readonly firstStart: boolean
  readonly answers: number
}): boolean {
  return (
    context.office &&
    (context.agent === undefined || context.agent === 'claude') &&
    context.firstStart &&
    context.answers < ADD_DIR_ANSWERS_MAX
  )
}

export interface TrustPromptContext {
  /** Settings > Code: off by default. */
  readonly enabled: boolean
  readonly agent: AgentKind | undefined
  /** Present only for Code-mode (worktree) sessions. */
  readonly worktreeId: Id | undefined
  /** D53: the session is Jarvis. */
  readonly jarvis?: boolean
  /** D101: the session plays an Office role. */
  readonly office?: boolean
  /** True when this pty was started with a fresh conversation, not resumed or restarted. */
  readonly firstStart: boolean
  /** True once this process has already been answered. */
  readonly answered: boolean
}

/** True when the watcher is allowed to act on a trust prompt in this session. */
export function shouldAnswerTrustPrompt(context: TrustPromptContext): boolean {
  return (
    (context.jarvis === true || context.office === true || (context.enabled && context.worktreeId !== undefined)) &&
    (context.agent === undefined || context.agent === 'claude') &&
    context.firstStart &&
    !context.answered
  )
}

/** Keeps the tail of a session's output (ANSI stripped) for prompt detection across chunk boundaries. */
export function appendTrustBuffer(previous: string, chunk: string): string {
  return (previous + stripAnsi(chunk)).slice(-TRUST_BUFFER_MAX)
}
