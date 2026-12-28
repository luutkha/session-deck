// D123 (#18): pure rules of the morning brief dialog, the "show at start" choice and the palette request bus.
import type { MorningBrief } from '../../shared/types'

export const BRIEF_AT_START_KEY = 'sessiondeck.brief.atStart'
/** At start the window waits this long so the sessions' run state has arrived before the brief is read. */
export const BRIEF_START_DELAY_MS = 2500

export function briefHasNews(brief: MorningBrief): boolean {
  return brief.finished.length + brief.stopped.length + brief.needsYou.length + brief.queued.length > 0
}

function span(brief: MorningBrief): string {
  const h = Math.round((brief.until - brief.since) / 3_600_000)
  return h <= 1 ? 'the last hour' : `the last ${String(h)} hours`
}

/**
 * At start the brief opens only for news: a turn that finished or stopped since the last brief, or a session waiting
 * for an answer. Prompts still waiting in a queue are state, not news: they alone do not open it again.
 */
export function briefWorthShowingAtStart(brief: MorningBrief): boolean {
  return brief.finished.length + brief.stopped.length + brief.needsYou.length > 0
}

/** The dialog's line under the title. */
export function briefHeadline(brief: MorningBrief): string {
  if (!briefHasNews(brief)) return `Nothing happened in ${span(brief)}.`
  const parts = [
    brief.needsYou.length > 0 ? `${String(brief.needsYou.length)} need${brief.needsYou.length === 1 ? 's' : ''} you` : null,
    brief.stopped.length > 0 ? `${String(brief.stopped.length)} stopped` : null,
    brief.finished.length > 0 ? `${String(brief.finished.length)} finished work` : null,
    brief.queued.length > 0 ? `${String(brief.queued.length)} with queued prompts` : null
  ].filter((p): p is string => p !== null)
  return `In ${span(brief)}: ${parts.join(', ')}.`
}

export function money(value: number): string {
  return `$${value.toFixed(2)}`
}

export function readBriefAtStart(): boolean {
  try {
    return localStorage.getItem(BRIEF_AT_START_KEY) !== '0'
  } catch {
    return true
  }
}

export function writeBriefAtStart(on: boolean): void {
  try {
    localStorage.setItem(BRIEF_AT_START_KEY, on ? '1' : '0')
  } catch {
    // Blocked storage: the choice lasts for this window only.
  }
}

const listeners = new Set<() => void>()

/** The palette's "Show morning brief". */
export function requestMorningBrief(): void {
  for (const listener of [...listeners]) listener()
}

export function subscribeMorningBrief(listener: () => void): () => void {
  listeners.add(listener)
  return (): void => {
    listeners.delete(listener)
  }
}
