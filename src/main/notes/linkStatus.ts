// D149: live GitHub / GitLab pull request status for the notes link chips (item 5 of the D148 list). gh / glab are
// optional: a missing or not signed-in CLI becomes { ok: false, reason }, never an error. Each URL is cached for a minute.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isRecord } from '../../shared/guards'
import { prTargetOf, type NoteLinkStatus, type PrChecks, type PrReview, type PrState } from '../../shared/prLink'
import { summarizeCheckRollup, type CheckRollupTone } from '../git/checkRollup'

export const LINK_STATUS_TTL_MS = 60_000
export const LINK_STATUS_TIMEOUT_MS = 15_000
export const LINK_STATUS_CACHE_MAX = 200

export interface ToolResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

export type LinkStatusTool = 'gh' | 'glab'
export type LinkStatusRun = (tool: LinkStatusTool, args: readonly string[], cwd: string) => Promise<ToolResult>

export interface LinkStatusDeps {
  readonly run: LinkStatusRun
  readonly now: () => number
  /** How long a URL's answer is reused (default 60 s; 0 = always ask again, used by the e2e seam). */
  readonly ttlMs?: number
  readonly cacheMax?: number
}

export interface LinkStatusReader {
  read(urls: readonly string[], cwd: string): Promise<NoteLinkStatus[]>
}

function firstLine(text: string): string {
  return text.split(/\r?\n/).map((line) => line.trim()).find((line) => line.length > 0) ?? ''
}

function checksFromTone(tone: CheckRollupTone): PrChecks {
  switch (tone) {
    case 'pass':
      return 'passing'
    case 'fail':
      return 'failing'
    case 'pending':
      return 'pending'
    case 'none':
      return 'none'
  }
}

/** gh pr view --json … → one status. Throws a plain Error for a bad shape. */
export function statusFromGitHubJson(json: unknown, url: string, now: number): NoteLinkStatus {
  if (!isRecord(json)) throw new Error('gh pr view returned no pull request.')
  const raw = typeof json.state === 'string' ? json.state.toUpperCase() : ''
  const state: PrState | undefined =
    raw === 'OPEN' ? (json.isDraft === true ? 'draft' : 'open') : raw === 'MERGED' ? 'merged' : raw === 'CLOSED' ? 'closed' : undefined
  if (state === undefined) throw new Error('gh pr view returned an unknown state.')
  const rollup = json.statusCheckRollup
  if (rollup !== undefined && rollup !== null && !Array.isArray(rollup)) throw new Error('The pull request checks have a bad shape.')
  const summary = summarizeCheckRollup(rollup)
  const reviewRaw = typeof json.reviewDecision === 'string' ? json.reviewDecision.toUpperCase() : ''
  const review: PrReview | undefined =
    reviewRaw === 'APPROVED' ? 'approved' : reviewRaw === 'CHANGES_REQUESTED' ? 'changes' : reviewRaw === 'REVIEW_REQUIRED' ? 'required' : undefined
  return {
    url,
    ok: true,
    state,
    checks: checksFromTone(summary.checks),
    ...(review !== undefined ? { review } : {}),
    ...(summary.failing.length > 0 ? { failing: summary.failing.slice(0, 5) } : {}),
    checkedAt: now
  }
}

/** glab mr view --output json → one status. Throws a plain Error for a bad shape. */
export function statusFromGitLabJson(json: unknown, url: string, now: number): NoteLinkStatus {
  if (!isRecord(json)) throw new Error('glab mr view returned no merge request.')
  const raw = typeof json.state === 'string' ? json.state.toLowerCase() : ''
  const draft = json.draft === true || json.work_in_progress === true
  const state: PrState | undefined =
    raw === 'opened' ? (draft ? 'draft' : 'open') : raw === 'merged' ? 'merged' : raw === 'closed' || raw === 'locked' ? 'closed' : undefined
  if (state === undefined) throw new Error('glab mr view returned an unknown state.')
  const pipeline = isRecord(json.pipeline) ? json.pipeline : isRecord(json.head_pipeline) ? json.head_pipeline : null
  const pstatus = pipeline !== null && typeof pipeline.status === 'string' ? pipeline.status.toLowerCase() : ''
  const checks: PrChecks =
    pstatus === 'success'
      ? 'passing'
      : pstatus === 'failed' || pstatus === 'canceled'
        ? 'failing'
        : ['running', 'pending', 'created', 'preparing', 'scheduled', 'waiting_for_resource'].includes(pstatus)
          ? 'pending'
          : 'none'
  return { url, ok: true, state, checks, checkedAt: now }
}

