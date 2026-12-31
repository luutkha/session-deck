// Office mode (D122): the pure rules of the wiring — the constants every capability shares and the helpers
// that decide a task's scope, its model and its effort. Nothing here touches IO, so the rules stand on their own.

import { execFileSync } from 'node:child_process'
import type { OfficeDeveloperAgent, OfficeEffort, OfficeFlowRoute, OfficeSettingsFile, OfficeTaskSize, OfficeTaskStatus, OfficeWorkflow } from '../../../shared/officeTypes'
import { scopesOverlap } from '../../../shared/officeScope'
import { isRecord } from '../../../shared/guards'
import type { OfficeTask } from '../officeContract'

/** A session change pushes its snapshot at most this often; a busy launch storm must not flood the renderer. */
export const SNAPSHOT_THROTTLE_MS = 300
/** One model answer must arrive well before this; the Jarvis wait tool then gives up with its own message. */
export const ASK_TIMEOUT_SECONDS = 300
/** Mirrors officeConfigFile's repo cap: a 51st repo would be dropped by the next parse, so keep the newest 50 here. */
export const OFFICE_REPOS_MAX = 50
/** D104: the banner shows the recent failures; older ones are noise once the person may have read them. */
export const ERRORS_MAX = 20
/** D123: a board-wide move (a PM round, an idle removal) belongs to no task; this is the activity file it goes to. */
export const OFFICE_BOARD_LOG_ID = 'office'
/** D104: a token shorter than this is hand-edited or broken, so it is replaced like a missing one. */
export const REMOTE_TOKEN_MIN = 32
/** A task in one of these states is owned by its developer, so a nudge goes to the person doing the work. */
export const DEVELOPER_OWNED_STATUSES: readonly OfficeTaskStatus[] = ['assigned', 'in-progress', 'review']
/** D122: a task in one of these is still being worked on, so a moved base must be merged into its branch. */
export const SYNC_BASE_STATUSES: readonly OfficeTaskStatus[] = ['assigned', 'in-progress', 'review']
/** D120: a task still being worked on (a queued developer waits for one of these to finish). */
export const ACTIVE_TASK_STATUSES: readonly OfficeTaskStatus[] = [
  'planning',
  'assigned',
  'in-progress',
  'pending-question',
  'review'
]
/** D120: a review diff is meant to be read by a model; past this it is cut so the file cannot grow without end. */
export const REVIEW_DIFF_MAX = 2 * 1024 * 1024
/** D107: the git calls at a Cursor launch are tiny; a hung git must not hold the session's start. */
export const CURSOR_GIT_TIMEOUT_MS = 10_000

/** Two knowledge builds are for the same folder when the paths differ only in case or a trailing separator. */
export function sameFolder(a: string, b: string): boolean {
  const key = (path: string): string => path.trim().replace(/[\\/]+$/, '').toLowerCase()
  return key(a) === key(b)
}

export function taskRepos(task: OfficeTask): readonly string[] {
  return task.repoIds ?? (task.repoId === undefined ? [] : [task.repoId])
}

/** D122: tasks in several repos collide when they share one; two repo-less tasks share the Office workspace. */
export function sameTaskRepo(first: OfficeTask, second: OfficeTask): boolean {
  const left = taskRepos(first)
  const right = taskRepos(second)
  if (left.length === 0 || right.length === 0) return left.length === right.length
  return left.some((id) => right.includes(id))
}

/**
 * D122: the running tasks that must finish before this scoped task may start. Only the new task needs a declared
 * scope; on the other side an absent scope means unknown files and therefore overlaps everything (officeScope).
 */
export function scopeBlockersFor(task: OfficeTask, tasks: readonly OfficeTask[]): readonly OfficeTask[] {
  if (task.scope === undefined || task.scope.length === 0) return []
  return tasks.filter(
    (other) =>
      other.id !== task.id &&
      other.status !== 'done' &&
      other.status !== 'cancelled' &&
      other.status !== 'backlog' &&
      other.developerSession !== undefined &&
      other.landed === undefined &&
      // A task that is itself waiting is not working yet: two waiting tasks must not block each other forever.
      (other.scopeWait?.length ?? 0) === 0 &&
      sameTaskRepo(task, other) &&
      scopesOverlap(task.scope, other.scope)
  )
}

export function scopeWaitNote(blockers: readonly OfficeTask[]): string {
  return `Waits for ${blockers.map((task) => task.title).join(', ')}: their files overlap.`
}

/** D122: the model and effort one new developer or Tester session gets (absent = its usual launch options). */
export interface OfficeSessionOverride {
  readonly model?: string
  readonly effort?: OfficeEffort
}

/**
 * D122: the launch override for a session created for `task`. A route's develop/test step wins over the size rule: its
 * model/effort is used when the step names it; otherwise a task (or its parent) the PM sized 'S' takes the workflow's
 * small-task model/effort. M and L change nothing.
 */
