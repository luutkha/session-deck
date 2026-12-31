// Office Setup screen: the repo commands and the Jira guide (D120): what a repo's test, build and setup commands
// are, which files a new worktree starts with, and the person's Jira guide. Every reader goes through the D120 default,
// because an older settings file has none of these keys and must keep working unchanged.

import type { OfficeRepoCommands, OfficeSettingsFile } from '../../../shared/officeTypes'
import { COPY_FILES_MAX, COPY_FILE_PATH_MAX, REPO_COMMAND_MAX } from './limits'

/** D120: the empty commands of a repo the person has not set up yet. */
export const EMPTY_REPO_COMMANDS: OfficeRepoCommands = { test: '', build: '', setup: '', copyFiles: [] }

/** D120: one repo's commands; a repo with none reads as empty (never undefined at the field). */
export function repoCommandsFor(settings: OfficeSettingsFile, repoId: string): OfficeRepoCommands {
  return settings.repoCommands?.[repoId] ?? EMPTY_REPO_COMMANDS
}

/** true when every field is blank: such an entry is dropped instead of saved as a dead key. */
function isEmptyRepoCommands(commands: OfficeRepoCommands): boolean {
  return (
    commands.test.trim().length === 0 &&
    commands.build.trim().length === 0 &&
    commands.setup.trim().length === 0 &&
    commands.copyFiles.length === 0
  )
}

/** D120: stores one repo's commands; an all-empty entry is removed from repoCommands. */
export function setRepoCommands(
  settings: OfficeSettingsFile,
  repoId: string,
  commands: OfficeRepoCommands
): OfficeSettingsFile {
  if (repoId.trim().length === 0) return settings
  const all: Record<string, OfficeRepoCommands> = { ...(settings.repoCommands ?? {}) }
  if (isEmptyRepoCommands(commands)) {
    delete all[repoId]
  } else {
    all[repoId] = commands
  }
  return { ...settings, repoCommands: all }
}

/** D120: the three shell commands of a repo, in the order the form shows them. */
export type OfficeRepoCommandField = 'test' | 'build' | 'setup'

export const OFFICE_REPO_COMMAND_FIELDS: readonly OfficeRepoCommandField[] = ['test', 'build', 'setup']

/** D120: replaces one command of a repo. */
export function setRepoCommand(
  settings: OfficeSettingsFile,
  repoId: string,
  field: OfficeRepoCommandField,
  value: string
): OfficeSettingsFile {
  const current = repoCommandsFor(settings, repoId)
  return setRepoCommands(settings, repoId, { ...current, [field]: value })
}

/** D120: the "Copy into new worktrees" field: one relative path per line, blanks dropped, duplicates collapsed. */
export function parseCopyFiles(text: string): readonly string[] {
  return [
    ...new Set(
      text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
    )
  ]
}

/** D120: replaces a repo's copy list from its textarea text. */
export function setRepoCopyFiles(settings: OfficeSettingsFile, repoId: string, text: string): OfficeSettingsFile {
  const current = repoCommandsFor(settings, repoId)
  return setRepoCommands(settings, repoId, { ...current, copyFiles: parseCopyFiles(text) })
}

/** D120: the inline problems of one repo's commands; null = that field is fine. */
export interface OfficeRepoCommandsProblems {
  readonly test: string | null
  readonly build: string | null
  readonly setup: string | null
  readonly copyFiles: string | null
}

/** D120: a command is one shell line; the same cap main enforces (measured trimmed). */
function repoCommandProblem(value: string): string | null {
  return value.trim().length > REPO_COMMAND_MAX
    ? `Must be ${String(REPO_COMMAND_MAX)} characters or fewer.`
    : null
}

/** D120: the same rule main applies to a copy path: relative, short, no drive letter and no "..". */
function copyPathProblem(path: string): string | null {
  if (path.length === 0 || path.length > COPY_FILE_PATH_MAX) {
    return `Each path must be ${String(COPY_FILE_PATH_MAX)} characters or fewer.`
  }
  if (path.includes('\0')) return 'A path cannot contain control characters.'
  if (/^[\\/]/.test(path)) return 'Use a path relative to the repository.'
  if (/^[A-Za-z]:/.test(path)) return 'A drive letter is not a relative path.'
  if (path.split(/[\\/]+/).includes('..')) return 'A path cannot contain "..".'
  return null
}

/** D120: what blocks Save in one repo's commands, as short inline sentences. */
export function repoCommandsProblems(commands: OfficeRepoCommands): OfficeRepoCommandsProblems {
  const copyFiles =
    commands.copyFiles.length > COPY_FILES_MAX
      ? `At most ${String(COPY_FILES_MAX)} paths.`
      : (commands.copyFiles.map(copyPathProblem).find((problem) => problem !== null) ?? null)
  return {
    test: repoCommandProblem(commands.test),
    build: repoCommandProblem(commands.build),
    setup: repoCommandProblem(commands.setup),
    copyFiles
  }
}

/** D120: the person's Jira guide; '' = Jira stays off. */
export function jiraGuide(settings: OfficeSettingsFile): string {
  return settings.jiraGuide ?? ''
}

/** D120: stores the guide as typed (main trims it on save); the cap is checked by editorProblems. */
export function setJiraGuide(settings: OfficeSettingsFile, text: string): OfficeSettingsFile {
  if (jiraGuide(settings) === text) return settings
  return { ...settings, jiraGuide: text }
}
