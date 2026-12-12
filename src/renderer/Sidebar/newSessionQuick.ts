// D142: the quick New session form. Recent folders come from the sessions the person already has (no new storage);
// the rarely used fields fold under "More options", whose closed row says what is set; a disabled Create says why.

export const RECENT_FOLDER_LIMIT = 8

interface FolderSource {
  readonly cwd: string
  readonly createdAt: number
  readonly lastActiveAt?: number
}

function folderKey(path: string): string {
  return path.trim().replace(/[\\/]+$/, '').toLowerCase()
}

/** Distinct session folders, most recently used first (last activity, else creation). */
export function recentFolders(sessions: readonly FolderSource[], limit: number = RECENT_FOLDER_LIMIT): readonly string[] {
  const ordered = [...sessions].sort((a, b) => (b.lastActiveAt ?? b.createdAt) - (a.lastActiveAt ?? a.createdAt))
  const seen = new Set<string>()
  const result: string[] = []
  for (const session of ordered) {
    const key = folderKey(session.cwd)
    if (key.length === 0 || seen.has(key)) continue
    seen.add(key)
    result.push(session.cwd.trim())
    if (result.length >= limit) break
  }
  return result
}

export interface MoreOptionsValues {
  readonly groupName: string | null
  readonly statusName: string | null
  readonly argsRaw: string
  readonly remoteControl: boolean
  readonly askPermissions: boolean
}

function setParts(values: MoreOptionsValues): readonly string[] {
  const args = values.argsRaw.trim()
  return [
    values.groupName,
    values.statusName,
    args.length > 0 ? args : null,
    values.remoteControl ? 'Remote Control' : null,
    values.askPermissions ? 'Ask before tools' : null
  ].filter((part): part is string => part !== null && part.length > 0)
}

/** The closed "More options" row: what is set, or what is inside when nothing is. */
export function moreOptionsSummary(values: MoreOptionsValues): string {
  const parts = setParts(values)
  return parts.length > 0 ? parts.join(' · ') : 'Group, status, extra args'
}

export function createBlockedReason(form: { readonly folder: string; readonly modelError: string | null; readonly busy: boolean }): string | null {
  if (form.busy) return null
  if (form.folder.trim().length === 0) return 'Pick a folder to create the session.'
  if (form.modelError !== null) return 'Fix the model name to create the session.'
  return null
}
