// D151 (Wave 3): the pull request of a worktree's branch and its CI checks, read with `gh pr view <branch>`. Only for
// a GitHub remote with the GitHub CLI signed in; anything else is a reason, never an error dialog.
import { prStatusFromJson } from '../office/officePr'
import { errorMessage, isRecord } from '../../shared/guards'
import type { Id, WorktreePrStatus } from '../../shared/types'
import { GIT_FATAL_EXIT_CODE, type GitRun, runGit } from './gitRunner'
import { type GhRun, runGh } from './pullRequest'
import { parseRemoteUrl } from './remoteHost'

export interface PrStatusDeps {
  readonly ghReady: () => Promise<boolean>
  readonly gh?: GhRun
  readonly run?: GitRun
  readonly now: () => number
}

const NO_PR = /no (open )?pull requests? found/i

function firstLine(text: string): string {
  return text.split(/\r?\n/).map((line) => line.trim()).find((line) => line.length > 0) ?? ''
}

export async function readWorktreePr(wt: { readonly id: Id; readonly path: string }, deps: PrStatusDeps): Promise<WorktreePrStatus> {
  const run = deps.run ?? runGit
  const gh = deps.gh ?? runGh
  const base = { worktreeId: wt.id, checkedAt: deps.now() }
  try {
    const options = { cwd: wt.path, okCodes: [0, 1, GIT_FATAL_EXIT_CODE] }
    const head = (await run(['symbolic-ref', '--quiet', '--short', 'HEAD'], options)).stdout.trim()
    if (head.length === 0) return { ...base, pr: null, reason: 'no-branch' }
    const upstreamRemote = (await run(['for-each-ref', '--format=%(upstream:remotename)', `refs/heads/${head}`], options)).stdout.trim()
    const remotes = (await run(['remote'], options)).stdout.split('\n').map((r) => r.trim()).filter((r) => r.length > 0)
    const remote = upstreamRemote || (remotes.includes('origin') ? 'origin' : remotes.length === 1 ? remotes[0] : '')
    if (remote === undefined || remote.length === 0) return { ...base, pr: null, reason: 'not-github' }
    const url = (await run(['remote', 'get-url', remote], options)).stdout.trim()
    if (parseRemoteUrl(url)?.kind !== 'github') return { ...base, pr: null, reason: 'not-github' }
    if (!(await deps.ghReady())) return { ...base, pr: null, reason: 'no-gh' }
    const result = await gh(['pr', 'view', head, '--json', 'url,number,state,statusCheckRollup,title,isDraft'], wt.path)
    if (result.code !== 0) {
      if (NO_PR.test(result.stderr) || NO_PR.test(result.stdout)) return { ...base, pr: null, reason: 'none' }
      return { ...base, pr: null, reason: 'error', error: firstLine(result.stderr) || 'gh pr view failed' }
    }
    const json: unknown = JSON.parse(result.stdout)
    const pr = prStatusFromJson(json, deps.now())
    const extra = isRecord(json) ? json : {}
    return {
      ...base,
      pr: {
        ...pr,
        ...(typeof extra.title === 'string' && extra.title.length > 0 ? { title: extra.title.slice(0, 300) } : {}),
        ...(extra.isDraft === true ? { draft: true } : {})
      }
    }
  } catch (error) {
    return { ...base, pr: null, reason: 'error', error: errorMessage(error) }
  }
}
