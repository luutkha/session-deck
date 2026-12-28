// D123 (#9): a merge, rebase, cherry-pick or revert that stopped on conflicts in a worktree. Read a conflicted file,
// write the chosen side of each block, mark it resolved (git add / git rm), and Continue or Abort the operation.
// Only paths the Changes list marks as conflicted are ever touched.
import { existsSync } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { hasConflictMarkers, resolveConflicts } from '../../shared/conflictMarkers'
import { errorMessage } from '../../shared/guards'
import { CONFLICT_FILE_MAX_BYTES, type ConflictFile, type ConflictOperation, type ConflictPick, type ConflictResult, type WorktreeChanges } from '../../shared/types'
import { type GitRun, runGit } from './gitRunner'
import type { WorktreeRef } from './worktreeChanges'

/** Unmerged status pairs of `git status --porcelain` (both sides touched, or one side deleted). */
export const UNMERGED_XY: ReadonlySet<string> = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])

const PROBES: readonly (readonly [ConflictOperation, string])[] = [
  ['rebase', 'rebase-merge'],
  ['rebase', 'rebase-apply'],
  ['merge', 'MERGE_HEAD'],
  ['cherry-pick', 'CHERRY_PICK_HEAD'],
  ['revert', 'REVERT_HEAD']
]

/** The worktree's own git dir: `.git` is a folder in a main checkout and a `gitdir:` file in a linked worktree. */
export async function gitDirOf(worktreePath: string): Promise<string | null> {
  const dotGit = path.join(worktreePath, '.git')
  try {
    const info = await stat(dotGit)
    if (info.isDirectory()) return dotGit
    const match = /^gitdir:\s*(.+)$/m.exec(await readFile(dotGit, 'utf8'))
    return match?.[1] === undefined ? null : path.resolve(worktreePath, match[1].trim())
  } catch {
    return null
  }
}

/**
 * Which operation stopped half way in this worktree. Read from its own git dir with the file system (no git process:
 * this runs with every Changes scan). Not a repository, or nothing in progress = null.
 */
export async function readConflictOperation(worktreePath: string): Promise<ConflictOperation | null> {
  const gitDir = await gitDirOf(worktreePath)
  if (gitDir === null) return null
  for (const [operation, name] of PROBES) {
    if (existsSync(path.join(gitDir, name))) return operation
  }
  return null
}

function failed(error: string): ConflictResult {
  return { ok: false, error }
}

function conflictedPath(current: WorktreeChanges, filePath: string): boolean {
  return current.files.some((file) => file.path === filePath && file.conflict === true)
}

function fullPath(wt: WorktreeRef, filePath: string): string | null {
  if (filePath.length === 0 || path.isAbsolute(filePath) || filePath.split(/[\\/]/).some((part) => part === '' || part === '.' || part === '..')) return null
  const root = path.resolve(wt.path)
  const full = path.resolve(root, filePath)
  return full.startsWith(root + path.sep) ? full : null
}

const NOT_CONFLICTED = 'This file has no conflict to resolve.'

/** The working-tree text of a conflicted file (null when it is gone; too large = open it in the editor instead). */
export async function readConflictFile(wt: WorktreeRef, filePath: string, current: WorktreeChanges): Promise<ConflictFile> {
  if (!conflictedPath(current, filePath)) throw new Error(NOT_CONFLICTED)
  const full = fullPath(wt, filePath)
  if (full === null) throw new Error('Invalid file path.')
  try {
    const info = await stat(full)
    if (!info.isFile()) return { worktreeId: wt.id, path: filePath, text: null, tooLarge: false }
    if (info.size > CONFLICT_FILE_MAX_BYTES) return { worktreeId: wt.id, path: filePath, text: null, tooLarge: true }
    return { worktreeId: wt.id, path: filePath, text: await readFile(full, 'utf8'), tooLarge: false }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { worktreeId: wt.id, path: filePath, text: null, tooLarge: false }
    throw error
  }
}

/** Writes the picks into the file as it is on disk now (re-parsed, so a stale view cannot write the wrong lines). */
export async function writeConflictPicks(wt: WorktreeRef, filePath: string, picks: readonly (ConflictPick | null)[], current: WorktreeChanges): Promise<ConflictResult> {
  if (!conflictedPath(current, filePath)) return failed(NOT_CONFLICTED)
  const full = fullPath(wt, filePath)
  if (full === null) return failed('Invalid file path.')
  try {
    const text = await readFile(full, 'utf8')
    await writeFile(full, resolveConflicts(text, picks), 'utf8')
    return { ok: true }
  } catch (error) {
    return failed(errorMessage(error))
  }
}

/** keep = `git add` (refused while markers remain); delete = `git rm` (the file goes from the index and the disk). */
export async function markConflictResolved(wt: WorktreeRef, filePath: string, how: 'keep' | 'delete', current: WorktreeChanges, run: GitRun = runGit): Promise<ConflictResult> {
  if (!conflictedPath(current, filePath)) return failed(NOT_CONFLICTED)
  const full = fullPath(wt, filePath)
  if (full === null) return failed('Invalid file path.')
  try {
    if (how === 'keep') {
      if (!existsSync(full)) return failed('The file is not on disk. Choose Delete file, or restore it first.')
      const info = await stat(full)
      if (info.isFile() && info.size <= CONFLICT_FILE_MAX_BYTES && hasConflictMarkers(await readFile(full, 'utf8'))) {
        return failed('Conflict markers are still in the file. Pick a side for every block first.')
      }
      await run(['add', '--', filePath], { cwd: wt.path })
    } else {
      await run(['rm', '--quiet', '--force', '--ignore-unmatch', '--', filePath], { cwd: wt.path })
    }
    return { ok: true }
  } catch (error) {
    return failed(errorMessage(error))
  }
}

/** Git never opens an editor from here: the prepared message is used as is. */
const NO_EDITOR = ['-c', 'core.editor=true', '-c', 'sequence.editor=true']

/** Finishes the stopped operation once nothing is unmerged any more. */
export async function continueOperation(wt: WorktreeRef, current: WorktreeChanges, run: GitRun = runGit): Promise<ConflictResult> {
  const operation = await readConflictOperation(wt.path)
  if (operation === null) return failed('No merge, rebase, cherry-pick or revert is in progress here.')
  if (current.files.some((file) => file.conflict === true)) return failed('Resolve every conflicted file first (Mark resolved).')
  const args = operation === 'merge' ? [...NO_EDITOR, 'commit', '--no-edit'] : [...NO_EDITOR, operation, '--continue']
  try {
    await run(args, { cwd: wt.path, timeoutMs: 120_000 })
    return { ok: true }
  } catch (error) {
    // A rebase that stops on the next commit's conflicts is not a failure of Continue: the list shows them.
    if (operation === 'rebase' && (await readConflictOperation(wt.path)) === 'rebase') return { ok: true }
    return failed(errorMessage(error))
  }
}

/** Abandons the stopped operation: the worktree goes back to where it was before it started. */
export async function abortOperation(wt: WorktreeRef, run: GitRun = runGit): Promise<ConflictResult> {
  const operation = await readConflictOperation(wt.path)
  if (operation === null) return failed('No merge, rebase, cherry-pick or revert is in progress here.')
  try {
    await run([operation, '--abort'], { cwd: wt.path, timeoutMs: 60_000 })
    return { ok: true }
  } catch (error) {
    return failed(errorMessage(error))
  }
}
