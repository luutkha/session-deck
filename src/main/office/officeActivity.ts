// D120: per-task activity log (tool calls, prompts, answers, the app's own moves, turns with cost). The file I/O is
// injected, so tests use memory; each task keeps one JSON line per entry in <dir>/<safe task id>.jsonl.
import { isRecord } from '../../shared/guards'
import type { OfficeActivityEntry } from '../../shared/officeTypes'

export const ACTIVITY_MAX = 500
export const ACTIVITY_TEXT_MAX = 2000

export interface ActivityIo {
  readonly dir: string
  join(a: string, b: string): string
  mkdir(p: string): Promise<void>
  /** undefined = missing. */
  readFile(p: string): Promise<string | undefined>
  appendFile(p: string, text: string): Promise<void>
  writeFile(p: string, text: string): Promise<void>
  remove(p: string): Promise<void>
}

export interface ActivityLog {
  append(entry: OfficeActivityEntry): Promise<void>
  list(taskId: string): Promise<readonly OfficeActivityEntry[]>
  remove(taskId: string): Promise<void>
}

const KINDS: readonly OfficeActivityEntry['kind'][] = ['tool', 'prompt', 'answer', 'flow', 'turn']

/** A task id in a file name: only the safe characters survive (ids may hold ':' or '/'). */
function safeId(taskId: string): string {
  return taskId.replace(/[^A-Za-z0-9_-]/g, '_')
}

/** One stored line, or null when any part is broken (a bad line is skipped, never the whole file). */
function parseEntry(raw: unknown): OfficeActivityEntry | null {
  if (!isRecord(raw)) return null
  if (typeof raw.at !== 'number' || !Number.isFinite(raw.at)) return null
  if (typeof raw.taskId !== 'string' || raw.taskId.length === 0) return null
  if (typeof raw.actor !== 'string') return null
  if (typeof raw.kind !== 'string' || !KINDS.includes(raw.kind as OfficeActivityEntry['kind'])) return null
  if (typeof raw.text !== 'string') return null
  if (raw.costUsd !== undefined && raw.costUsd !== null) {
    if (typeof raw.costUsd !== 'number' || !Number.isFinite(raw.costUsd)) return null
  }
  const cost = typeof raw.costUsd === 'number' ? raw.costUsd : undefined
  return {
    at: raw.at,
    taskId: raw.taskId,
    actor: raw.actor,
    kind: raw.kind as OfficeActivityEntry['kind'],
    text: raw.text.slice(0, ACTIVITY_TEXT_MAX),
    ...(cost !== undefined ? { costUsd: cost } : {})
  }
}

/** The readable entries of one task, in file order; other tasks' lines and bad lines are skipped. */
function parseLines(text: string, taskId: string): OfficeActivityEntry[] {
  const entries: OfficeActivityEntry[] = []
  for (const line of text.split('\n')) {
    if (line.trim().length === 0) continue
    let raw: unknown
    try {
      raw = JSON.parse(line)
    } catch {
      continue
    }
    const entry = parseEntry(raw)
    if (entry === null || entry.taskId !== taskId) continue
    entries.push(entry)
  }
  return entries
}

function serialize(entries: readonly OfficeActivityEntry[]): string {
  return entries.map((entry) => `${JSON.stringify(entry)}\n`).join('')
}

/** One normalised entry: the text is clipped so a huge tool output cannot fill the file. */
function normalize(entry: OfficeActivityEntry): OfficeActivityEntry {
  return {
    at: entry.at,
    taskId: entry.taskId,
    actor: entry.actor,
    kind: entry.kind,
    text: entry.text.slice(0, ACTIVITY_TEXT_MAX),
    ...(entry.costUsd !== undefined ? { costUsd: entry.costUsd } : {})
  }
}

export function createActivityLog(io: ActivityIo): ActivityLog {
  // Every operation is chained: a rewrite or a read never sees a half-finished append, and appends never interleave.
  let chain: Promise<unknown> = Promise.resolve()

  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = chain.then(work, work)
    // A failed operation must not block the ones behind it.
    chain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  function pathOf(taskId: string): string {
    return io.join(io.dir, `${safeId(taskId)}.jsonl`)
  }

  return {
    append(entry: OfficeActivityEntry): Promise<void> {
      return enqueue(async () => {
        await io.mkdir(io.dir)
        const path = pathOf(entry.taskId)
        const text = await io.readFile(path)
        const existing = text === undefined ? [] : parseLines(text, entry.taskId)
        const next = [...existing, normalize(entry)]
        // Past the cap the file is rewritten with the newest entries, so it cannot grow without end.
        if (next.length > ACTIVITY_MAX) {
          await io.writeFile(path, serialize(next.slice(-ACTIVITY_MAX)))
        } else {
          await io.appendFile(path, serialize([normalize(entry)]))
        }
      })
    },

    list(taskId: string): Promise<readonly OfficeActivityEntry[]> {
      return enqueue(async () => {
        const text = await io.readFile(pathOf(taskId))
        if (text === undefined) return []
        return parseLines(text, taskId).sort((a, b) => a.at - b.at)
      })
    },

    remove(taskId: string): Promise<void> {
      return enqueue(async () => {
        const path = pathOf(taskId)
        if ((await io.readFile(path)) === undefined) return
        await io.remove(path)
      })
    }
  }
}

/**
 * D120: the activity log with one 'turn' line per timeline turn, all sorted oldest first. Turns carry the cost, so the
 * drawer can show spend next to what the session did.
 */
export function withTurns(
  entries: readonly OfficeActivityEntry[],
  turns: readonly { at: number; costUsd: number; actor: string; taskId: string }[]
): OfficeActivityEntry[] {
  const list: OfficeActivityEntry[] = [...entries]
  for (const turn of turns) {
    list.push({
      at: turn.at,
      taskId: turn.taskId,
      actor: turn.actor,
      kind: 'turn',
      text: `Turn: $${turn.costUsd.toFixed(4)}`,
      costUsd: turn.costUsd
    })
  }
  return list.sort((a, b) => a.at - b.at)
}
