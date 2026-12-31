// OpenCode Go plan-quota fetcher (D140). Follows Orca's opencode-go rate-limit provider: find a credential OpenCode
// itself saved on this machine, then ask the read-only Go usage endpoint for the rolling / weekly / monthly windows.
// Credentials are tried in Orca's order (a Go key first, the Console sign-in last because it is often Zen-only):
//   1. auth.json `opencode-go` api key (OpenCode 1.x /connect)
//   2. opencode.db credential `opencode-go` key (OpenCode 2.x /connect)
//   3. OPENCODE_API_KEY
//   4. opencode.db credential `opencode` (Console sign-in, OpenCode 2.x) with its org id
//   5. opencode.db account + account_state (Console sign-in, OpenCode 1.x) with its org id
// The database is read through `opencode db` (OpenCode's own SQLite, WAL included), so no native dependency.
// A key that is refused or has no Go plan falls through to the next one. Keys stay inside this module: only the
// Authorization header carries them, and no result, error or log ever does.
import { join } from 'node:path'
import { isRecord } from '../../../shared/guards'
import type { UsageWindow } from '../../../shared/types'
import { parseRetryAfterMs } from '../oauthUsage'
import { clampPercent } from '../statusLineParser'
import {
  PROVIDER_HTTP_TIMEOUT_MS,
  type ProviderHttpResponse,
  type ProviderUsageDeps,
  type ProviderUsageFailure,
  type ProviderUsageResult,
  type ProviderWindows
} from './providerUsageTypes'

export const OPENCODE_GO_USAGE_API_URL = 'https://opencode.ai/zen/go/v1/usage'

const GO_INTEGRATION_ID = 'opencode-go'
const CONSOLE_INTEGRATION_ID = 'opencode'
const CONSOLE_HOSTS: ReadonlySet<string> = new Set(['opencode.ai', 'console.opencode.ai'])
const MAX_ERROR_BODY_CHARS = 4_000

/** Fixed SQL only (no user text). Kept free of double quotes: on Windows it is passed through cmd.exe. */
export const CREDENTIAL_SQL =
  "select integration_id, value from credential where integration_id in ('opencode-go', 'opencode') " +
  'order by active desc, time_created desc, id desc'
export const ACCOUNT_SQL =
  'select a.url, a.access_token, a.token_expiry, s.active_org_id from account_state s ' +
  'join account a on a.id = s.active_account_id'

/** One credential to try; orgId scopes a Console sign-in to the org OpenCode itself reads. */
export interface GoCredential {
  readonly key: string
  readonly orgId: string | null
}

function trimmed(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

/** OpenCode keeps its data in $XDG_DATA_HOME/opencode, else ~/.local/share/opencode (Windows too). */
export function opencodeDataDir(deps: Pick<ProviderUsageDeps, 'env' | 'homeDir'>): string {
  const xdg = trimmed(deps.env.XDG_DATA_HOME)
  return xdg !== null ? join(xdg, 'opencode') : join(deps.homeDir, '.local', 'share', 'opencode')
}

/** auth.json `{"opencode-go": {"type": "api", "key": ...}}`; anything else is no key. */
export function goKeyFromAuthFile(raw: string | null): string | null {
  if (raw === null) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) return null
    const entry = parsed[GO_INTEGRATION_ID]
    return isRecord(entry) && entry.type === 'api' ? trimmed(entry.key) : null
  } catch {
    return null
  }
}

