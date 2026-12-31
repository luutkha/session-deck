// Office mode (D103): the knowledge hub.
// The knowledge build of one repo folder and the advisers consulted for a task.
// Pure renderer logic: no React, no IO.

import type { OfficeAdvisorRole, OfficeKnowledgeEntry } from '../../../shared/officeTypes'

/** How two folder paths name the same repo on Windows: case and a trailing separator do not matter. */
function folderKey(folder: string): string {
  return folder.trim().replace(/[\\/]+$/, '').trim().toLowerCase()
}

/**
 * D103: the knowledge build of one office repo, if Jarvis has ever scanned it. Matched the way Windows compares
 * folders, so the record found by a Settings path with another case still shows on the repo's row.
 */
export function knowledgeFor(
  entries: readonly OfficeKnowledgeEntry[],
  folder: string
): OfficeKnowledgeEntry | undefined {
  const wanted = folderKey(folder)
  if (wanted.length === 0) return undefined
  return entries.find((entry) => folderKey(entry.folder) === wanted)
}

/**
 * D103: the advisers consulted for a task, as one line for the card ("Asked: BA, SA"). The role id is upper-cased
 * unless the office has a title for it; the office's own titles read better for custom roles. Null when nobody was
 * asked, so a card with no advice stays as small as before.
 */
export function consultedLabel(
  consulted: readonly OfficeAdvisorRole[] | undefined,
  titles?: Readonly<Record<string, string>>
): string | null {
  if (consulted === undefined || consulted.length === 0) return null
  const labels = consulted.map((role) => {
    const title = titles?.[role]?.trim()
    return title !== undefined && title.length > 0 ? title : role.toUpperCase()
  })
  return `Asked: ${labels.join(', ')}`
}
