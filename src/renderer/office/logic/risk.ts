// Office mode (D122): the extra risky paths of a workflow.
// The one-per-line field, the duplicates it drops and the limits it accepts.
// Pure renderer logic: no React, no IO.

/** D122: at most this many extra risky paths (workflow.riskPatterns). */
export const OFFICE_RISK_PATTERNS_MAX = 30
/** D122: the longest accepted risky glob. */
export const OFFICE_RISK_PATTERN_MAX = 200

/** D122: the extra risky paths from a one-per-line field: trimmed, blanks dropped, duplicates collapsed, order kept. */
export function parseRiskPatterns(text: string): readonly string[] {
  const seen = new Set<string>()
  const patterns: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const value = line.trim()
    if (value.length === 0 || seen.has(value)) continue
    seen.add(value)
    patterns.push(value)
  }
  return patterns
}

/** D122: what blocks saving the extra risky paths, or null. The same limits main should accept. */
export function riskPatternsProblem(text: string): string | null {
  const patterns = parseRiskPatterns(text)
  if (patterns.length > OFFICE_RISK_PATTERNS_MAX) {
    return `Use ${String(OFFICE_RISK_PATTERNS_MAX)} extra paths or fewer.`
  }
  if (patterns.some((pattern) => pattern.length > OFFICE_RISK_PATTERN_MAX)) {
    return `Keep each extra path to ${String(OFFICE_RISK_PATTERN_MAX)} characters or fewer.`
  }
  return null
}
