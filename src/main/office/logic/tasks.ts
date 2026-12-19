// Office mode (D104, D105, D123, D145): the task guards, the PM round and the idle Office sessions.

import type { Session } from '../../../shared/types'
import type { OfficeTaskAction, OfficeTaskIntent } from '../../../shared/officeTypes'
import { OFFICE_TASK_ACTIONS } from '../../../shared/officeTypes'
import type { OfficeTask } from '../officeContract'
import { clipText } from './shared'

/** The IPC guard for a task action: exactly the actions the Office screen offers (D104 adds reopen, release, approve-plan, land). */
export function asTaskAction(raw: unknown): OfficeTaskAction {
  const action = OFFICE_TASK_ACTIONS.find((candidate) => candidate === raw)
  if (action !== undefined) return action
  throw new Error(`Invalid task action: must be one of ${OFFICE_TASK_ACTIONS.map((item) => `"${item}"`).join(', ')}.`)
}

/**
 * D120: a task is only routed straight to the Tester on a clear testing phrase ("test only", "retest",
 * "verify the fix", ...). A lone "test" or "qa" is a build task, because most descriptions mention tests somewhere.
 */
export function guessOfficeTaskIntent(title: string, description: string): OfficeTaskIntent {
  const text = `${title}\n${description}`
  const clearTest =
    /\b(?:test|testing|qa)\s+only\b|\bonly\s+(?:test|testing|qa)\b|\bjust\s+test(?:ing)?\b|\bretest\b|\bregression\s+test(?:ing)?\b|\bverify\s+(?:the\s+)?(?:ticket|fix)\b/i.test(
      text
    )
  return clearTest ? 'test' : 'build'
}

// ---- D123: the PM's 15-minute round and the idle Office sessions ------------------------------------------------

/** D123: how often the PM reads the whole board while any task is open (15 minutes). */
export const PM_ROUND_MS = 15 * 60_000

/** D123: an Office session nobody touched for this long is removed (4 hours), unless it still owns work. */
export const OFFICE_IDLE_REMOVE_MS = 4 * 60 * 60_000

/** D123: a title on a PM-round line stays short enough to read in a 15-minute digest. */
const PM_ROUND_TITLE_MAX = 80

/** D123: a task the board still works on: not finished and not waiting in the backlog. */
export function isOpenOfficeTask(task: Pick<OfficeTask, 'status'>): boolean {
  return task.status !== 'done' && task.status !== 'cancelled' && task.status !== 'backlog'
}

/**
 * D145: backlog sort for auto-start — priority high→low, then oldest `createdAt` (FIFO), id for ties.
 * Matches the Team board's backlog column.
 */
export function backlogAutoStartOrder(
  a: Pick<OfficeTask, 'id' | 'priority' | 'createdAt'>,
  b: Pick<OfficeTask, 'id' | 'priority' | 'createdAt'>
): number {
  return (b.priority ?? 0) - (a.priority ?? 0) || a.createdAt - b.createdAt || a.id.localeCompare(b.id)
}

/**
 * D145: the next backlog task to auto-start when the board has no open (non-backlog) work.
 * Returns undefined when the setting is off, when anything outside the backlog is still unfinished, or when
 * the backlog is empty.
 */
export function nextAutoStartBacklogTask(
  tasks: readonly OfficeTask[],
  autoStartBacklog: boolean
): OfficeTask | undefined {
  if (!autoStartBacklog) return undefined
  if (tasks.some(isOpenOfficeTask)) return undefined
  const backlog = tasks.filter((task) => task.status === 'backlog').sort(backlogAutoStartOrder)
  return backlog[0]
}

/** D145: done/cancelled Office work is eligible for disk cleanup after this long (3 days). */
export const OFFICE_TASK_DISK_TTL_MS = 3 * 24 * 60 * 60_000

/** D145: merge into main or master triggers the same lifecycle cleanup as the TTL. */
export function isDefaultIntegrationBranch(branch: string | undefined): boolean {
  const name = branch?.trim().toLowerCase() ?? ''
  return name === 'main' || name === 'master'
}

/**
 * D145: tasks whose Office sessions/worktrees should be removed from disk — done/cancelled past the TTL, or
 * just merged into main/master (pass those ids in `mergedTaskIds`). Skips tasks with no developer/tester session left.
 */