function parseValue(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string') return isRecord(raw) ? raw : null
  try {
    const parsed: unknown = JSON.parse(raw)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** The usage URL is fixed on opencode.ai: never send it a token another console minted. */
function isOpencodeConsoleUrl(server: unknown): boolean {
  if (typeof server !== 'string') return false
  try {
    const url = new URL(server)
    return url.protocol === 'https:' && url.port === '' && CONSOLE_HOSTS.has(url.hostname)
  } catch {
    return false
  }
}

/** A stored expiry in ms (or s); 0 / missing means the issuer gave no lifetime. */
function isExpired(expiry: unknown, nowMs: number): boolean {
  const value = typeof expiry === 'string' && expiry.trim() !== '' ? Number(expiry) : expiry
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return false
  const ms = value < 1e11 ? value * 1000 : value
  return ms <= nowMs
}

export interface DatabaseCredentials {
  readonly goKey: string | null
  readonly consoleLogins: readonly GoCredential[]
}

/** Rows of CREDENTIAL_SQL: the first usable `opencode-go` key, and the active `opencode` Console sign-in. */
export function credentialsFromRows(rows: unknown, nowMs: number): DatabaseCredentials {
  let goKey: string | null = null
  let consoleLogin: GoCredential | null = null
  let sawConsole = false
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!isRecord(row)) continue
    const value = parseValue(row.value)
    if (value === null) continue
    if (row.integration_id === GO_INTEGRATION_ID) {
      if (goKey === null && value.type === 'key') goKey = trimmed(value.key)
      continue
    }
    // OpenCode's active connection is the first row in its order; only that one is used.
    if (row.integration_id !== CONSOLE_INTEGRATION_ID || sawConsole) continue
    sawConsole = true
    if (value.type === 'oauth' && isExpired(value.expires, nowMs)) continue
    const metadata = isRecord(value.metadata) ? value.metadata : {}
    if (metadata.server !== undefined && !isOpencodeConsoleUrl(metadata.server)) continue
    const key = value.type === 'oauth' ? trimmed(value.access) : value.type === 'key' ? trimmed(value.key) : null
    if (key !== null) consoleLogin = { key, orgId: trimmed(metadata.orgID) }
  }
  return { goKey, consoleLogins: consoleLogin === null ? [] : [consoleLogin] }
}

/** Rows of ACCOUNT_SQL (OpenCode 1.x Console sign-in): token + active org, only for opencode.ai and while valid. */
export function accountLoginFromRows(rows: unknown, nowMs: number): GoCredential | null {
  const row = Array.isArray(rows) && isRecord(rows[0]) ? rows[0] : null
  if (row === null || !isOpencodeConsoleUrl(row.url) || isExpired(row.token_expiry, nowMs)) return null
  const key = trimmed(row.access_token)
  return key === null ? null : { key, orgId: trimmed(row.active_org_id) }
}

/** Every credential on this machine, best first, without duplicates. Never throws. */
export async function findGoCredentials(deps: ProviderUsageDeps): Promise<readonly GoCredential[]> {
  const now = deps.now()
  const query = deps.opencodeDbQuery
  const [authRaw, credentialRows, accountRows] = await Promise.all([
    deps.readTextFile(join(opencodeDataDir(deps), 'auth.json')).catch(() => null),
    query === undefined ? Promise.resolve(null) : query(CREDENTIAL_SQL).catch(() => null),
    query === undefined ? Promise.resolve(null) : query(ACCOUNT_SQL).catch(() => null)
  ])
  const database = credentialsFromRows(credentialRows, now)
  const envKey = trimmed(deps.env.OPENCODE_API_KEY)
  const ordered: (GoCredential | null)[] = [
    keyOnly(goKeyFromAuthFile(authRaw)),
    keyOnly(database.goKey),
    keyOnly(envKey),
    ...database.consoleLogins,
    accountLoginFromRows(accountRows, now)
  ]
  const seen = new Set<string>()
  const result: GoCredential[] = []
  for (const credential of ordered) {
    if (credential === null) continue
    const id = `${credential.key}\u0000${credential.orgId ?? ''}`
    if (seen.has(id)) continue
    seen.add(id)
    result.push(credential)
  }
  return result
}

function keyOnly(key: string | null): GoCredential | null {
  return key === null ? null : { key, orgId: null }
}

/** ISO date, epoch ms or epoch seconds -> epoch seconds. */
function resetSeconds(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.floor(value >= 1e11 ? value / 1000 : value)
  }
  if (typeof value !== 'string' || value.trim() === '') return null
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000)
}

/** A meter `{status, percent, resetsAt}`. The status is ignored on purpose: "rate-limited" at 100% IS the news. */
function meterToWindow(meter: unknown): UsageWindow | null {
  if (!isRecord(meter)) return null
  const percent = clampPercent(meter.percent)
  return percent === null ? null : { usedPercentage: percent, resetsAt: resetSeconds(meter.resetsAt) }
}

