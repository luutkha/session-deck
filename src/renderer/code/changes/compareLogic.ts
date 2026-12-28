// D123 (#8): pure rules of the Compare picker in the Changes panel.
import { isCompareRef, type CompareChoices, type WorktreeChanges } from '../../../shared/types'

export interface CompareOption {
  readonly ref: string
  readonly label: string
  readonly group: 'Branches' | 'Tags' | 'Commits'
}

const SHORT_SHA = 7

export function shortRef(ref: string): string {
  return /^[0-9a-f]{40}$/.test(ref) ? ref.slice(0, SHORT_SHA) : ref
}

/** The line under the header: what the list is compared with. */
export function compareLabel(changes: WorktreeChanges | null): string {
  if (changes === null) return 'Compared with the base'
  if (changes.compareRef !== undefined) return `Compared with ${shortRef(changes.compareRef)}`
  return changes.baseBranch !== undefined ? `Compared with base (${changes.baseBranch})` : 'Compared with the base'
}

/** Every pickable ref, filtered by the typed text (case-insensitive, any part); the base branch is the Base row. */
export function compareOptions(choices: CompareChoices | null, query: string): readonly CompareOption[] {
  if (choices === null) return []
  const q = query.trim().toLowerCase()
  const matches = (text: string): boolean => q === '' || text.toLowerCase().includes(q)
  const options: CompareOption[] = [
    ...choices.branches.filter((b) => b !== choices.baseBranch).map((ref): CompareOption => ({ ref, label: ref, group: 'Branches' })),
    ...choices.tags.map((ref): CompareOption => ({ ref, label: ref, group: 'Tags' })),
    ...choices.commits.map((c): CompareOption => ({ ref: c.sha, label: `${shortRef(c.sha)} ${c.subject}`, group: 'Commits' }))
  ]
  return options.filter((o) => matches(o.label))
}

/** What Enter in the box picks: an exact listed ref, else the typed text when git could read it as one ref. */
export function typedRef(query: string): string | null {
  const ref = query.trim()
  return isCompareRef(ref) ? ref : null
}
