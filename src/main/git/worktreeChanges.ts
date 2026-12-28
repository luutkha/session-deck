// What differs between a worktree and its base: tracked changes (committed, staged, unstaged) plus untracked files.
import path from 'node:path'
import { CHANGES_MAX_FILES, type ChangedFile, type Id, type WorktreeChanges } from '../../shared/types'
import { isDirectory } from './fsCheck'
import { GIT_FATAL_EXIT_CODE, type GitRun, runGit } from './gitRunner'
import { countUntrackedAdditions } from './untrackedCount'
import { mapLimit } from './limiter'
import {
  type LineCounts,
  type NameStatusEntry,
  parseNameStatusZ,
  parseNumstatZ
} from './worktreeParse'
import { errorMessage } from '../../shared/guards'
import { resolveCompareRef } from './compareRef'
import { readConflictOperation, UNMERGED_XY } from './conflicts'

export interface WorktreeRef {
  readonly id: Id
  readonly path: string
  readonly baseBranch: string
  readonly baseCommit: string
  /** D123 (#8): compare with this branch/tag/commit instead of the base. */
  readonly compareRef?: string
}

const SHA_PATTERN = /^[0-9a-f]{40}$/
const NO_COUNTS: LineCounts = { additions: null, deletions: null }

/**
 * The commit the worktree is compared with: merge-base(baseBranch, HEAD), so later commits on the base do not show up.
 * Falls back to the commit stored at creation when the base branch is gone or there is no merge-base.
 */
export async function diffBase(wt: WorktreeRef, run: GitRun = runGit): Promise<string> {
  // D123 (#8): a chosen compare ref is used as is (the working tree against that commit); a gone ref is an error.
  if (wt.compareRef !== undefined) return resolveCompareRef(wt.path, wt.compareRef, run)
  const result = await run(['merge-base', wt.baseBranch, 'HEAD'], {
    cwd: wt.path,
    okCodes: [0, 1, GIT_FATAL_EXIT_CODE]
  })
  const sha = result.stdout.trim()
  return result.code === 0 && SHA_PATTERN.test(sha) ? sha : wt.baseCommit
}

/** Untracked files read at the same time while counting their lines. */
const UNTRACKED_READ_CONCURRENCY = 8

function toChangedFile(entry: NameStatusEntry, counts: LineCounts): ChangedFile {
  const file = { path: entry.path, kind: entry.kind, additions: counts.additions, deletions: counts.deletions }
  return entry.oldPath === undefined ? file : { ...file, oldPath: entry.oldPath }
}

function trackedFiles(numstatOutput: string, nameStatusOutput: string): ChangedFile[] {
  const counts = parseNumstatZ(numstatOutput)
  return parseNameStatusZ(nameStatusOutput).map((entry) => toChangedFile(entry, counts.get(entry.path) ?? NO_COUNTS))
}

/**
 * One `status --porcelain=v1 -z --untracked-files=all` walks the untracked tree once: its `??` entries are the same
 * files `ls-files --others --exclude-standard` listed, and every path it prints still differs from HEAD (D60).
 * Skipping that second full walk halved the git work of a Changes scan.
 */
function parseStatusForChanges(output: string): { readonly untracked: string[]; readonly uncommitted: ReadonlySet<string>; readonly conflicted: ReadonlySet<string> } {
  const fields = output.split('\0')
  if (fields[fields.length - 1] === '') fields.pop()
  const untracked: string[] = []
  const uncommitted = new Set<string>()
  const conflicted = new Set<string>()
  for (let i = 0; i < fields.length; i += 1) {
    const entry = fields[i]
    if (entry === undefined || entry.length < 4) continue
    const xy = entry.slice(0, 2)
    const filePath = entry.slice(3)
    uncommitted.add(filePath)
    if (xy === '??') untracked.push(filePath)
    if (UNMERGED_XY.has(xy)) conflicted.add(filePath)
    // A rename or copy is followed by its source path as the next field.
    if (xy[0] === 'R' || xy[0] === 'C' || xy[1] === 'R' || xy[1] === 'C') {
      const source = fields[i + 1]
      if (source !== undefined && source.length > 0) uncommitted.add(source)
      i += 1
    }
  }
  return { untracked, uncommitted, conflicted }
}

