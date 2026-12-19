// The pure helpers every Jarvis tool file shares (D53): how a session's state reads, how a duration reads and the
// small argument checks. They hold no state of their own, so any tool file can use them.
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { AgentKind, RuntimeState, Session, StoreData } from '../../../shared/types'
import { isIdleReminder } from '../../app/activity'
import { cliAgentById } from '../../../shared/cliAgents'
import { clip } from '../toolArgs'
import type { JarvisToolDeps } from './deps'

/** A session counts as ready for typing once it has run this long and its screen has been quiet this long. */
export const READY_MIN_RUN_MS = 3000
export const READY_QUIET_MS = 1200
export const READY_TIMEOUT_MS = 60_000
/** After typing, how long to wait for the session to report that a turn started. */
export const TURN_START_WAIT_MS = 10_000
/** How long a session Jarvis just woke or started may take to be running again. */
export const START_GRACE_MS = 15_000
export const POLL_MS = 250
export const WAIT_DEFAULT_S = 600
export const WAIT_MAX_S = 1800
export const WAIT_POLL_MS = 1000
export const ANSWER_DEFAULT_CHARS = 4000
export const ANSWER_MAX_CHARS = 20_000
export const CHANGES_LIST_DEFAULT = 50
export const UNDO_MAX = 20
export const ACTIVITY_DEFAULT = 10
export const ACTIVITY_MAX = 50
export const NOTES_MAX = 20_000
/** D91: how much of a session's notes list_sessions shows (cut with an ellipsis). */
export const NOTES_PREVIEW_CHARS = 300
export const SESSION_NAME_MAX = 100

/** The keys press_keys can type (the escape sequences of the usual terminals). */
export const KEYS: Readonly<Record<string, string>> = {
  enter: '\r', esc: '\x1b', escape: '\x1b', tab: '\t', 'shift+tab': '\x1b[Z', backspace: '\x7f', space: ' ',
  up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D', 'ctrl+c': '\x03', 'ctrl+d': '\x04'
}

// ---------- describing state

export function agentOf(session: Session): AgentKind {
  return session.agent ?? 'claude'
}

/** One word for where a session is in its life: closed, sleeping, stopped or running (+ what it is doing). */
export function stateText(session: Session, state: RuntimeState | undefined): string {
  if (session.closedAt !== undefined) return 'closed'
  if (state?.sleeping === true) return 'sleeping'
  if (state === undefined || state.run !== 'running') {
    return state?.exitCode !== null && state?.exitCode !== undefined ? `stopped (exit code ${state.exitCode})` : 'stopped'
  }
  switch (state.activity) {
    case 'working': return 'running, working on a turn'
    case 'needs-input':
      if (isIdleReminder(state.activityMessage)) return 'running, idle'
      return `running, WAITING FOR AN ANSWER${state.activityMessage ? `: "${state.activityMessage}"` : ''}`
    case 'finished': return 'running, idle (last turn finished)'
    default: return 'running, idle'
  }
}


export function minutesAgo(now: number, at: number): string {
  const minutes = Math.round((now - at) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`
}

export function sessionLine(data: StoreData, session: Session, deps: JarvisToolDeps): string {
  const state = deps.getRuntime(session.id)
  const parts = [`"${session.name}" (id ${session.id})`, cliAgentById(session.cliAgent)?.label ?? agentOf(session), stateText(session, state)]
  if (state?.attention) parts.push(`needs you: ${state.attention}`)
  const group = data.groups.find((g) => g.id === session.groupId)
  if (group) parts.push(`group "${group.name}"`)
  const status = data.statuses.find((s) => s.id === session.statusId)
  if (status) parts.push(`status "${status.name}"`)
  if (session.worktreeId !== undefined) {
    const worktree = (data.worktrees ?? []).find((w) => w.id === session.worktreeId)
    parts.push(`Code mode worktree "${worktree?.name ?? '?'}"`)
  }
  if (session.model) parts.push(`model ${session.model}`)
  if (session.tags !== undefined && session.tags.length > 0) parts.push(`tags ${session.tags.map((tag) => `"${tag}"`).join(', ')}`)
  if (session.keepAwake) parts.push('keep awake')
  if (session.keepCache === true) parts.push('keep cache')
  if (state?.remoteControl) parts.push('Remote Control on')
  if ((session.queue ?? []).length > 0) parts.push(`${session.queue!.length} queued prompt(s)`)
  const last = deps.timeline(session.id).at(-1)
  if (last !== undefined && last.prompt.length > 0) parts.push(`last prompt ${minutesAgo(deps.now(), last.startedAt)}: "${clip(last.prompt, 80)}"`)
  if (session.notes !== undefined && session.notes.trim().length > 0) parts.push(`notes: "${clip(session.notes.replace(/\s+/g, ' ').trim(), NOTES_PREVIEW_CHARS)}"`)
  if (session.nextStep !== undefined && session.nextStep.trim().length > 0) parts.push(`next step: "${clip(session.nextStep, NOTES_PREVIEW_CHARS)}"`)
  parts.push(`folder ${session.cwd}`)
  return `- ${parts.join(' · ')}`
}

/** "3 h 20 min", "12 min", "now". */
export function durationText(ms: number): string {
  const minutes = Math.round(ms / 60_000)
  if (minutes <= 0) return 'now'
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours} h ${minutes % 60} min`
  return `${Math.round(hours / 24)} days`
}

/** Working on a turn, or still has queued prompts it will get (a running, awake agent session). */
export function isBusy(session: Session, state: RuntimeState | undefined): boolean {
  if (state?.activity === 'working') return true
  const typeable = session.closedAt === undefined && state?.run === 'running' && state.sleeping !== true
  return typeable && (session.queue ?? []).length > 0 && !isAsking(state)
}

/** Really waiting for an answer (a permission or a question), not just Claude's idle reminder. */
export function isAsking(state: RuntimeState | undefined): boolean {
  return state?.activity === 'needs-input' && !isIdleReminder(state.activityMessage)
}

export function resolveFolder(raw: string): string {
  const trimmed = raw.trim()
  const expanded = trimmed === '~' ? homedir() : trimmed.startsWith('~/') || trimmed.startsWith('~\\') ? join(homedir(), trimmed.slice(2)) : trimmed
  if (!isAbsolute(expanded)) throw new Error(`Use a full folder path (like C:\\work\\project), not "${raw}".`)
  if (!existsSync(expanded)) throw new Error(`Folder not found: ${expanded}`)
  return expanded
}



// ---------- typing into a session

/** Open, running and awake. Unlike the prompt queue's canTypeInto, a Shell session counts too (Jarvis may type commands). */
export function isTypeable(session: Session | undefined, state: RuntimeState | undefined): boolean {
  return session !== undefined && session.closedAt === undefined && state?.run === 'running' && state.sleeping !== true
}
