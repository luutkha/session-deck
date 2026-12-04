// D122: whether a change is risky enough to ask the person before landing, and the tiny glob matcher the flow safety
// rules share (officeScope.ts reuses matchGlob). Pure: no Node, no DOM, no IO, no dependency.
import type { OfficeTaskRisk } from './officeTypes'

/**
 * D122: paths that make a change risky, whatever the repo (a glob relative to the repo root). Migrations and SQL can
 * change data, auth/security touches who may do what, secrets and env files hold credentials, config and CI change how
 * everything builds, and the lock files/package.json change what the project depends on. workflow.riskPatterns adds to
 * these; it never replaces them, so turning the gate on cannot silently stop watching the built-in set.
 */
export const DEFAULT_RISK_PATTERNS: readonly string[] = [
  '**/migrations/**',
  '**/migration/**',
  '**/*.sql',
  '**/auth/**',
  '**/security/**',
  '**/*secret*',
  '**/.env*',
  '**/*.config.*',
  '**/config/**',
  '.github/workflows/**',
  '**/Dockerfile',
  'package.json',
  '**/package-lock.json',
  '**/pnpm-lock.yaml',
  '**/yarn.lock',
  '**/*.pem',
  '**/*.key'
]

/** D122: a change above this many changed lines is risky on its own (a large diff is hard to check). */
export const RISK_LINES_MAX = 400

/** D122: at most this many matching files are listed; the rest become one "and N more". */
const RISK_FILES_LISTED = 5

/** D122: from this attempt on, a change is risky (the work already failed twice). */
const RISK_ATTEMPT_MIN = 3

/**
 * D122: normalises a path or glob for matching: backslashes become forward slashes, a leading "./" is dropped, and the
 * text is lowercased (Windows paths are case-insensitive, and a repo path should not be risky only in one casing).
 */
function normaliseForGlob(value: string): string {
  let text = value.trim().replace(/\\/g, '/')
  while (text.startsWith('./')) text = text.slice(2)
  return text.toLowerCase()
}

/**
 * D122: turns a glob into an anchored regexp. `**` matches across folders ("**\/" also matches no folder at all, so
 * "**\/auth/**" fits both "auth/x.ts" and "src/auth/x.ts"), `*` stays inside one folder, `?` is one character.
 */
function globToRegExp(pattern: string): RegExp {
  const glob = normaliseForGlob(pattern)
  let source = '^'
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index]
    if (char === '*') {
      if (glob[index + 1] === '*') {
        if (glob[index + 2] === '/') {
          // "**/" = zero or more folders, so the pattern also matches at the repo root.
          source += '(?:.*/)?'
          index += 2
        } else {
          source += '.*'
          index += 1
        }
      } else {
        source += '[^/]*'
      }
    } else if (char === '?') {
      source += '[^/]'
    } else if ('\\^$.|+()[]{}'.includes(char)) {
      source += `\\${char}`
    } else {
      source += char
    }
  }
  return new RegExp(`${source}$`)
}

/** D122: whether a repo path matches a glob (`**`, `*`, `?`; forward slashes; case-insensitive). Shared by scope. */
export function matchGlob(pattern: string, path: string): boolean {
  return globToRegExp(pattern).test(normaliseForGlob(path))
}

export interface OfficeRiskInput {
  /** The files the change touched, relative to the repo root (other spellings are normalised). */
  readonly files: readonly string[]
  /** Added plus removed lines of the change (the diff's size). */
  readonly linesChanged: number
  /** The dispatch number of this attempt (1 = the first try; absent = 1). */
  readonly attempt?: number
  /** workflow.riskPatterns: extra globs on top of DEFAULT_RISK_PATTERNS. */
  readonly patterns?: readonly string[]
}

/**
 * D122: why a change is risky, in plain words. Any reason makes it risky: it touches a guarded path, it is a large
 * diff, or it is already the third attempt. The reason list is ordered files first (at most five, then "and N more"),
 * then the size, then the attempt; the person reads them in the approval question.
 */
export function assessRisk(input: OfficeRiskInput, now: number): OfficeTaskRisk {
  const patterns = [...DEFAULT_RISK_PATTERNS, ...(input.patterns ?? [])]
    .map((pattern) => pattern.trim())
    .filter((pattern) => pattern.length > 0)
  const files = [...new Set(input.files.map((file) => file.trim()).filter((file) => file.length > 0))]
  const hits: string[] = []
  const seen = new Set<string>()
  for (const file of files) {
    const normalised = normaliseForGlob(file)
    if (seen.has(normalised)) continue
    if (!patterns.some((pattern) => matchGlob(pattern, normalised))) continue
    seen.add(normalised)
    hits.push(file)
  }

  const reasons: string[] = hits.slice(0, RISK_FILES_LISTED).map((file) => `touches ${file}`)
  if (hits.length > RISK_FILES_LISTED) reasons.push(`and ${hits.length - RISK_FILES_LISTED} more`)
  if (Number.isFinite(input.linesChanged) && input.linesChanged > RISK_LINES_MAX) {
    reasons.push(`${input.linesChanged} lines changed`)
  }
  if (input.attempt !== undefined && input.attempt >= RISK_ATTEMPT_MIN) {
    reasons.push(`attempt ${input.attempt}`)
  }
  return { risky: reasons.length > 0, reasons, at: now }
}