/** Untracked files only add lines; when their count is unknown (binary, huge) the deletions are unknown too. */
async function untrackedFile(worktreePath: string, filePath: string): Promise<ChangedFile> {
  const additions = await countUntrackedAdditions(path.join(worktreePath, filePath))
  return { path: filePath, kind: 'untracked', additions, deletions: additions === null ? null : 0 }
}

async function untrackedFiles(worktreePath: string, paths: readonly string[]): Promise<ChangedFile[]> {
  // Bounded: a worktree without a .gitignore can list thousands of untracked files (one lstat + read each).
  return mapLimit(paths, UNTRACKED_READ_CONCURRENCY, (filePath) => untrackedFile(worktreePath, filePath))
}

function compareByPath(a: ChangedFile, b: ChangedFile): number {
  if (a.path === b.path) return 0
  return a.path < b.path ? -1 : 1
}

/** D123 (#8): what the result was compared with, for the Compare picker. */
function compareFields(wt: WorktreeRef): { baseBranch: string; compareRef?: string } {
  return wt.compareRef === undefined ? { baseBranch: wt.baseBranch } : { baseBranch: wt.baseBranch, compareRef: wt.compareRef }
}

function sumOf(files: readonly ChangedFile[], key: 'additions' | 'deletions'): number {
  return files.reduce((total, file) => total + (file[key] ?? 0), 0)
}

/** Sorts, caps the list and totals every file (the totals include files cut by the cap). */
function buildChanges(wt: WorktreeRef, files: readonly ChangedFile[], computedAt: number): WorktreeChanges {
  const sorted = [...files].sort(compareByPath)
  return {
    worktreeId: wt.id,
    ...compareFields(wt),
    files: sorted.slice(0, CHANGES_MAX_FILES),
    truncated: sorted.length > CHANGES_MAX_FILES,
    additions: sumOf(sorted, 'additions'),
    deletions: sumOf(sorted, 'deletions'),
    computedAt
  }
}

async function collectChanges(wt: WorktreeRef, now: () => number, run: GitRun): Promise<WorktreeChanges> {
  if (!(await isDirectory(wt.path))) throw new Error(`Worktree folder not found: ${wt.path}`)
  const base = await diffBase(wt, run)
  const options = { cwd: wt.path }
  const [numstat, nameStatus, status] = await Promise.all([
    run(['diff', '--numstat', '-z', '-M', base], options),
    run(['diff', '--name-status', '-z', '-M', base], options),
    run(['status', '--porcelain=v1', '-z', '--untracked-files=all'], options)
  ])
  // D60: which listed files still differ from HEAD (Commit can take only those), plus the untracked paths.
  const { untracked, uncommitted, conflicted } = parseStatusForChanges(status.stdout)
  const listed = [
    ...trackedFiles(numstat.stdout, nameStatus.stdout),
    ...(await untrackedFiles(wt.path, untracked))
  ]
  // D123 (#9): an unmerged path is always listed (even when it happens to equal the base) and carries `conflict`.
  for (const filePath of conflicted) {
    if (!listed.some((file) => file.path === filePath)) listed.push({ path: filePath, kind: 'modified', additions: null, deletions: null })
  }
  const files = listed.map((file): ChangedFile => {
    const dirty = uncommitted.has(file.path) || (file.oldPath !== undefined && uncommitted.has(file.oldPath))
    const marked = dirty ? { ...file, uncommitted: true } : file
    return conflicted.has(file.path) ? { ...marked, conflict: true } : marked
  })
  const operation = await readConflictOperation(wt.path)
  const built = buildChanges(wt, files, now())
  return operation === null ? built : { ...built, operation }
}

/**
 * Every change of the worktree against its base. Never throws: a failure (folder missing, git missing, unreadable
 * output) comes back as `error` with no files.
 */
export async function readWorktreeChanges(
  wt: WorktreeRef,
  now: () => number,
  run: GitRun = runGit
): Promise<WorktreeChanges> {
  try {
    return await collectChanges(wt, now, run)
  } catch (error) {
    return {
      worktreeId: wt.id,
      ...compareFields(wt),
      files: [],
      truncated: false,
      additions: 0,
      deletions: 0,
      computedAt: now(),
      error: errorMessage(error)
    }
  }
}
