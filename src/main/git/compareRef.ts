// D151 (#8): compare a worktree with another branch, tag or commit instead of its base. Every value is checked with
// `isCompareRef` (no option, no range) and resolved by git before it is used or saved.
import { isCompareRef, type CompareChoices } from '../../shared/types'
import { GIT_FATAL_EXIT_CODE, type GitRun, runGit } from './gitRunner'

const SHA_PATTERN = /^[0-9a-f]{40}$/
const MAX_BRANCHES = 100
const MAX_TAGS = 30
const MAX_COMMITS = 20

export function compareRefError(ref: string): string {
  return `"${ref}" is not a branch, tag or commit in this repository.`
}

/** The commit a compare ref points at; throws a readable error when git cannot resolve it. */
export async function resolveCompareRef(cwd: string, ref: string, run: GitRun = runGit): Promise<string> {
  if (!isCompareRef(ref)) throw new Error(compareRefError(ref))
  const result = await run(['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`], {
    cwd,
    okCodes: [0, 1, GIT_FATAL_EXIT_CODE]
  })
  const sha = result.stdout.trim()
  if (result.code !== 0 || !SHA_PATTERN.test(sha)) throw new Error(compareRefError(ref))
  return sha
}

function lines(text: string): string[] {
  return text.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
}

/** Branches (local first, then remote-tracking), newest tags and the last commits of HEAD, for the Compare picker. */
export async function readCompareChoices(
  cwd: string,
  baseBranch: string,
  compareRef: string | null,
  run: GitRun = runGit
): Promise<CompareChoices> {
  const options = { cwd, okCodes: [0, 1, GIT_FATAL_EXIT_CODE] }
  const [local, remote, tags, log] = await Promise.all([
    run(['for-each-ref', '--format=%(refname:short)', '--sort=-committerdate', 'refs/heads'], options),
    run(['for-each-ref', '--format=%(refname:short)', '--sort=-committerdate', 'refs/remotes'], options),
    run(['for-each-ref', '--format=%(refname:short)', '--sort=-creatordate', `--count=${String(MAX_TAGS)}`, 'refs/tags'], options),
    run(['log', '-z', `--max-count=${String(MAX_COMMITS)}`, '--format=%H%x00%s', 'HEAD'], options)
  ])
  const branches = [...lines(local.stdout), ...lines(remote.stdout).filter((name) => !name.endsWith('/HEAD') && name.includes('/'))]
    .filter(isCompareRef)
    .slice(0, MAX_BRANCHES)
  const fields = log.stdout.split('\0')
  const commits: { sha: string; subject: string }[] = []
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const sha = (fields[i] ?? '').trim()
    if (SHA_PATTERN.test(sha)) commits.push({ sha, subject: fields[i + 1] ?? '' })
  }
  return { baseBranch, compareRef, branches, tags: lines(tags.stdout).filter(isCompareRef), commits }
}
