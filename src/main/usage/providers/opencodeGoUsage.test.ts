import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  ACCOUNT_SQL,
  CREDENTIAL_SQL,
  OPENCODE_GO_USAGE_API_URL,
  accountLoginFromRows,
  credentialsFromRows,
  fetchOpencodeGoUsage,
  findGoCredentials,
  goKeyFromAuthFile,
  opencodeDataDir,
  parseGoUsage
} from './opencodeGoUsage'
import { PROVIDER_HTTP_TIMEOUT_MS } from './providerUsageTypes'
import type { ProviderHttpInit, ProviderHttpResponse, ProviderUsageDeps } from './providerUsageTypes'

const NOW_MS = Date.parse('2026-12-12T05:00:00Z')
const HOME = 'C:\\Users\\Test User'
const AUTH_PATH = join(HOME, '.local', 'share', 'opencode', 'auth.json')
// Deliberately fake secrets: nothing the fetcher returns may contain them.
const GO_KEY = 'sk-go-secret-1111'
const DB_GO_KEY = 'sk-go-db-secret-2222'
const ENV_KEY = 'sk-env-secret-3333'
const CONSOLE_TOKEN = 'console-oauth-secret-4444'
const ACCOUNT_TOKEN = 'account-secret-5555'
const SECRETS = [GO_KEY, DB_GO_KEY, ENV_KEY, CONSOLE_TOKEN, ACCOUNT_TOKEN]

/** The real endpoint's answer shape (seen 2026-12-12): monthly at 100% is "rate-limited", not "ok". */
const USAGE_BODY = {
  usage: {
    rolling: { status: 'ok', percent: 0, resetsAt: '2026-12-12T09:30:55.181Z' },
    weekly: { status: 'ok', percent: 56, resetsAt: '2026-12-14T00:00:00.000Z' },
    monthly: { status: 'rate-limited', percent: 100, resetsAt: '2026-12-12T14:07:22.000Z' }
  }
}

function response(status: number, body: unknown, headers: Record<string, string> = {}): ProviderHttpResponse {
  const lookup: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers)) lookup[name.toLowerCase()] = value
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return {
    status,
    headers: { get: (name: string) => lookup[name.toLowerCase()] ?? null },
    json: async () => JSON.parse(text) as unknown,
    text: async () => text
  }
}

interface Options {
  readonly authJson?: string | null
  readonly credentialRows?: unknown
  readonly accountRows?: unknown
  readonly env?: NodeJS.ProcessEnv
  readonly answer?: (init: ProviderHttpInit) => ProviderHttpResponse | Promise<ProviderHttpResponse>
  readonly noDbQuery?: boolean
}

function harness(options: Options = {}): { deps: ProviderUsageDeps; http: ReturnType<typeof vi.fn>; queries: string[] } {
  const queries: string[] = []
  const http = vi.fn<(url: string, init: ProviderHttpInit) => Promise<ProviderHttpResponse>>(async (_url, init) =>
    options.answer ? options.answer(init) : response(200, USAGE_BODY)
  )
  const deps: ProviderUsageDeps = {
    platform: 'win32',
    homeDir: HOME,
    env: options.env ?? {},
    now: () => NOW_MS,
    readTextFile: async (path) => (path === AUTH_PATH ? (options.authJson ?? null) : null),
    readBinaryFile: async () => null,
    http,
    ...(options.noDbQuery === true
      ? {}
      : {
          opencodeDbQuery: async (sql: string): Promise<unknown> => {
            queries.push(sql)
            if (sql === CREDENTIAL_SQL) return options.credentialRows ?? []
            if (sql === ACCOUNT_SQL) return options.accountRows ?? []
            return null
          }
        })
  }
  return { deps, http, queries }
}

const accountRow = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  url: 'https://opencode.ai/console',
  access_token: ACCOUNT_TOKEN,
  token_expiry: NOW_MS + 3_600_000,
  active_org_id: 'org_123',
  ...overrides
})