export function sessionOverrideFor(
  task: { readonly size?: OfficeTaskSize },
  parent: { readonly size?: OfficeTaskSize } | undefined,
  route: OfficeFlowRoute | undefined,
  workflow: Pick<OfficeWorkflow, 'smallTaskModel' | 'smallTaskEffort'>,
  role: 'developer' | 'tester',
  agent: OfficeDeveloperAgent = 'claude'
): OfficeSessionOverride {
  const step = route?.steps.find((candidate) => candidate.kind === (role === 'developer' ? 'develop' : 'test'))
  const small = (task.size ?? parent?.size) === 'S'
  // D122: a step that names a model (even '') makes that choice; only a step without one falls back to the size rule.
  const model =
    step?.model !== undefined
      ? step.model.trim()
      : small && agent === 'claude'
        ? (workflow.smallTaskModel?.trim() ?? '')
        : ''
  const effort = step?.effort !== undefined ? step.effort : small ? workflow.smallTaskEffort : undefined
  return {
    ...(model.length > 0 ? { model } : {}),
    ...(effort !== undefined ? { effort } : {})
  }
}

/** D122: how many times, and how far apart, an ask re-reads an adviser whose first turn had not started yet. */
export const ASK_START_RETRIES = 6
export const ASK_START_RETRY_MS = 5_000

/** D105: how often the Office checks the spend against its caps (the person sees a pause within half a minute). */
export const BUDGET_CHECK_MS = 30_000
/** D122: the answer text an unanswered flow approval leaves when its timeout counts as a yes. */
export const EXPIRED_APPROVAL_ANSWER = 'No answer within the timeout: Office went on.'
/** D120: how often an open pull request's checks and state are read. */
export const PR_POLL_MS = 120_000
/** D120: a push or PR open that hangs must not hold its task; the Changes panel uses the same limit. */
export const PR_GIT_TIMEOUT_MS = 60_000
/** How often the stuck watchdog looks for idle owners. */
export const STUCK_WATCH_MS = 60_000

/** D105: the release notes folder's date, in local time, so it reads like the notes themselves. */
export function localDate(at: number): string {
  const date = new Date(at)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** D107: a Cursor launch is synchronous, so its one git call is too; a failure (no git, no repo) reads as null. */
export function runGitSync(cwd: string, args: readonly string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: CURSOR_GIT_TIMEOUT_MS,
      windowsHide: true
    })
  } catch {
    return null
  }
}

/** D109: the state overview lists every status, in the order the board shows them. */
export const TASK_STATUSES: readonly OfficeTaskStatus[] = [
  'backlog',
  'planning',
  'assigned',
  'in-progress',
  'pending-question',
  'review',
  'done',
  'cancelled'
]

/** D109: Jarvis returns the release notes; a whole month of reports would bury the rest of its answer. */
export const RELEASE_NOTES_TEXT_MAX = 6000

/** D109: settings sections Jarvis merges one level deep instead of replacing whole. */
export const SETTINGS_SECTIONS = ['workflow', 'developer', 'budget', 'remoteAnswers'] as const

/** D109: the role fields setRole takes, with the snake_case spellings models tend to write. */
export const ROLE_FIELDS: Readonly<Record<string, string>> = {
  title: 'title',
  summary: 'summary',
  systemPrompt: 'systemPrompt',
  system_prompt: 'systemPrompt',
  hubFolder: 'hubFolder',
  hub_folder: 'hubFolder',
  mayAsk: 'mayAsk',
  may_ask: 'mayAsk',
  agent: 'agent',
  model: 'model'
}

export function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export function onOff(value: boolean): string {
  return value ? 'on' : 'off'
}

/**
 * D109: one settings patch merged into the current file: a top-level key replaces its value, the workflow, developer,
 * budget and remote answers merge one level (a field left out keeps its value), and templates merge per role (null
 * deletes that role's override). The result is only a candidate: saveSettings validates it like the Setup screen does.
 */
export function mergeSettingsPatch(
  current: OfficeSettingsFile,
  patch: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...current }
  for (const [key, value] of Object.entries(patch)) {
    if (!isRecord(value)) {
      next[key] = value
      continue
    }
    if ((SETTINGS_SECTIONS as readonly string[]).includes(key)) {
      if (key === 'workflow') next.workflow = { ...current.workflow, ...value }
      else if (key === 'developer') next.developer = { ...current.developer, ...value }
      else if (key === 'budget') next.budget = { ...current.budget, ...value }
      else next.remoteAnswers = { ...current.remoteAnswers, ...value }
      continue
    }
    if (key === 'templates') {
      const templates: Record<string, unknown> = { ...current.templates }
      for (const [role, override] of Object.entries(value)) {
        if (override === null) delete templates[role]
        else templates[role] = override
      }
      next.templates = templates
      continue
    }
    next[key] = value
  }
  return next
}

/** D109: the role field names setRole accepts, refusing a typo instead of silently ignoring it. */
export function asRoleFields(fields: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(fields)) {
    const name = ROLE_FIELDS[key]
    if (name === undefined) {
      throw new Error(
        `Unknown role field "${key}": use title, summary, systemPrompt, hubFolder, mayAsk, agent or model.`
      )
    }
    out[name] = value
  }
  return out
}
