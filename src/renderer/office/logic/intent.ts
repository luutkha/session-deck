// Office mode (D120): the New task form's intent guess and acceptance criteria.
// Only a testing phrase makes the guess high confidence; the criteria are the form's one-per-line list.
// Pure renderer logic: no React, no IO.

import { OFFICE_ACCEPTANCE_MAX, OFFICE_CRITERION_MAX } from '../../../shared/officeTypes'

/**
 * D120: only a phrase makes a test-only guess high confidence. A lone "test", "qa" or "verify" also appears in build
 * requests ("add a test", "verify the layout"), so it stays a low-confidence guess.
 */
const TEST_PHRASE_PATTERN =
  /\b(?:(?:test|testing|qa)\s+only|only\s+(?:test|testing|qa)|just\s+(?:test|testing|qa)|retest|regression\s+tests?|verify\s+(?:the\s+)?(?:ticket|fix))\b/i
const TEST_WORD_PATTERN = /\b(test|testing|qa|verify)\b/i

export interface OfficeIntentDetection {
  readonly intent: 'build' | 'test'
  readonly confidence: 'high' | 'low'
  readonly reason: string
}

/**
 * Infers a likely task intent from title/description keywords so the New task form can suggest a fast path.
 * D120: a testing phrase ("test only", "retest", ...) is high confidence; a lone keyword is only a weak hint.
 */
export function detectTaskIntent(title: string, description: string): OfficeIntentDetection {
  const text = `${title}\n${description}`
  if (TEST_PHRASE_PATTERN.test(text)) {
    return {
      intent: 'test',
      confidence: 'high',
      reason: 'A testing phrase was detected (e.g. "test only", "retest", "verify the fix").'
    }
  }
  if (TEST_WORD_PATTERN.test(text)) {
    return {
      intent: 'test',
      confidence: 'low',
      reason: 'A testing word was detected, but no phrase that clearly makes this test-only work.'
    }
  }
  return {
    intent: 'build',
    confidence: 'low',
    reason: 'No explicit testing keywords detected.'
  }
}

/**
 * D120: the acceptance criteria of the New task form, one per line. Blank lines are dropped and every line is trimmed;
 * the order is kept (the Tester reports results by index).
 */
export function parseAcceptance(text: string): readonly string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

/** D120: null when the acceptance criteria may be sent (max 20 lines of 300 characters each). */
export function validateAcceptance(text: string): string | null {
  const criteria = parseAcceptance(text)
  if (criteria.length > OFFICE_ACCEPTANCE_MAX) {
    return `Use ${String(OFFICE_ACCEPTANCE_MAX)} acceptance criteria or fewer.`
  }
  if (criteria.some((criterion) => criterion.length > OFFICE_CRITERION_MAX)) {
    return `Keep each criterion to ${String(OFFICE_CRITERION_MAX)} characters or fewer.`
  }
  return null
}