/** GET /zen/go/v1/usage body -> plan windows; null when no window is usable. */
export function parseGoUsage(body: unknown): ProviderWindows | null {
  const usage = isRecord(body) && isRecord(body.usage) ? body.usage : null
  if (usage === null) return null
  const windows: ProviderWindows = {
    fiveHour: meterToWindow(usage.rolling),
    sevenDay: meterToWindow(usage.weekly),
    monthly: meterToWindow(usage.monthly)
  }
  return windows.fiveHour === null && windows.sevenDay === null && windows.monthly === null ? null : windows
}

function errorType(body: string): string | null {
  if (body.length === 0 || body.length > MAX_ERROR_BODY_CHARS) return null
  try {
    const parsed: unknown = JSON.parse(body)
    return isRecord(parsed) && isRecord(parsed.error) && typeof parsed.error.type === 'string' ? parsed.error.type : null
  } catch {
    return null
  }
}

type Attempt = ProviderUsageResult

function failure(reason: ProviderUsageFailure, retryAfterMs?: number): Attempt {
  return retryAfterMs === undefined ? { ok: false, reason } : { ok: false, reason, retryAfterMs }
}

/** Maps one HTTP answer. A 403 for a Console org is "no Go plan there" (OpenCode reads it the same way). */
async function classify(response: ProviderHttpResponse, credential: GoCredential, nowMs: number): Promise<Attempt> {
  if (response.status === 429) {
    const wait = parseRetryAfterMs(response.headers.get('retry-after'), nowMs)
    return wait === null ? failure('rate-limited') : failure('rate-limited', wait)
  }
  if (response.status >= 200 && response.status < 300) {
    const text = await response.text()
    let body: unknown = null
    try {
      body = JSON.parse(text)
    } catch {
      // A sign-in page served with 200 is a refused login, not an outage.
      if ((response.headers.get('content-type') ?? '').includes('text/html')) return failure('unauthorized')
      return failure('unavailable')
    }
    const windows = parseGoUsage(body)
    return windows === null ? failure('unavailable') : { ok: true, windows }
  }
  const type = errorType(await response.text().catch(() => ''))
  if (type === 'EntitlementError' || (credential.orgId !== null && response.status === 403)) return failure('no-plan')
  if (type === 'AuthError' || response.status === 401 || response.status === 403) return failure('unauthorized')
  return failure('unavailable')
}

/**
 * Reads OpenCode's own sign-in and maps GET /zen/go/v1/usage to plan windows. Never throws. A refused key or a key
 * without a Go plan moves on to the next credential; a rate limit or an outage stops at once (no hammering).
 */
export async function fetchOpencodeGoUsage(deps: ProviderUsageDeps): Promise<ProviderUsageResult> {
  try {
    const credentials = await findGoCredentials(deps)
    if (credentials.length === 0) return failure('not-signed-in')
    let verdict: ProviderUsageFailure = 'unauthorized'
    for (const credential of credentials) {
      const headers: Record<string, string> = { Authorization: `Bearer ${credential.key}`, Accept: 'application/json' }
      if (credential.orgId !== null) headers['x-opencode-org-id'] = credential.orgId
      let attempt: Attempt
      try {
        const response = await deps.http(OPENCODE_GO_USAGE_API_URL, { method: 'GET', headers, timeoutMs: PROVIDER_HTTP_TIMEOUT_MS })
        attempt = await classify(response, credential, deps.now())
      } catch {
        // A thrown error may quote the request; never let its text into a result or a log.
        attempt = failure('unavailable')
      }
      if (attempt.ok) return attempt
      if (attempt.reason !== 'unauthorized' && attempt.reason !== 'no-plan') return attempt
      // "No Go plan" is the more useful explanation when some key was valid.
      if (attempt.reason === 'no-plan') verdict = 'no-plan'
    }
    return failure(verdict)
  } catch {
    return failure('unavailable')
  }
}