const bearer = (init: ProviderHttpInit): string | undefined => init.headers?.Authorization

function expectNoSecrets(value: unknown): void {
  const text = JSON.stringify(value)
  for (const secret of SECRETS) expect(text).not.toContain(secret)
}

describe('opencodeDataDir', () => {
  it('uses ~/.local/share/opencode by default and XDG_DATA_HOME when set', () => {
    expect(opencodeDataDir({ env: {}, homeDir: HOME })).toBe(join(HOME, '.local', 'share', 'opencode'))
    expect(opencodeDataDir({ env: { XDG_DATA_HOME: 'D:\\xdg' }, homeDir: HOME })).toBe(join('D:\\xdg', 'opencode'))
    expect(opencodeDataDir({ env: { XDG_DATA_HOME: '  ' }, homeDir: HOME })).toBe(join(HOME, '.local', 'share', 'opencode'))
  })
})

describe('goKeyFromAuthFile', () => {
  it('reads only an api record under opencode-go', () => {
    expect(goKeyFromAuthFile(JSON.stringify({ 'opencode-go': { type: 'api', key: ` ${GO_KEY} ` } }))).toBe(GO_KEY)
    expect(goKeyFromAuthFile(JSON.stringify({ google: { type: 'api', key: 'x' } }))).toBeNull()
    expect(goKeyFromAuthFile(JSON.stringify({ 'opencode-go': { type: 'oauth', access: 'x' } }))).toBeNull()
    expect(goKeyFromAuthFile('not json')).toBeNull()
    expect(goKeyFromAuthFile(null)).toBeNull()
  })
})

describe('credentialsFromRows', () => {
  it('takes the first opencode-go key and the first (active) opencode Console row with its org', () => {
    const rows = [
      { integration_id: 'opencode-go', value: JSON.stringify({ type: 'key', key: DB_GO_KEY }) },
      { integration_id: 'opencode-go', value: JSON.stringify({ type: 'key', key: 'second' }) },
      {
        integration_id: 'opencode',
        value: JSON.stringify({ type: 'oauth', access: CONSOLE_TOKEN, expires: 0, metadata: { orgID: 'org_9', server: 'https://opencode.ai' } })
      },
      { integration_id: 'opencode', value: JSON.stringify({ type: 'key', key: 'inactive' }) }
    ]
    expect(credentialsFromRows(rows, NOW_MS)).toEqual({
      goKey: DB_GO_KEY,
      consoleLogins: [{ key: CONSOLE_TOKEN, orgId: 'org_9' }]
    })
  })

  it('drops an expired Console sign-in and one minted by another server', () => {
    const expired = [{ integration_id: 'opencode', value: JSON.stringify({ type: 'oauth', access: 'a', expires: NOW_MS - 1 }) }]
    const foreign = [{ integration_id: 'opencode', value: JSON.stringify({ type: 'key', key: 'a', metadata: { server: 'https://evil.example' } }) }]
    expect(credentialsFromRows(expired, NOW_MS).consoleLogins).toEqual([])
    expect(credentialsFromRows(foreign, NOW_MS).consoleLogins).toEqual([])
  })

  it('ignores garbage rows', () => {
    expect(credentialsFromRows(null, NOW_MS)).toEqual({ goKey: null, consoleLogins: [] })
    expect(credentialsFromRows([1, null, { integration_id: 'opencode-go', value: '{bad' }], NOW_MS)).toEqual({ goKey: null, consoleLogins: [] })
  })
})

describe('accountLoginFromRows (OpenCode 1.x Console sign-in)', () => {
  it('returns the active token and org for opencode.ai', () => {
    expect(accountLoginFromRows([accountRow()], NOW_MS)).toEqual({ key: ACCOUNT_TOKEN, orgId: 'org_123' })
  })

  it('refuses expired tokens, other hosts, http and missing rows', () => {
    expect(accountLoginFromRows([accountRow({ token_expiry: NOW_MS - 1 })], NOW_MS)).toBeNull()
    expect(accountLoginFromRows([accountRow({ url: 'https://evil.example/console' })], NOW_MS)).toBeNull()
    expect(accountLoginFromRows([accountRow({ url: 'http://opencode.ai/console' })], NOW_MS)).toBeNull()
    expect(accountLoginFromRows([], NOW_MS)).toBeNull()
    expect(accountLoginFromRows(null, NOW_MS)).toBeNull()
  })
})

