// D123 (#3): the prompts "Ask to review" and "Ask to fix" send to the worktree's agent session. Pure; every prompt
// stays under QUEUE_TEXT_MAX (the queue and the typed prompt share that cap).
import { QUEUE_TEXT_MAX, type ChangedFile, type WorktreeChanges } from '../../../shared/types'

const MAX_LISTED_FILES = 40
const MAX_HUNK_CHARS = 2400
const INSTRUCTION_MAX = 600

function counts(file: ChangedFile): string {
  if (file.additions === null || file.deletions === null) return file.kind
  return `${file.kind}, +${String(file.additions)} -${String(file.deletions)}`
}

/** What the changes are compared with, in words the agent can run git with. */
export function comparedWith(changes: WorktreeChanges): string {
  if (changes.compareRef !== undefined) return `compared with ${changes.compareRef} (git diff ${changes.compareRef})`
  const base = changes.baseBranch ?? 'the base branch'
  return `compared with ${base} (git diff $(git merge-base ${base} HEAD))`
}

function cap(text: string): string {
  return text.length <= QUEUE_TEXT_MAX ? text : text.slice(0, QUEUE_TEXT_MAX - 1) + '…'
}

/** Review of the whole worktree, or of one file when `path` is given. */
export function reviewPrompt(changes: WorktreeChanges, path: string | null): string {
  if (path !== null) {
    const file = changes.files.find((f) => f.path === path)
    return cap([
      `Review my changes to ${path}${file !== undefined ? ` (${counts(file)})` : ''} in this worktree, ${comparedWith(changes)}.`,
      'Look for bugs, risky edits, missing tests and unclear code. List the findings with line numbers, most serious first.',
      'Do not change any files yet.'
    ].join('\n'))
  }
  const listed = changes.files.slice(0, MAX_LISTED_FILES).map((f) => `- ${f.path} (${counts(f)})`)
  const more = changes.files.length > MAX_LISTED_FILES ? [`- … and ${String(changes.files.length - MAX_LISTED_FILES)} more`] : []
  return cap([
    `Review the changes in this worktree, ${comparedWith(changes)}.`,
    `Changed files (${String(changes.files.length)}):`,
    ...listed,
    ...more,
    'Look for bugs, risky edits, missing tests and unclear code. List the findings by file and line, most serious first.',
    'Do not change any files yet.'
  ].join('\n'))
}

/** The i-th hunk of a unified diff (its @@ line and body), or null when the diff has fewer hunks. */
export function hunkAt(diff: string, index: number): string | null {
  const lines = diff.split('\n')
  let seen = -1
  const out: string[] = []
  for (const line of lines) {
    if (line.startsWith('@@')) {
      seen += 1
      if (seen > index) break
    }
    if (seen === index) out.push(line)
  }
  return out.length === 0 ? null : out.join('\n').replace(/\n+$/, '')
}

/** Ask to fix one hunk: the hunk text (cut when long) and the person's instruction (or "fix any bug"). */
export function fixPrompt(path: string, hunk: string, instruction: string): string {
  const what = instruction.trim().slice(0, INSTRUCTION_MAX)
  const body = hunk.length <= MAX_HUNK_CHARS ? hunk : hunk.slice(0, MAX_HUNK_CHARS) + '\n… (cut)'
  return cap([
    `In ${path}, look at this block of my changes:`,
    '```diff',
    body,
    '```',
    what.length > 0 ? `Change it: ${what}` : 'Fix any bug or problem in it. If it is fine, say so and change nothing.',
    'Only edit this file unless the fix needs more; say what you changed.'
  ].join('\n'))
}
