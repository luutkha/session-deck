// D143: temporary agent failures read off the screen (an overloaded API, a 5xx, a timeout, a dropped connection), so
// Office can retry the turn by itself instead of waiting for the stuck watchdog. Usage/plan limits are NOT here: they
// have their own path (outputSignals.ts USAGE_LIMIT_PATTERNS, opencode/health.ts) that pauses the task until a reset.
import { USAGE_LIMIT_PATTERNS } from './outputSignals'
import { isOpencodeUsageLimit } from '../opencode/health'

/** Claude Code prints "API Error: 529 {...overloaded_error...}", "API Error: 500 ...", "API Error (Request timed out.)". */
export const CLAUDE_TRANSIENT_ERROR_PATTERNS: readonly RegExp[] = [
  /API\s*Error\s*[:(]?\s*(?:5\d\d|408|429)\b/i,
  /API\s*Error[^\n]{0,40}?(?:connection\s*error|timed\s*out|overloaded|ECONNRESET|socket\s*hang\s*up|fetch\s*failed)/i,
  /\boverloaded_error\b/i
]

/** OpenCode shows the provider's failure in its TUI: an AI SDK call error, a 5xx, an overloaded model, a reset socket. */
export const OPENCODE_TRANSIENT_ERROR_PATTERNS: readonly RegExp[] = [
  /\bAI_APICallError\b|\bAPICallError\b/,
  /\boverloaded(?:_error)?\b/i,
  /\b5\d\d\b[^\n]{0,30}\b(?:internal server error|bad gateway|service unavailable|gateway time-?out)\b/i,
  /\b(?:ECONNRESET|ETIMEDOUT|ECONNREFUSED|socket hang up|fetch failed)\b/,
  /\brequest timed out\b/i
]

/** Cheap pre-check: every Claude pattern needs one of these fragments, so a chunk without them skips the regexes. */
const CLAUDE_FRAGMENT = /api\s*error|overloaded/i

/** The longest reason kept for a note; the rest of a JSON error body is noise. */
export const AGENT_ERROR_REASON_MAX = 120

function firstMatchingLine(text: string, patterns: readonly RegExp[]): string | null {
  for (const line of text.split(/\r?\n/)) {
    if (!patterns.some((pattern) => pattern.test(line))) continue
    // eslint-disable-next-line no-control-regex
    const cleaned = line.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
    if (cleaned.length > 0) return cleaned.slice(0, AGENT_ERROR_REASON_MAX)
  }
  return null
}

/**
 * D143: the screen line of a temporary failure in `text` (already ANSI-stripped), or null. A usage/plan limit is
 * never reported here, so a limited turn is paused for its reset instead of being retried into the same limit.
 */
export function transientAgentError(text: string, agent: 'claude' | 'opencode'): string | null {
  if (typeof text !== 'string' || text.length === 0) return null
  if (agent === 'claude') {
    if (!CLAUDE_FRAGMENT.test(text)) return null
    if (USAGE_LIMIT_PATTERNS.some((pattern) => pattern.test(text))) return null
    return firstMatchingLine(text, CLAUDE_TRANSIENT_ERROR_PATTERNS)
  }
  if (isOpencodeUsageLimit(text)) return null
  return firstMatchingLine(text, OPENCODE_TRANSIENT_ERROR_PATTERNS)
}