describe('parseGoUsage', () => {
  it('maps rolling/weekly/monthly and keeps a rate-limited window at 100%', () => {
    expect(parseGoUsage(USAGE_BODY)).toEqual({
      fiveHour: { usedPercentage: 0, resetsAt: Math.floor(Date.parse('2026-12-12T09:30:55.181Z') / 1000) },
      sevenDay: { usedPercentage: 56, resetsAt: Math.floor(Date.parse('2026-12-14T00:00:00.000Z') / 1000) },
      monthly: { usedPercentage: 100, resetsAt: Math.floor(Date.parse('2026-12-12T14:07:22.000Z') / 1000) }
    })
  })

  it('clamps percent, accepts epoch resets and returns null without any usable window', () => {
    expect(parseGoUsage({ usage: { weekly: { percent: 140, resetsAt: 1_800_000_000_000 } } })).toEqual({
      fiveHour: null,
      sevenDay: { usedPercentage: 100, resetsAt: 1_800_000_000 },
      monthly: null
    })
    expect(parseGoUsage({ usage: { rolling: { percent: 'x' } } })).toBeNull()
    expect(parseGoUsage({})).toBeNull()
    expect(parseGoUsage(null)).toBeNull()
  })
})

describe('findGoCredentials', () => {
  it("follows Orca's order: auth.json, db Go key, env, db Console, account; duplicates dropped", async () => {
    const { deps } = harness({
      authJson: JSON.stringify({ 'opencode-go': { type: 'api', key: GO_KEY } }),
      credentialRows: [
        { integration_id: 'opencode-go', value: JSON.stringify({ type: 'key', key: DB_GO_KEY }) },
        { integration_id: 'opencode', value: JSON.stringify({ type: 'key', key: CONSOLE_TOKEN, metadata: { orgID: 'org_c' } }) }
      ],
      accountRows: [accountRow()],
      env: { OPENCODE_API_KEY: GO_KEY }
    })
    expect(await findGoCredentials(deps)).toEqual([
      { key: GO_KEY, orgId: null },
      { key: DB_GO_KEY, orgId: null },
      { key: CONSOLE_TOKEN, orgId: 'org_c' },
      { key: ACCOUNT_TOKEN, orgId: 'org_123' }
    ])
  })

  it('works without the opencode db reader (auth.json and env only)', async () => {
    const { deps } = harness({ noDbQuery: true, env: { OPENCODE_API_KEY: ENV_KEY } })
    expect(await findGoCredentials(deps)).toEqual([{ key: ENV_KEY, orgId: null }])
  })

  it('survives a rejecting reader', async () => {
    const { deps } = harness()
    const broken: ProviderUsageDeps = { ...deps, opencodeDbQuery: async () => Promise.reject(new Error('boom')) }
    expect(await findGoCredentials(broken)).toEqual([])
  })
})