export function officeTasksDueForLifecycleCleanup(
  tasks: readonly OfficeTask[],
  now: number,
  mergedTaskIds: ReadonlySet<string> = new Set()
): readonly OfficeTask[] {
  return tasks.filter((task) => {
    const hasSession = task.developerSession !== undefined || task.testerSession !== undefined
    if (!hasSession) return false
    if (mergedTaskIds.has(task.id)) return true
    if (task.status !== 'done' && task.status !== 'cancelled') return false
    return now - task.updatedAt >= OFFICE_TASK_DISK_TTL_MS
  })
}

/** D123: one board line: id, title, status, owner, minutes since the last progress and any flag that needs a look. */
function pmRoundTaskLine(task: OfficeTask, now: number): string {
  const since = task.lastStep?.at ?? task.updatedAt
  const idleMinutes = Math.max(0, Math.round((now - since) / 60_000))
  const flags: string[] = []
  if (task.status === 'pending-question') flags.push('waiting for the person')
  if (task.paused !== undefined) flags.push(`paused (${task.paused.reason})`)
  if (task.stuck !== undefined) flags.push(`stuck (${task.stuck.message})`)
  const suffix = flags.length > 0 ? ` [${flags.join('; ')}]` : ''
  return `- ${task.id}: ${clipText(task.title, PM_ROUND_TITLE_MAX)} — ${task.status}, owner ${task.ownerRole ?? 'pm'}, ${String(idleMinutes)}m since last progress${suffix}`
}

/**
 * D123: the ONE prompt the PM gets every 15 minutes while the board has open work: every open task with its owner, how
 * long it has been silent and its flags, plus the PM's instructions (nudge stuck work, leave paused and person-waiting
 * tasks alone, summary in 1-3 lines).
 */
export function pmRoundPrompt(tasks: readonly OfficeTask[], now: number): string {
  const open = tasks.filter(isOpenOfficeTask)
  const lines: string[] = [
    `[Office] PM round (every 15 min): ${String(open.length)} open ${open.length === 1 ? 'task' : 'tasks'} on the board.`,
    ''
  ]
  for (const task of open) lines.push(pmRoundTaskLine(task, now))
  lines.push(
    '',
    'You are the Project Manager. Review every task above like a real PM and find the work that is stuck on any side.',
    'For any task with no progress or stuck on any side, call office_nudge on it (or office_handoff / office_raise_question when a nudge will not help).',
    'Leave tasks that wait for the person and paused tasks alone.',
    'Do not redo the work yourself.',
    'Answer with a 1-3 line summary of what you did.'
  )
  return lines.join('\n')
}

export interface IdleOfficeSessionsInput {
  readonly sessions: readonly Session[]
  readonly tasks: readonly OfficeTask[]
  /** D105's cleanableDevelopers: developers with no unfinished work (and no done-but-unlanded worktree work). */
  readonly cleanableDeveloperIds: readonly string[]
  /** The runtime activity of a session ('working' keeps it); unknown reads as idle. */
  readonly activeOf: (sessionId: string) => string | null | undefined
  readonly now: number
}

/**
 * D123: the Office sessions that may be removed for being idle 4h+. A session goes only when it is an Office session (not
 * Jarvis), is not working, has been silent for the whole window and owns nothing unfinished: a developer must be
 * cleanable, a tester must not test an open task, and an adviser goes only when no non-backlog task is open at all
 * (ensureAdvisor recreates advisers lazily).
 */
export function idleOfficeSessionsToRemove(input: IdleOfficeSessionsInput): readonly string[] {
  const unfinished = input.tasks.filter((task) => task.status !== 'done' && task.status !== 'cancelled')
  const boardHasWork = input.tasks.some(isOpenOfficeTask)
  const idle: string[] = []
  for (const session of input.sessions) {
    if (session.officeRole === undefined || session.role === 'jarvis') continue
    if (input.activeOf(session.id) === 'working') continue
    if (input.now - (session.lastActiveAt ?? session.createdAt) < OFFICE_IDLE_REMOVE_MS) continue
    if (session.officeRole === 'developer') {
      // A developer that never got a task is not in cleanableDevelopers (it skips those), but owns nothing either.
      const neverAssigned = !input.tasks.some((task) => task.developerSession === session.id)
      if (!neverAssigned && !input.cleanableDeveloperIds.includes(session.id)) continue
    } else if (session.officeRole === 'tester') {
      if (unfinished.some((task) => task.testerSession === session.id)) continue
    } else if (boardHasWork) {
      continue
    }
    idle.push(session.id)
  }
  return idle
}
