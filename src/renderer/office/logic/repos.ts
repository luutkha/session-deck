// Office mode (D106): the office repositories.
// The repos the New task form starts with, the ones the person checks and the session that owns a task.
// Pure renderer logic: no React, no IO.

import type { OfficeRepoView, OfficeTaskStatus, OfficeTaskView } from '../../../shared/officeTypes'

/**
 * The repository the New task form starts with: the first one when any exists. `null` means the Office folder, so the
 * form never guesses a repo for an office that has none.
 */
export function defaultRepoChoice(repos: readonly OfficeRepoView[]): string | null {
  return repos[0]?.id ?? null
}

/** D106: the repos the New task form starts with: the first office repo, exactly as before. */
export function defaultRepoSelection(repos: readonly OfficeRepoView[]): readonly string[] {
  const first = repos[0]
  return first === undefined ? [] : [first.id]
}

/** D106: checks or unchecks one repo; the order of the others is kept (the first checked is the primary). */
export function toggleRepoSelection(
  selected: readonly string[],
  repoId: string
): readonly string[] {
  return selected.includes(repoId)
    ? selected.filter((current) => current !== repoId)
    : [...selected, repoId]
}

/** D106: what the New task form sends for the checked repos. */
export interface OfficeTaskRepoArgs {
  /** The primary repo (the first checked one), or null for the Office folder. */
  readonly repoId: string | null
  /** Every checked repo, primary first. */
  readonly repoIds: readonly string[]
}

/**
 * Maps the checked repos to the submit arguments: the first checked repo is the primary (repoId) and repoIds keeps
 * them in that order. A repo removed from the office in the meantime is dropped and a repeated pick counts once.
 */
export function taskRepoArgs(
  selected: readonly string[],
  repos: readonly OfficeRepoView[]
): OfficeTaskRepoArgs {
  const available = new Set<string>(repos.map((repo) => repo.id))
  const repoIds: string[] = []
  for (const id of selected) {
    if (available.has(id) && !repoIds.includes(id)) repoIds.push(id)
  }
  return { repoId: repoIds[0] ?? null, repoIds }
}

/**
 * D106: the repositories a task spans as one line for its card ("Repos: App, Site"); null when the task has no
 * repoIds, so an older single-repo card looks exactly as before. An unknown id shows as the id itself.
 */
export function taskReposLabel(
  task: OfficeTaskView,
  repoNames: Readonly<Record<string, string>>
): string | null {
  const ids = task.repoIds
  if (ids === undefined || ids.length === 0) return null
  const names = ids.map((id) => {
    const name = repoNames[id]?.trim()
    return name !== undefined && name.length > 0 ? name : id
  })
  return `Repos: ${names.join(', ')}`
}


/** The statuses in which a developer owns the task; every other status is driven by the Tech Lead. */
const DEVELOPER_OWNED_STATUSES: readonly OfficeTaskStatus[] = ['assigned', 'in-progress', 'review']

/**
 * The session a task's menu talks to: its developer while one is responsible, the Tech Lead otherwise. Undefined when
 * the office has no Tech Lead session yet (Open session is then disabled).
 */
export function taskOwnerSession(
  task: OfficeTaskView,
  techLeadSessionId: string | undefined
): string | undefined {
  return DEVELOPER_OWNED_STATUSES.includes(task.status) ? task.developerSession : techLeadSessionId
}