describe('fetchOpencodeGoUsage', () => {
  it('reads the OpenCode 1.x Console sign-in and sends its org id (this machine’s setup)', async () => {
    const { deps, http } = harness({ authJson: JSON.stringify({ google: { type: 'api', key: 'g' } }), accountRows: [accountRow()] })
    const result = await fetchOpencodeGoUsage(deps)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.windows.monthly?.usedPercentage).toBe(100)
    expect(http).toHaveBeenCalledTimes(1)
    expect(http).toHaveBeenCalledWith(OPENCODE_GO_USAGE_API_URL, {
      method: 'GET',
      headers: { Authorization: `Bearer ${ACCOUNT_TOKEN}`, Accept: 'application/json', 'x-opencode-org-id': 'org_123' },
      timeoutMs: PROVIDER_HTTP_TIMEOUT_MS
    })
    expectNoSecrets(result)
  })

  it('is not signed in when nothing is found', async () => {
    const { deps, http } = harness()
    expect(await fetchOpencodeGoUsage(deps)).toEqual({ ok: false, reason: 'not-signed-in' })
    expect(http).not.toHaveBeenCalled()
  })

  it('falls through a refused env key (often a Zen key) to the Console sign-in', async () => {
    const { deps, http } = harness({
      env: { OPENCODE_API_KEY: ENV_KEY },
      accountRows: [accountRow()],
      answer: (init) => (bearer(init) === `Bearer ${ENV_KEY}` ? response(401, { error: { type: 'AuthError' } }) : response(200, USAGE_BODY))
    })
    const result = await fetchOpencodeGoUsage(deps)
    expect(result.ok).toBe(true)
    expect(http).toHaveBeenCalledTimes(2)
  })

  it('reports no-plan when a Console org answers 403 and nothing else works', async () => {
    const { deps } = harness({ accountRows: [accountRow()], answer: () => response(403, 'Forbidden') })
    expect(await fetchOpencodeGoUsage(deps)).toEqual({ ok: false, reason: 'no-plan' })
  })

  it('reports no-plan for an EntitlementError and unauthorized for a bare 401', async () => {
    const entitlement = harness({ env: { OPENCODE_API_KEY: ENV_KEY }, answer: () => response(403, { error: { type: 'EntitlementError' } }) })
    expect(await fetchOpencodeGoUsage(entitlement.deps)).toEqual({ ok: false, reason: 'no-plan' })
    const refused = harness({ env: { OPENCODE_API_KEY: ENV_KEY }, answer: () => response(401, '') })
    expect(await fetchOpencodeGoUsage(refused.deps)).toEqual({ ok: false, reason: 'unauthorized' })
  })

  it('stops at a rate limit (with Retry-After) instead of trying the next key', async () => {
    const { deps, http } = harness({
      env: { OPENCODE_API_KEY: ENV_KEY },
      accountRows: [accountRow()],
      answer: () => response(429, '', { 'Retry-After': '120' })
    })
    expect(await fetchOpencodeGoUsage(deps)).toEqual({ ok: false, reason: 'rate-limited', retryAfterMs: 120_000 })
    expect(http).toHaveBeenCalledTimes(1)
  })

  it('is unavailable on a thrown request, a 500 or an unusable body, and never leaks a key', async () => {
    const thrown = harness({ env: { OPENCODE_API_KEY: ENV_KEY }, answer: () => Promise.reject(new Error(`fail ${ENV_KEY}`)) })
    const thrownResult = await fetchOpencodeGoUsage(thrown.deps)
    expect(thrownResult).toEqual({ ok: false, reason: 'unavailable' })
    expectNoSecrets(thrownResult)
    const server = harness({ env: { OPENCODE_API_KEY: ENV_KEY }, answer: () => response(500, 'oops') })
    expect(await fetchOpencodeGoUsage(server.deps)).toEqual({ ok: false, reason: 'unavailable' })
    const empty = harness({ env: { OPENCODE_API_KEY: ENV_KEY }, answer: () => response(200, { usage: {} }) })
    expect(await fetchOpencodeGoUsage(empty.deps)).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('treats a 200 sign-in page as a refused login', async () => {
    const { deps } = harness({
      env: { OPENCODE_API_KEY: ENV_KEY },
      answer: () => response(200, '<html>sign in</html>', { 'content-type': 'text/html; charset=utf-8' })
    })
    expect(await fetchOpencodeGoUsage(deps)).toEqual({ ok: false, reason: 'unauthorized' })
  })
})

describe('the fixed SQL', () => {
  it('has no characters that cmd.exe would reinterpret', () => {
    for (const sql of [CREDENTIAL_SQL, ACCOUNT_SQL]) expect(sql).not.toMatch(/["\r\n%^&|<>]/)
  })
})
