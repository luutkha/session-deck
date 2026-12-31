// D151 (#9): pure rules of the conflict view and the operation bar.
import type { ConflictOperation, WorktreeChanges } from '../../../shared/types'

const OPERATION_NAME: Record<ConflictOperation, string> = {
  merge: 'Merge',
  rebase: 'Rebase',
  'cherry-pick': 'Cherry-pick',
  revert: 'Revert'
}

export function conflictCount(changes: WorktreeChanges | null): number {
  return changes === null ? 0 : changes.files.filter((file) => file.conflict === true).length
}

/** The operation bar's sentence, or null when nothing is in progress. */
export function operationText(changes: WorktreeChanges | null): string | null {
  if (changes?.operation === undefined) return null
  const name = OPERATION_NAME[changes.operation]
  const count = conflictCount(changes)
  if (count === 0) return `${name} in progress. Every conflict is resolved: Continue finishes it.`
  return `${name} in progress: ${String(count)} file${count === 1 ? ' has' : 's have'} conflicts.`
}

export function continueLabel(operation: ConflictOperation): string {
  return operation === 'merge' ? 'Commit merge' : `Continue ${OPERATION_NAME[operation].toLowerCase()}`
}

export function abortConfirmText(operation: ConflictOperation): string {
  return `Abort the ${OPERATION_NAME[operation].toLowerCase()}? The worktree goes back to how it was before it started; the sides you picked are lost.`
}

/** A side's button text: git's label when it is short, else ours/theirs. */
export function sideLabel(side: 'ours' | 'theirs', gitLabel: string): string {
  const name = side === 'ours' ? 'ours' : 'theirs'
  const trimmed = gitLabel.trim()
  return trimmed.length > 0 && trimmed.length <= 24 ? `Use ${name} (${trimmed})` : `Use ${name}`
}

/** The conflicted file the list should open first: the selected one when still conflicted, else the first conflict. */
export function firstConflict(changes: WorktreeChanges | null): string | null {
  return changes?.files.find((file) => file.conflict === true)?.path ?? null
}