function unavailable(url: string, reason: string, now: number): NoteLinkStatus {
  return { url, ok: false, reason, checkedAt: now }
}

/** Real runner: execFile, never throws; code -1 = tool missing, -2 = timed out. */
export function createLinkStatusRun(timeoutMs: number = LINK_STATUS_TIMEOUT_MS): LinkStatusRun {
  return (tool, args, cwd) =>
    new Promise<ToolResult>((resolve) => {
      const dir = cwd.length > 0 && existsSync(cwd) ? cwd : homedir()
      execFile(
        tool,
        [...args],
        {
          cwd: dir,
          windowsHide: true,
          timeout: timeoutMs,
          encoding: 'utf8',
          env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1', GLAB_PROMPT_DISABLED: '1' }
        },
        (error, stdout, stderr) => {
          const failure = error as (NodeJS.ErrnoException & { code?: string | number; killed?: boolean }) | null
          if (failure === null) {
            resolve({ code: 0, stdout, stderr })
            return
          }
          const code = typeof failure.code === 'number' ? failure.code : failure.killed === true ? -2 : -1
          resolve({ code, stdout: stdout ?? '', stderr: stderr ?? '' })
        }
      )
    })
}

/** D149 e2e seam: answer gh / glab calls from a JSON file keyed "gh|<url>" / "glab|<url>" ({ code, stdout, stderr }). */
export function e2eLinkStatusRun(file: string): LinkStatusRun {
  return async (tool, args) => {
    try {
      const map: unknown = JSON.parse(await readFile(file, 'utf8'))
      const url = args.find((arg) => /^https?:\/\//i.test(arg)) ?? ''
      const entry = isRecord(map) ? map[`${tool}|${url}`] : undefined
      if (isRecord(entry)) {
        return {
          code: typeof entry.code === 'number' ? entry.code : 0,
          stdout: typeof entry.stdout === 'string' ? entry.stdout : '',
          stderr: typeof entry.stderr === 'string' ? entry.stderr : ''
        }
      }
      return { code: -1, stdout: '', stderr: '' }
    } catch {
      return { code: -1, stdout: '', stderr: '' }
    }
  }
}

/** One cached live-status read per PR / MR URL; non-PR URLs are skipped and failures become { ok: false, reason }. */
export function createLinkStatusReader(deps: LinkStatusDeps): LinkStatusReader {
  const ttl = deps.ttlMs ?? LINK_STATUS_TTL_MS
  const cacheMax = deps.cacheMax ?? LINK_STATUS_CACHE_MAX
  const cache = new Map<string, { readonly at: number; readonly status: NoteLinkStatus }>()

  async function readOne(url: string, cwd: string): Promise<NoteLinkStatus | null> {
    const target = prTargetOf(url)
    if (target === null) return null
    const now = deps.now()
    const hit = cache.get(url)
    if (hit !== undefined && ttl > 0 && now - hit.at < ttl) return hit.status
    const tool: LinkStatusTool = target.provider === 'github' ? 'gh' : 'glab'
    const cli = target.provider === 'github' ? 'GitHub CLI (gh)' : 'GitLab CLI (glab)'
    const args =
      target.provider === 'github'
        ? ['pr', 'view', target.url, '--json', 'url,number,state,isDraft,statusCheckRollup,reviewDecision']
        : ['mr', 'view', target.url, '--output', 'json']
    let status: NoteLinkStatus
    try {
      const result = await deps.run(tool, args, cwd)
      if (result.code === 0) {
        let json: unknown
        try {
          json = JSON.parse(result.stdout)
        } catch {
          throw new Error(`${tool} returned invalid JSON.`)
        }
        status =
          target.provider === 'github'
            ? statusFromGitHubJson(json, url, deps.now())
            : statusFromGitLabJson(json, url, deps.now())
      } else {
        const reason =
          result.code === -1
            ? `${cli} is not installed.`
            : result.code === -2
              ? `${cli} did not answer in time.`
              : firstLine(result.stderr).slice(0, 200) || `${cli} exited with code ${String(result.code)}.`
        status = unavailable(url, reason, deps.now())
      }
    } catch (error) {
      status = unavailable(url, error instanceof Error ? error.message : String(error), deps.now())
    }
    cache.set(url, { at: deps.now(), status })
    if (cache.size > cacheMax) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
    return status
  }

  return {
    async read(urls: readonly string[], cwd: string): Promise<NoteLinkStatus[]> {
      const unique = Array.from(new Set(urls.map((url) => url.trim()).filter((url) => url.length > 0)))
      const results = await Promise.all(unique.map((url) => readOne(url, cwd)))
      return results.filter((result): result is NoteLinkStatus => result !== null)
    }
  }
}
