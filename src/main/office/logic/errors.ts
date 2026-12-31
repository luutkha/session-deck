// Office mode (D101): the plain-error helper and the send/answer result guards (a refusal, a queued send, no answer yet).

import { errorMessage } from '../../../shared/guards'

/** Any thrown value as one plain Error: an IPC rejection (or a tool failure) must not leak an object to the renderer. */
export function plainError(error: unknown): Error {
  return new Error(errorMessage(error))
}

/** The part of Jarvis's send_prompt refusal that means Claude asked the folder-trust question and nothing was typed. */
const TRUST_REFUSAL = 'asking whether to trust'

/** True when Jarvis's send_prompt result is the folder-trust refusal (text, not a thrown error). */
export function isTrustRefusal(result: string): boolean {
  return result.toLowerCase().includes(TRUST_REFUSAL)
}

/** D119: send_prompt's result when the session was busy and the prompt only joined its queue (not typed now). */
export function isQueuedSend(result: string): boolean {
  return /^(queued for|queued as number)\b/i.test(result.trim())
}

/** D119: get_last_answer's "no conversation"/"no reply yet" texts are not an answer. */
export function isUnreadableAnswer(answer: string): boolean {
  const text = answer.trim()
  return text.startsWith('No saved conversation to read') || text.startsWith('The last prompt has no reply yet')
}

/**
 * How many times Office re-sends after a trust refusal while D101 auto-trust answers the menu.
 * Matches Jarvis's schedule/voice retry count so a freshly launched ticket Tester is not failed mid-handoff.
 */
export const OFFICE_TRUST_SEND_RETRIES = 3

/** Pause between trust-refusal retries; covers auto-trust key gap plus enough pty output to leave the menu. */
export const OFFICE_TRUST_SEND_RETRY_MS = 3000

/**
 * Jarvis's send_prompt does not throw while Claude asks "Do you trust the files in this folder?"; it returns the
 * refusal as result text. A caller that drops that text reports a delivery that never happened, so every Office send
 * turns it into an error and lets the existing failure handling (a task note, an error to the person) take over.
 */
export function assertPromptTyped(sessionName: string, result: string): void {
  if (!isTrustRefusal(result)) return
  const detail = result.trim()
  throw new Error(
    detail === ''
      ? `"${sessionName}" is asking whether to trust its folder. Nothing was typed.`
      : detail
  )
}
