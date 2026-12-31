// D151 (#13): tokens per day, per session and per model from the saved Claude Code transcripts (read only). Claude
// writes one line per content block of a reply, each with the same message id and usage: a reply counts once.
// OpenCode reports no tokens in a file SessionDeck reads, so only Claude sessions have token numbers.
import { join } from 'node:path'
import { isRecord } from '../../shared/guards'
import type { Id, TokenCounts, TokenReport } from '../../shared/types'

export const TOKEN_FILE_MAX_BYTES = 50 * 1024 * 1024

export interface UsageEntry extends TokenCounts {
  readonly id: string
  readonly at: number
  readonly model: string
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/** The usage of each assistant reply in one transcript (JSONL), one entry per message id. */
export function parseUsageLines(text: string): readonly UsageEntry[] {
  const byId = new Map<string, UsageEntry>()
  for (const line of text.split('\n')) {
    if (!line.includes('"usage"') || !line.includes('"assistant"')) continue
    let entry: unknown
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    if (!isRecord(entry) || entry.type !== 'assistant' || !isRecord(entry.message)) continue
    const message = entry.message
    const usage = message.usage
    if (!isRecord(usage) || typeof message.id !== 'string') continue
    const at = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN
    if (!Number.isFinite(at)) continue
    byId.set(message.id, {
      id: message.id,
      at,
      model: typeof message.model === 'string' && message.model.length > 0 && message.model !== '<synthetic>' ? message.model : 'unknown',
      input: count(usage.input_tokens),
      output: count(usage.output_tokens),
      cacheRead: count(usage.cache_read_input_tokens),
      cacheWrite: count(usage.cache_creation_input_tokens)
    })
  }
  return [...byId.values()]
}

function startOfDay(at: number): number {
  const d = new Date(at)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

function daysBefore(now: number, days: number): number {
  const d = new Date(startOfDay(now))
  d.setDate(d.getDate() - days)
  return d.getTime()
}

const zero = (): { input: number; output: number; cacheRead: number; cacheWrite: number } => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })

function add(into: { input: number; output: number; cacheRead: number; cacheWrite: number }, e: TokenCounts): void {
  into.input += e.input
  into.output += e.output
  into.cacheRead += e.cacheRead
  into.cacheWrite += e.cacheWrite
}

/** Days oldest first (the last is today), sessions and models by total tokens, all within the last `days` days. */
export function buildTokenReport(entries: ReadonlyMap<Id, readonly UsageEntry[]>, now: number, days: number): Omit<TokenReport, 'skipped'> {
  const starts = Array.from({ length: days }, (_, i) => daysBefore(now, days - 1 - i))
  const from = starts[0] ?? startOfDay(now)
  const dayTotals = new Map(starts.map((s) => [s, zero()]))
  const sessions: { sessionId: Id; input: number; output: number; cacheRead: number; cacheWrite: number }[] = []
  const models = new Map<string, ReturnType<typeof zero>>()
  for (const [sessionId, list] of entries) {
    const total = zero()
    for (const e of list) {
      if (e.at < from || e.at > now + 60_000) continue
      const day = dayTotals.get(startOfDay(e.at))
      if (day !== undefined) add(day, e)
      add(total, e)
      const model = models.get(e.model) ?? zero()
      add(model, e)
      models.set(e.model, model)
    }
    if (total.input + total.output + total.cacheRead + total.cacheWrite > 0) sessions.push({ sessionId, ...total })
  }
  const size = (t: TokenCounts): number => t.input + t.output + t.cacheRead + t.cacheWrite
  return {
    days: starts.map((dayStart) => ({ dayStart, ...(dayTotals.get(dayStart) ?? zero()) })),
    sessions: sessions.sort((a, b) => size(b) - size(a)),
    models: [...models.entries()].map(([model, t]) => ({ model, ...t })).sort((a, b) => size(b) - size(a)),
    computedAt: now
  }
}

export interface TokenUsageDeps {
  readonly configDir: () => string
  readonly readdir: (dir: string) => Promise<readonly string[]>
  readonly stat: (file: string) => Promise<{ readonly size: number; readonly mtimeMs: number } | null>
  readonly readFile: (file: string) => Promise<string>
  readonly now: () => number
}

/** Reads (and caches by size + mtime) the transcripts of the given Claude conversation ids. */
export function createTokenUsage(deps: TokenUsageDeps): { report(sessions: readonly { readonly id: Id; readonly conversationId: string }[], days: number): Promise<TokenReport> } {
  const cache = new Map<string, { size: number; mtimeMs: number; entries: readonly UsageEntry[] }>()
  async function locate(): Promise<Map<string, string>> {
    const found = new Map<string, string>()
    const projects = join(deps.configDir(), 'projects')
    let dirs: readonly string[] = []
    try { dirs = await deps.readdir(projects) } catch { return found }
    for (const dir of dirs) {
      let files: readonly string[] = []
      try { files = await deps.readdir(join(projects, dir)) } catch { continue }
      for (const file of files) if (file.endsWith('.jsonl')) found.set(file.slice(0, -6), join(projects, dir, file))
    }
    return found
  }
  return {
    async report(sessions, days) {
      const paths = await locate()
      const entries = new Map<Id, readonly UsageEntry[]>()
      let skipped = 0
      for (const session of sessions) {
        const file = paths.get(session.conversationId)
        if (file === undefined) continue
        const info = await deps.stat(file)
        if (info === null) continue
        if (info.size > TOKEN_FILE_MAX_BYTES) { skipped += 1; continue }
        const known = cache.get(file)
        let list: readonly UsageEntry[]
        if (known !== undefined && known.size === info.size && known.mtimeMs === info.mtimeMs) list = known.entries
        else {
          list = parseUsageLines(await deps.readFile(file))
          cache.set(file, { size: info.size, mtimeMs: info.mtimeMs, entries: list })
        }
        entries.set(session.id, [...(entries.get(session.id) ?? []), ...list])
      }
      return { ...buildTokenReport(entries, deps.now(), days), skipped }
    }
  }
}
