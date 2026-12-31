// D151 (#18): the morning brief, built from local data only (the timeline, the store and the run state; no model call,
// no tokens): what finished, what stopped (usage limit or the program exited), what needs the person now, queued
// prompts, and the known cost, over a window (since the last brief seen, at most 24 hours; or the last 24 hours).
import type { Id, MorningBrief, RuntimeState, Session, TimelineTurn } from '../../shared/types'

export const BRIEF_MAX_WINDOW_MS = 24 * 60 * 60 * 1000

export interface BriefInput {
  readonly since: number
  readonly until: number
  readonly turns: readonly TimelineTurn[]
  readonly sessions: readonly Session[]
  readonly runtime: ReadonlyMap<Id, RuntimeState>
}

function startOfDay(at: number): number {
  const d = new Date(at)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

export function buildMorningBrief(input: BriefInput): MorningBrief {
  const { since, until } = input
  const open = input.sessions.filter((s) => s.closedAt === undefined && s.role !== 'jarvis')
  const byId = new Map(open.map((s) => [s.id, s]))
  const ended = input.turns.filter((t) => t.endedAt !== null && t.endedAt > since && t.endedAt <= until && byId.has(t.sessionId))
  const finished = new Map<Id, { count: number; lastPrompt: string; lastAt: number }>()
  const stopped = new Map<Id, { why: 'limit' | 'exited'; at: number }>()
  let cost = 0
  for (const turn of ended) {
    if (turn.costUsd !== null) cost += turn.costUsd
    const at = turn.endedAt ?? 0
    if (turn.end === 'finished') {
      const f = finished.get(turn.sessionId) ?? { count: 0, lastPrompt: '', lastAt: 0 }
      f.count += 1
      if (at >= f.lastAt) {
        f.lastAt = at
        f.lastPrompt = turn.prompt
      }
      finished.set(turn.sessionId, f)
    }
    if (turn.end === 'limit' || turn.end === 'exited') stopped.set(turn.sessionId, { why: turn.end, at })
  }
  const today = startOfDay(until)
  let costToday = 0
  for (const t of input.turns) {
    if (t.costUsd !== null && t.startedAt >= today && t.startedAt <= until) costToday += t.costUsd
  }
  const needsYou: { sessionId: Id; name: string; why: 'question' }[] = []
  let sleeping = 0
  for (const session of open) {
    const state = input.runtime.get(session.id)
    if (state?.sleeping === true) sleeping += 1
    if (state?.attention === 'permission' || state?.activity === 'needs-input') {
      needsYou.push({ sessionId: session.id, name: session.name, why: 'question' })
    } else if (state?.run === 'exited' && state.exitCode !== null && state.exitCode !== 0 && !stopped.has(session.id)) {
      stopped.set(session.id, { why: 'exited', at: until })
    }
  }
  const name = (id: Id): string => byId.get(id)?.name ?? id
  return {
    since,
    until,
    finished: [...finished.entries()]
      .sort((a, b) => b[1].lastAt - a[1].lastAt)
      .map(([sessionId, f]) => ({ sessionId, name: name(sessionId), count: f.count, lastPrompt: f.lastPrompt })),
    stopped: [...stopped.entries()]
      .sort((a, b) => b[1].at - a[1].at)
      .map(([sessionId, s]) => ({ sessionId, name: name(sessionId), why: s.why })),
    needsYou,
    queued: open
      .filter((s) => (s.queue ?? []).length > 0)
      .map((s) => ({ sessionId: s.id, name: s.name, count: (s.queue ?? []).length })),
    sleeping,
    costUsd: cost,
    costTodayUsd: costToday
  }
}

export function briefIsEmpty(brief: MorningBrief): boolean {
  return brief.finished.length === 0 && brief.stopped.length === 0 && brief.needsYou.length === 0 && brief.queued.length === 0
}

function hours(ms: number): string {
  const h = Math.round(ms / 3_600_000)
  return h <= 1 ? 'the last hour' : `the last ${String(h)} hours`
}

/** The brief as plain lines (Jarvis's morning_brief tool). */
export function briefText(brief: MorningBrief): string {
  const window = hours(brief.until - brief.since)
  if (briefIsEmpty(brief)) {
    return `Nothing to report for ${window}: no turn finished or stopped, nobody needs the user, no prompt is queued. Cost today $${brief.costTodayUsd.toFixed(2)}.`
  }
  const lines = [`Morning brief, ${window}:`]
  if (brief.needsYou.length > 0) lines.push(`Needs the user now (${String(brief.needsYou.length)}): ${brief.needsYou.map((n) => `"${n.name}"`).join(', ')}`)
  if (brief.stopped.length > 0) {
    lines.push(`Stopped (${String(brief.stopped.length)}): ${brief.stopped.map((s) => `"${s.name}" (${s.why === 'limit' ? 'hit the usage limit' : 'the program exited'})`).join(', ')}`)
  }
  if (brief.finished.length > 0) {
    lines.push(`Finished (${String(brief.finished.length)}): ${brief.finished.map((f) => `"${f.name}" ${String(f.count)} turn(s)${f.lastPrompt ? `, last "${f.lastPrompt.slice(0, 60)}"` : ''}`).join('; ')}`)
  }
  if (brief.queued.length > 0) lines.push(`Queued prompts: ${brief.queued.map((q) => `"${q.name}" ${String(q.count)}`).join(', ')}`)
  if (brief.sleeping > 0) lines.push(`${String(brief.sleeping)} session(s) asleep.`)
  lines.push(`Cost in this window $${brief.costUsd.toFixed(2)}, today $${brief.costTodayUsd.toFixed(2)}.`)
  return lines.join('\n')
}

/** Start of the brief shown at start: the last brief seen, at most 24 hours back. */
export function briefWindow(lastSeenAt: number | null, now: number): number {
  const floor = now - BRIEF_MAX_WINDOW_MS
  return lastSeenAt === null || lastSeenAt < floor || lastSeenAt > now ? floor : lastSeenAt
}
