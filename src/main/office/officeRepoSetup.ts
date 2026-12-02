// D120: prepare a new worktree (developer or Tester) from the repo's Office setup: copy the files that are never in git
// and run the setup command once. The I/O is injected, so tests use memory and a fake runner.
import type { OfficeRepoCommands } from '../../shared/officeTypes'

export interface RepoSetupIo {
  exists(p: string): Promise<boolean>
  copyFile(from: string, to: string): Promise<void>
  mkdir(p: string): Promise<void>
  join(...parts: string[]): string
  dirname(p: string): string
  run(command: string, cwd: string, timeoutMs: number): Promise<{ code: number; output: string }>
}

export const SETUP_TIMEOUT_MS = 600_000
/** Only the end of a setup run is worth showing: the error is usually in the last lines. */
const SETUP_TAIL_MAX = 1000

export interface WorktreeSetupResult {
  readonly copied: string[]
  readonly skipped: string[]
  readonly setup?: { readonly code: number; readonly tail: string }
}

/**
 * D120: a copy path is relative, inside the repo (no '..' segment, either slash) and not absolute ('/', '\\', 'C:').
 * An empty path is refused too.
 */
export function safeCopyPath(rel: string): boolean {
  const path = rel.trim()
  if (path.length === 0) return false
  if (path.startsWith('/') || path.startsWith('\\')) return false
  if (/^[A-Za-z]:/.test(path)) return false
  return !path.split(/[\\/]/).some((segment) => segment === '..')
}

function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, SETUP_TAIL_MAX)
}

/**
 * D120: copy the configured files into a fresh worktree and run the setup command there. A file that is unsafe, missing
 * or cannot be copied is skipped (a worktree without .env still works); the setup failure is reported, never thrown.
 */
export async function prepareWorktree(
  input: { readonly repoPath: string; readonly worktreePath: string; readonly commands: OfficeRepoCommands },
  io: RepoSetupIo
): Promise<WorktreeSetupResult> {
  const copied: string[] = []
  const skipped: string[] = []

  for (const rel of input.commands.copyFiles) {
    if (!safeCopyPath(rel)) {
      skipped.push(rel)
      continue
    }
    const from = io.join(input.repoPath, rel)
    const to = io.join(input.worktreePath, rel)
    if (!(await io.exists(from))) {
      skipped.push(rel)
      continue
    }
    try {
      await io.mkdir(io.dirname(to))
      await io.copyFile(from, to)
      copied.push(rel)
    } catch {
      skipped.push(rel)
    }
  }

  const command = input.commands.setup.trim()
  if (command.length === 0) return { copied, skipped }

  let setup: { readonly code: number; readonly tail: string }
  try {
    const result = await io.run(command, input.worktreePath, SETUP_TIMEOUT_MS)
    setup = { code: result.code, tail: result.output.slice(-SETUP_TAIL_MAX) }
  } catch (error) {
    setup = { code: -1, tail: messageOf(error) }
  }
  return { copied, skipped, setup }
}

/** D120: one line for the activity log and the task card; '' when the repo has no copy files and no setup command. */
export function setupNote(result: Awaited<ReturnType<typeof prepareWorktree>>): string {
  const parts: string[] = []
  if (result.copied.length > 0) parts.push(`copied ${result.copied.join(', ')}`)
  if (result.skipped.length > 0) parts.push(`skipped ${result.skipped.join(', ')}`)
  if (result.setup !== undefined) parts.push(`setup exit ${String(result.setup.code)}`)
  return parts.length === 0 ? '' : `Worktree setup: ${parts.join('; ')}`
}
