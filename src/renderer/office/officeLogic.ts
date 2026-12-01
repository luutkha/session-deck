// Office mode (D101): pure renderer logic for the Office screen. The task board's columns and grouping, the header
// counts, the session state tone, the three form validators and the "ago" labels. No React, no IO: all unit-tested.

import type {
  OfficeAdvisorRole,
  OfficeDeveloperAgent,
  OfficeKnowledgeEntry,
  OfficeQuestion,
  OfficeRepoView,
  OfficeSettingsFile,
  OfficeTaskPauseReason,
  OfficeTaskPaused,
  OfficeTaskPriority,
  OfficeTaskStatus,
  OfficeTaskTemplate,
  OfficeTaskView
} from '../../shared/officeTypes'
import { OFFICE_AGENT_LABELS } from './officeEditorLogic'

/** One board column definition: the task status it holds and its label. */
export interface OfficeTaskColumnDef {
  readonly status: OfficeTaskStatus
  readonly label: string
}

/** A board column with its tasks (groupTasks output). */
export interface OfficeTaskGroup extends OfficeTaskColumnDef {
  readonly tasks: readonly OfficeTaskView[]
}

/**
 * The board, left to right. `cancelled` is deliberately not here: cancelled work is hidden until the user asks for
 * it, so a long board is never cluttered by abandoned tasks. D105: the backlog comes first, because saved work is
 * what the person picks from next.
 */
export const TASK_COLUMNS: readonly OfficeTaskColumnDef[] = [
  { status: 'backlog', label: 'Backlog' },
  { status: 'planning', label: 'Planning' },
  { status: 'assigned', label: 'Assigned' },
  { status: 'in-progress', label: 'In progress' },
  { status: 'pending-question', label: 'Waiting for you' },
  { status: 'review', label: 'Review' },
  { status: 'done', label: 'Done' }
]

/** The extra column groupTasks appends when cancelled tasks are shown. */
const CANCELLED_COLUMN: OfficeTaskColumnDef = { status: 'cancelled', label: 'Cancelled' }

/** Header totals. `active` = anything not done and not cancelled (a pending question still blocks real work). */
export interface OfficeTaskCounts {
  readonly active: number
  readonly waitingForYou: number
  readonly done: number
}

/** The tone a session state dot paints with (the classes live in the component, not here). */
export type OfficeStateTone = 'busy' | 'ok' | 'warn' | 'muted'

/** Newest first; the id breaks ties so the order is stable for equal timestamps. */
function newestFirst(a: OfficeTaskView, b: OfficeTaskView): number {
  return b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)
}

/** D105: the backlog is worked off by priority (high first), newest first within one priority. */
function backlogFirst(a: OfficeTaskView, b: OfficeTaskView): number {
  return (b.priority ?? 0) - (a.priority ?? 0) || newestFirst(a, b)
}

/** The order of one column: the backlog by priority, every other column newest first. */
function columnOrder(status: OfficeTaskStatus): (a: OfficeTaskView, b: OfficeTaskView) => number {
  return status === 'backlog' ? backlogFirst : newestFirst
}

/**
 * Groups tasks into the board columns: every column is present even when empty, tasks are newest first (the backlog
 * by priority first) and cancelled tasks appear in their own trailing column only when `showCancelled` is true. Pure:
 * never mutates input.
 */
export function groupTasks(
  tasks: readonly OfficeTaskView[],
  showCancelled: boolean
): readonly OfficeTaskGroup[] {
  const byStatus = new Map<OfficeTaskStatus, OfficeTaskView[]>()
  for (const task of tasks) {
    const bucket = byStatus.get(task.status)
    if (bucket === undefined) {
      byStatus.set(task.status, [task])
    } else {
      bucket.push(task)
    }
  }

  const columns = TASK_COLUMNS.map(
    (column): OfficeTaskGroup => ({
      status: column.status,
      label: column.label,
      tasks: [...(byStatus.get(column.status) ?? [])].sort(columnOrder(column.status))
    })
  )

  if (!showCancelled) return columns
  return [
    ...columns,
    {
      status: CANCELLED_COLUMN.status,
      label: CANCELLED_COLUMN.label,
      tasks: [...(byStatus.get('cancelled') ?? [])].sort(newestFirst)
    }
  ]
}

/** The numbers above the board. Cancelled tasks count nowhere: they are hidden work, not active or done work. */
export function taskCounts(tasks: readonly OfficeTaskView[]): OfficeTaskCounts {
  let active = 0
  let waitingForYou = 0
  let done = 0
  for (const task of tasks) {
    if (task.status === 'done') {
      done += 1
    } else if (task.status !== 'cancelled') {
      active += 1
      if (task.status === 'pending-question') waitingForYou += 1
    }
  }
  return { active, waitingForYou, done }
}

/** How many questions still wait for the real person (the Question hub badge). */
export function openQuestionCount(questions: readonly OfficeQuestion[]): number {
  return questions.filter((question) => question.status === 'open').length
}

/**
 * Splits the hub into what the person must answer and the archive. Order is preserved: main already sends open
 * questions first, newest first (buildOfficeSnapshot), so sorting here would only risk disagreeing with it.
 */
export function splitQuestions(questions: readonly OfficeQuestion[]): {
  readonly open: readonly OfficeQuestion[]
  readonly answered: readonly OfficeQuestion[]
} {
  return {
    open: questions.filter((question) => question.status === 'open'),
    answered: questions.filter((question) => question.status === 'answered')
  }
}

/**
 * Maps main's state words (officeStateText) to a dot tone: working is busy, a question for the user is a warning,
 * idle is healthy, and a session that is not up (sleeping/closed/stopped) is muted. Unknown text stays muted rather
 * than claiming a state we do not understand.
 */
export function stateTone(state: string): OfficeStateTone {
  switch (state.trim().toLowerCase()) {
    case 'working':
      return 'busy'
    case 'needs input':
      return 'warn'
    case 'idle':
      return 'ok'
    default:
      return 'muted'
  }
}

/**
 * Null when the name is usable. Trims first, so a name of only spaces is rejected; the length limit is checked on the
 * trimmed value because that is what gets sent and shown.
 */
export function validateDeveloperName(name: string): string | null {
  const trimmed = name.trim()
  if (trimmed.length === 0) return 'Enter a developer name.'
  if (trimmed.length > 60) return 'Use 60 characters or fewer.'
  return null
}

/** D107: the badge label of a developer's agent; null for Claude (the default, so no badge). */
export function developerAgentBadgeLabel(agent: OfficeDeveloperAgent | undefined): string | null {
  if (agent === undefined || agent === 'claude') return null
  return OFFICE_AGENT_LABELS[agent]
}

/** Longest accepted path in the settings form (a sanity cap, not a Windows path limit). */
const SETTINGS_PATH_MAX = 500
/** Longest accepted Claude model name. */
const SETTINGS_MODEL_MAX = 80
/** Characters Claude model names use: claude-sonnet-4-5, provider aliases, `[1m]` context tags. */
const MODEL_PATTERN = /^[A-Za-z0-9._:[\]-]+$/

/** D104: the phone page listens on a fixed port; these are the ranges a free port can come from. */
const OFFICE_REMOTE_PORT_MIN = 1024
const OFFICE_REMOTE_PORT_MAX = 65535

/** D105: the most a budget input accepts (a typo cannot turn a cap into a fortune). */
export const OFFICE_BUDGET_MAX_USD = 10000

/** Why a budget field is refused, or null. 0 = off, decimals are allowed (a cap of 2.50 USD is a real choice). */
function budgetProblem(value: number, label: string): string | null {
  if (!Number.isFinite(value) || value < 0 || value > OFFICE_BUDGET_MAX_USD) {
    return `The ${label} must be a number from 0 to ${String(OFFICE_BUDGET_MAX_USD)} USD (0 = none).`
  }
  return null
}

/**
 * Null when the Office settings can be saved. Paths are capped so a pasted log line cannot become a "folder"; the
 * model is optional ('' = Claude's default) and limited to the characters model ids actually use. The model is
 * validated trimmed: surrounding blanks are not a reason to block Save. D105: both budgets stay in 0..10000 USD.
 */
export function validateSettingsForm(form: OfficeSettingsFile): string | null {
  if (form.hubRoot.length > SETTINGS_PATH_MAX) {
    return `The knowledge hub folder must be ${String(SETTINGS_PATH_MAX)} characters or fewer.`
  }
  if (form.questionHubPath.length > SETTINGS_PATH_MAX) {
    return `The question hub file must be ${String(SETTINGS_PATH_MAX)} characters or fewer.`
  }
  const model = form.model.trim()
  if (model.length > SETTINGS_MODEL_MAX) {
    return `The model name must be ${String(SETTINGS_MODEL_MAX)} characters or fewer.`
  }
  if (model.length > 0 && !MODEL_PATTERN.test(model)) {
    return 'The model name may use letters, digits and . _ : [ ] - only.'
  }
  const port = form.remoteAnswers.port
  if (!Number.isInteger(port) || port < OFFICE_REMOTE_PORT_MIN || port > OFFICE_REMOTE_PORT_MAX) {
    return `The phone page port must be a whole number from ${String(OFFICE_REMOTE_PORT_MIN)} to ${String(OFFICE_REMOTE_PORT_MAX)}.`
  }
  const taskBudgetProblem = budgetProblem(form.budget.perTaskUsd, 'budget per task')
  if (taskBudgetProblem !== null) return taskBudgetProblem
  const dayBudgetProblem = budgetProblem(form.budget.perDayUsd, 'budget per day')
  if (dayBudgetProblem !== null) return dayBudgetProblem
  return null
}

/** Longest accepted task title (main caps the IPC payload at the same 120 chars). */
const TASK_TITLE_MAX = 120
/** Longest accepted task description (main caps the IPC payload at the same 8000 chars). */
const TASK_DESCRIPTION_MAX = 8000

/**
 * Null when the "New task" form can be sent. Both fields are measured trimmed: that is what main stores and hands to
 * the Tech Lead, so a title of only blanks is not a task. The limits mirror main's, so a form that looks valid is
 * never rejected after a few seconds of "Sending...".
 */
export function validateTaskForm(title: string, description: string): string | null {
  const trimmedTitle = title.trim()
  const trimmedDescription = description.trim()
  if (trimmedTitle.length === 0) return 'Enter a task title.'
  if (trimmedTitle.length > TASK_TITLE_MAX) {
    return `Keep the title to ${String(TASK_TITLE_MAX)} characters or fewer.`
  }
  if (trimmedDescription.length === 0) return 'Describe what the team should build.'
  if (trimmedDescription.length > TASK_DESCRIPTION_MAX) {
    return `Keep the description to ${String(TASK_DESCRIPTION_MAX)} characters or fewer.`
  }
  return null
}

/** D119: the longest accepted branch, tag or commit name a test-only task may name. */
export const TEST_REF_MAX = 200

/**
 * D119: null when a test-only task's branch/tag/commit may be sent. Empty is fine (the repo's current branch); a real
 * git ref or commit id never holds a space. Measured trimmed, because that is what main stores.
 */
export function validateTestRef(value: string): string | null {
  const trimmed = value.trim()
  if (trimmed.length === 0) return null
  if (/\s/.test(trimmed)) return 'The branch, tag or commit must not contain spaces.'
  if (trimmed.length > TEST_REF_MAX) {
    return `Keep the branch, tag or commit to ${String(TEST_REF_MAX)} characters or fewer.`
  }
  return null
}

/** D119: the turn count from which an adviser's conversation is long enough to suggest starting fresh. */
export const ADVISOR_TURNS_HINT_AT = 40

/** D119: the "start fresh" hint of an adviser, or null while its conversation is still short (or unknown). */
export function advisorTurnsHint(turns: number | undefined): string | null {
  if (turns === undefined || !Number.isFinite(turns) || turns < ADVISOR_TURNS_HINT_AT) return null
  return `Long conversation (${String(Math.floor(turns))} turns): start fresh to save tokens`
}

const TEST_INTENT_PATTERN = /\b(test|testing|qa|regression|verify|retest|uat)\b/i

export interface OfficeIntentDetection {
  readonly intent: 'build' | 'test'
  readonly confidence: 'high' | 'low'
  readonly reason: string
}

/**
 * Infers a likely task intent from title/description keywords so the New task form can suggest a fast path.
 */
export function detectTaskIntent(title: string, description: string): OfficeIntentDetection {
  const text = `${title}\n${description}`
  if (TEST_INTENT_PATTERN.test(text)) {
    return {
      intent: 'test',
      confidence: 'high',
      reason: 'Test-oriented keywords detected (test/qa/regression/verify/retest/uat).'
    }
  }
  return {
    intent: 'build',
    confidence: 'low',
    reason: 'No explicit testing keywords detected.'
  }
}

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

/**
 * A compact age label: "just now" under a minute, "5 min ago", "2 h ago", "3 d ago". A clock skew that puts `then`
 * in the future reads as "just now" rather than a negative age.
 */
export function formatAgo(now: number, then: number): string {
  const diff = now - then
  if (!Number.isFinite(diff) || diff < MINUTE_MS) return 'just now'
  if (diff < HOUR_MS) return `${String(Math.floor(diff / MINUTE_MS))} min ago`
  if (diff < DAY_MS) return `${String(Math.floor(diff / HOUR_MS))} h ago`
  return `${String(Math.floor(diff / DAY_MS))} d ago`
}

/** The actions the task card's right-click menu may offer. A disabled item is still shown so it is discoverable. */
export interface OfficeTaskMenuState {
  readonly canRetry: boolean
  readonly canNudge: boolean
  readonly canReroute: boolean
  readonly canCancel: boolean
  readonly hasReport: boolean
  /** D104: the developer's worktree exists, so its Changes window can open. */
  readonly canViewChanges: boolean
  /** D104: review/done work with a worktree that was not merged yet. */
  readonly canLand: boolean
  /** D104: only a cancelled task goes back to the board. */
  readonly canReopen: boolean
  /** D104: only a task on hold can end its hold without answers. */
  readonly canReleaseHold: boolean
  /** D105: a paused task resumes by sending its last step again. */
  readonly canContinue: boolean
  /** D105: only a backlog task starts. */
  readonly canStart: boolean
  /** D105: the changes can be marked reviewed once there is a worktree and no review yet. */
  readonly canMarkReviewed: boolean
}

/** The workflow switches that decide what the menu may do. */
export interface OfficeTaskMenuOptions {
  /** D105: Merge into base waits until the person marked the changes reviewed. */
  readonly reviewBeforeLand?: boolean
}

/**
 * What the context menu of one task may do. A finished task has nothing to retry, nudge or cancel; a task waiting for
 * the real person is on hold, so retrying its step or nudging its owner would fight the question. A report is always
 * viewable once it exists. Landing needs a worktree, finished work and no merge yet; reopening is for cancelled tasks
 * only and releasing a hold for the tasks on hold. D105: a paused task continues, a backlog task starts, and a review
 * gate holds landing back until the changes were marked reviewed.
 */
export function taskMenuState(
  task: OfficeTaskView,
  options: OfficeTaskMenuOptions = {}
): OfficeTaskMenuState {
  const finished = task.status === 'done' || task.status === 'cancelled'
  const onHold = task.status === 'pending-question'
  const landed = task.landed !== undefined
  const reviewGate = options.reviewBeforeLand === true && task.reviewed === undefined
  return {
    canRetry: task.lastStep !== undefined && !finished && !onHold,
    canNudge: !finished && !onHold,
    canReroute: task.stuck !== undefined && !finished,
    canCancel: !finished,
    hasReport: task.report !== undefined,
    canViewChanges: task.worktreeId !== undefined,
    canLand:
      task.worktreeId !== undefined &&
      (task.status === 'review' || task.status === 'done') &&
      !landed &&
      !reviewGate,
    canReopen: task.status === 'cancelled',
    canReleaseHold: onHold,
    canContinue: task.paused !== undefined && !finished,
    canStart: task.status === 'backlog',
    canMarkReviewed: task.worktreeId !== undefined && task.reviewed === undefined
  }
}

/** The items the card's context menu offers, in display order. Pure, so the enablement is unit-tested once. */
export type OfficeTaskMenuItemId =
  | 'retry'
  | 'nudge'
  | 'reroute'
  | 'open'
  | 'details'
  | 'continue'
  | 'start'
  | 'report'
  | 'changes'
  | 'land'
  | 'reviewed'
  | 'template'
  | 'reopen'
  | 'release'
  | 'cancel'

export interface OfficeTaskMenuItem {
  readonly id: OfficeTaskMenuItemId
  readonly label: string
  readonly enabled: boolean
  /** Rendered in the destructive style (Cancel stays red even when disabled). */
  readonly destructive: boolean
  /** Why the item is disabled, shown as its tooltip (D105: the review gate). */
  readonly hint?: string
}

/** D105: what a disabled Merge into base says while the review gate holds it. */
export const REVIEW_GATE_HINT = 'Mark the changes reviewed first'

/**
 * Builds the whole menu: Retry, Nudge, Open, Report and Cancel, plus D104's Details, View changes, Merge into base
 * (only where it applies), Reopen (cancelled only) and Release hold (on hold only), and D105's Continue (paused only),
 * Start (backlog only), Mark changes reviewed and Save as template. Items that never apply to a task are left out;
 * items that apply but cannot run right now stay visible and disabled.
 */
export function taskMenuItems(
  task: OfficeTaskView,
  ownerSessionId: string | undefined,
  options: OfficeTaskMenuOptions = {}
): readonly OfficeTaskMenuItem[] {
  const state = taskMenuState(task, options)
  const items: OfficeTaskMenuItem[] = [
    {
      id: 'retry',
      label: task.lastStep !== undefined ? `Retry: ${task.lastStep.label}` : 'Retry current step',
      enabled: state.canRetry,
      destructive: false
    },
    { id: 'nudge', label: 'Nudge owner', enabled: state.canNudge, destructive: false },
    { id: 'reroute', label: 'Reroute via PM', enabled: state.canReroute, destructive: false },
    { id: 'open', label: 'Open session', enabled: ownerSessionId !== undefined, destructive: false },
    { id: 'details', label: 'Details', enabled: true, destructive: false }
  ]
  if (task.paused !== undefined) {
    items.push({ id: 'continue', label: 'Continue', enabled: state.canContinue, destructive: false })
  }
  if (task.status === 'backlog') {
    items.push({ id: 'start', label: 'Start task', enabled: state.canStart, destructive: false })
  }
  if (state.hasReport) {
    items.push({ id: 'report', label: 'View report', enabled: true, destructive: false })
  }
  const landHint =
    options.reviewBeforeLand === true && task.reviewed === undefined ? REVIEW_GATE_HINT : undefined
  items.push(
    { id: 'changes', label: 'View changes', enabled: state.canViewChanges, destructive: false },
    {
      id: 'land',
      label: 'Merge into base',
      enabled: state.canLand,
      destructive: false,
      ...(landHint !== undefined ? { hint: landHint } : {})
    },
    {
      id: 'reviewed',
      label: 'Mark changes reviewed',
      enabled: state.canMarkReviewed,
      destructive: false
    }
  )
  items.push({ id: 'template', label: 'Save as template', enabled: true, destructive: false })
  if (state.canReopen) items.push({ id: 'reopen', label: 'Reopen', enabled: true, destructive: false })
  if (state.canReleaseHold) {
    items.push({ id: 'release', label: 'Release hold', enabled: true, destructive: false })
  }
  items.push({ id: 'cancel', label: 'Cancel task', enabled: state.canCancel, destructive: true })
  return items
}

/** D104: what "Merge into base" asks before it touches the branch. */
export function landConfirmText(task: OfficeTaskView, testGateOn: boolean): string {
  const base = `"${task.title}" is merged into its base branch from the developer's worktree. A dirty worktree is refused and a conflict is undone.`
  if (!testGateOn || task.test?.verdict === 'pass') return base
  return `${base} The test gate is on and the Tester has not passed this task.`
}

/** D105: what "Continue" asks before it resumes a paused task. A budget pause spends more, so it says so. */
export function continueConfirmText(task: OfficeTaskView): string {
  const base = `"${task.title}" continues where it stopped: its last step is sent again.`
  if (task.paused?.reason !== 'budget') return base
  return `${base} Continue raises this task's budget by one more per-task budget.`
}

/** D105: the one line a paused task shows. */
export const PAUSE_LABELS: Readonly<Record<OfficeTaskPauseReason, string>> = {
  restart: 'Paused: app restart',
  quota: 'Paused: quota limit',
  budget: 'Paused: budget reached'
}

/** D105: the badge line of a paused task. */
export function pausedLabel(paused: OfficeTaskPaused): string {
  return PAUSE_LABELS[paused.reason]
}

/** D105: what one priority is called in the picker and on the badge. 0 has no badge, so it is not offered here. */
export const PRIORITY_LABELS: Readonly<Record<OfficeTaskPriority, string>> = {
  0: 'None',
  1: 'Low',
  2: 'Normal',
  3: 'High'
}

/** The label of a priority 1..3 (the badge); null for 0 so the card stays small. */
export function priorityLabel(priority: OfficeTaskPriority | undefined): string | null {
  if (priority === undefined || priority === 0) return null
  return PRIORITY_LABELS[priority]
}

/** A Radix Select hands back a string; turn it into the 0..3 the IPC takes without trusting the text. */
export function toPriority(value: string): OfficeTaskPriority {
  if (value === '3') return 3
  if (value === '2') return 2
  if (value === '1') return 1
  return 0
}

/** D105: what "From template" fills into the New task form (the repo only when it still exists). */
export interface OfficeTaskFormValues {
  readonly title: string
  readonly description: string
  readonly repoId: string | null
  readonly priority: OfficeTaskPriority
}

export function applyTemplate(
  template: OfficeTaskTemplate,
  repoIds: readonly string[]
): OfficeTaskFormValues {
  const repoId =
    template.repoId !== undefined && repoIds.includes(template.repoId) ? template.repoId : null
  return {
    title: template.title,
    description: template.description,
    repoId,
    priority: template.priority ?? 0
  }
}

/** D104: the one sentence a released hold shows; the open questions are withdrawn. */
export const RELEASE_HOLD_CONFIRM =
  'The open questions are withdrawn and the Tech Lead decides without your answers.'

/** D104: the longest accepted plan feedback (main caps the IPC payload at the same 4000 chars). */
export const PLAN_FEEDBACK_MAX = 4000

/**
 * Null when "Ask for changes" can send. Measured trimmed, because blanks are not a request the Tech Lead can act on;
 * the limit mirrors main's, so a text that looks valid is never rejected after the click.
 */
export function validatePlanFeedback(text: string): string | null {
  const trimmed = text.trim()
  if (trimmed.length === 0) return 'Say what the Tech Lead should change.'
  if (trimmed.length > PLAN_FEEDBACK_MAX) {
    return `Keep the feedback to ${String(PLAN_FEEDBACK_MAX)} characters or fewer.`
  }
  return null
}

/** The tone a task badge paints with (the classes live in the component, not here). */
export type OfficeTaskBadgeTone = 'muted' | 'amber' | 'done'

export type OfficeTaskBadgeId =
  | 'paused'
  | 'stuck'
  | 'owner'
  | 'blocked'
  | 'blocked-note'
  | 'hold'
  | 'plan'
  | 'stale'
  | 'test-ref'
  | 'reviewed'
  | 'priority'
  | 'needs-merge'
  | 'landed'
  | 'issue'
  | 'cost'

export interface OfficeTaskBadge {
  readonly id: OfficeTaskBadgeId
  readonly label: string
  readonly tone: OfficeTaskBadgeTone
  /** Longer explanation for the tooltip, when the label alone is not enough. */
  readonly title?: string
  /** true: the badge itself runs the release action (with the confirm). */
  readonly actionable?: boolean
  /** D105: an issue badge opens this address through the app's link pipeline. */
  readonly href?: string
}

/** `$1.23`: the money format every cost label uses (one helper so card and drawer never disagree). */
export function formatCost(costUsd: number): string {
  return `$${costUsd.toFixed(2)}`
}

/**
 * D105: the card's cost, with the cap when the task has one: `$1.20 / $5.00`. A cap of 0 (or an unusable one) is no
 * cap, so the card keeps the plain cost.
 */
export function costText(costUsd: number, capUsd: number | undefined): string {
  const cost = formatCost(costUsd)
  if (capUsd === undefined || !Number.isFinite(capUsd) || capUsd <= 0) return cost
  return `${cost} / ${formatCost(capUsd)}`
}

/** D105: the Tasks header's spend line; the day cap is only shown when one is set. */
export function todayCostText(todayUsd: number, perDayUsd: number): string {
  const base = `Today ${formatCost(todayUsd)}`
  return perDayUsd > 0 ? `${base} / ${formatCost(perDayUsd)}` : base
}

/**
 * D104/D105: the extra badge lines a card shows, in reading order: a pause, blocked work, a hold without questions
 * (clickable), a waiting plan, a stale test, the tested ref, the person's review, the priority, a done branch that still
 * needs its merge (clickable), the landing, the issue and the cost. Only fields the task really has produce a badge, so
 * an old task's card stays as small as before.
 */
export function taskBadges(task: OfficeTaskView): readonly OfficeTaskBadge[] {
  const badges: OfficeTaskBadge[] = []
  if (task.paused !== undefined) {
    badges.push({ id: 'paused', label: pausedLabel(task.paused), tone: 'amber' })
  }
  if (task.stuck !== undefined) {
    badges.push({
      id: 'stuck',
      label: `Stuck: ${task.stuck.role} (${String(task.stuck.count)})`,
      tone: 'amber',
      title: task.stuck.message
    })
  }
  if (task.ownerRole !== undefined) {
    badges.push({
      id: 'owner',
      label: `Owner: ${task.ownerRole}`,
      tone: 'muted'
    })
  }
  const blocked = task.blockedBy?.length ?? 0
  if (blocked > 0) {
    badges.push({ id: 'blocked', label: `Blocked by ${String(blocked)}`, tone: 'amber' })
  }
  const blockedNote = [...task.notes].reverse().find((note) => note.trimStart().startsWith('BLOCKED:'))
  if (blockedNote !== undefined && task.stuck === undefined) {
    badges.push({
      id: 'blocked-note',
      label: 'Blocked',
      tone: 'amber',
      title: blockedNote.trim()
    })
  }
  if (task.holdWithoutQuestions === true) {
    badges.push({
      id: 'hold',
      label: 'No open questions: release the hold',
      tone: 'amber',
      actionable: true
    })
  }
  if (task.plan?.status === 'waiting') {
    badges.push({ id: 'plan', label: 'Plan waiting', tone: 'amber' })
  }
  if (task.testStale === true) {
    badges.push({
      id: 'stale',
      label: 'Test again',
      tone: 'amber',
      title: 'Another branch landed in this repo after the Tester passed this task'
    })
  }
  const testRef = task.testRef?.trim()
  if (testRef !== undefined && testRef.length > 0) {
    badges.push({
      id: 'test-ref',
      label: `Test: ${testRef}`,
      tone: 'muted',
      title: 'Branch, tag or commit this task tests'
    })
  }
  if (task.reviewed !== undefined) {
    badges.push({ id: 'reviewed', label: 'Reviewed', tone: 'done' })
  }
  const priority = priorityLabel(task.priority)
  if (priority !== null) {
    badges.push({ id: 'priority', label: priority, tone: task.priority === 3 ? 'amber' : 'muted' })
  }
  if (task.needsMerge === true) {
    badges.push({
      id: 'needs-merge',
      label: 'Needs merge',
      tone: 'amber',
      title: 'The branch was not merged into its base yet',
      actionable: true
    })
  }
  if (task.landed !== undefined) {
    badges.push({ id: 'landed', label: 'Landed', tone: 'done' })
  }
  if (task.issue !== undefined) {
    badges.push({
      id: 'issue',
      label: `#${String(task.issue.number)}`,
      tone: 'muted',
      title: task.issue.url,
      href: task.issue.url
    })
  }
  const cost = task.costUsd
  if (cost !== undefined && Number.isFinite(cost)) {
    badges.push({
      id: 'cost',
      label: costText(cost, task.budgetCapUsd),
      tone: 'muted',
      title: 'Developer turns on this task'
    })
  }
  return badges
}

/** D119: what clicking an actionable badge runs; the card asks for its confirmation first. */
export function badgeAction(id: OfficeTaskBadgeId): 'land' | 'release' | null {
  if (id === 'hold') return 'release'
  if (id === 'needs-merge') return 'land'
  return null
}

/** One line of the details drawer's timeline. Notes have no time, hence the null. */
export interface OfficeTimelineEntry {
  readonly at: number | null
  readonly text: string
}

/**
 * D104: the task's timeline, oldest first. Main already sends events oldest first; sorting is a cheap guard against a
 * hand-edited file. With no events (an older task) the notes are the timeline, in their stored order.
 */
export function taskTimeline(task: OfficeTaskView): readonly OfficeTimelineEntry[] {
  const events = task.events
  if (events !== undefined && events.length > 0) {
    return [...events]
      .sort((a, b) => a.at - b.at)
      .map((event): OfficeTimelineEntry => ({ at: event.at, text: event.text }))
  }
  return task.notes.map((note): OfficeTimelineEntry => ({ at: null, text: note }))
}

/** A local time for a timeline line or an error ("14:05"); empty when the timestamp is unusable. */
export function formatTime(at: number): string {
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

/**
 * The repository the New task form starts with: the first one when any exists. `null` means the Office folder, so the
 * form never guesses a repo for an office that has none.
 */
export function defaultRepoChoice(repos: readonly OfficeRepoView[]): string | null {
  return repos[0]?.id ?? null
}

/** D106: the repos the New task form starts with: the first office repo, exactly as before. */
export function defaultRepoSelection(repos: readonly OfficeRepoView[]): readonly string[] {
  const first = repos[0]
  return first === undefined ? [] : [first.id]
}

/** D106: checks or unchecks one repo; the order of the others is kept (the first checked is the primary). */
export function toggleRepoSelection(
  selected: readonly string[],
  repoId: string
): readonly string[] {
  return selected.includes(repoId)
    ? selected.filter((current) => current !== repoId)
    : [...selected, repoId]
}

/** D106: what the New task form sends for the checked repos. */
export interface OfficeTaskRepoArgs {
  /** The primary repo (the first checked one), or null for the Office folder. */
  readonly repoId: string | null
  /** Every checked repo, primary first. */
  readonly repoIds: readonly string[]
}

/**
 * Maps the checked repos to the submit arguments: the first checked repo is the primary (repoId) and repoIds keeps
 * them in that order. A repo removed from the office in the meantime is dropped and a repeated pick counts once.
 */
export function taskRepoArgs(
  selected: readonly string[],
  repos: readonly OfficeRepoView[]
): OfficeTaskRepoArgs {
  const available = new Set<string>(repos.map((repo) => repo.id))
  const repoIds: string[] = []
  for (const id of selected) {
    if (available.has(id) && !repoIds.includes(id)) repoIds.push(id)
  }
  return { repoId: repoIds[0] ?? null, repoIds }
}

/**
 * D106: the repositories a task spans as one line for its card ("Repos: App, Site"); null when the task has no
 * repoIds, so an older single-repo card looks exactly as before. An unknown id shows as the id itself.
 */
export function taskReposLabel(
  task: OfficeTaskView,
  repoNames: Readonly<Record<string, string>>
): string | null {
  const ids = task.repoIds
  if (ids === undefined || ids.length === 0) return null
  const names = ids.map((id) => {
    const name = repoNames[id]?.trim()
    return name !== undefined && name.length > 0 ? name : id
  })
  return `Repos: ${names.join(', ')}`
}


/** The statuses in which a developer owns the task; every other status is driven by the Tech Lead. */
const DEVELOPER_OWNED_STATUSES: readonly OfficeTaskStatus[] = ['assigned', 'in-progress', 'review']

/**
 * The session a task's menu talks to: its developer while one is responsible, the Tech Lead otherwise. Undefined when
 * the office has no Tech Lead session yet (Open session is then disabled).
 */
export function taskOwnerSession(
  task: OfficeTaskView,
  techLeadSessionId: string | undefined
): string | undefined {
  return DEVELOPER_OWNED_STATUSES.includes(task.status) ? task.developerSession : techLeadSessionId
}

function reportAt(task: OfficeTaskView): number {
  return task.report?.at ?? 0
}

/** Newest report first; the id breaks ties so the order is stable for equal timestamps. */
function newestReportFirst(a: OfficeTaskView, b: OfficeTaskView): number {
  return reportAt(b) - reportAt(a) || a.id.localeCompare(b.id)
}

/** Every task with a completion report, newest first: the Reports inbox. */
export function reportsList(tasks: readonly OfficeTaskView[]): readonly OfficeTaskView[] {
  return tasks.filter((task) => task.report !== undefined).sort(newestReportFirst)
}

/** The user's own tasks with an unread report, newest first (the Reports badge and inbox highlight). */
export function unreadReports(tasks: readonly OfficeTaskView[]): readonly OfficeTaskView[] {
  return reportsList(tasks).filter((task) => task.origin === 'user' && task.report?.read === false)
}

/** The sub-tasks the Tech Lead made for one parent task, in the snapshot's order (newest first). */
export function childTasks(
  tasks: readonly OfficeTaskView[],
  parentId: string
): readonly OfficeTaskView[] {
  return tasks.filter((task) => task.parentId === parentId)
}

/** The tasks the person submitted: everything that is not a sub-task of another task. */
export function topLevelTasks(tasks: readonly OfficeTaskView[]): readonly OfficeTaskView[] {
  return tasks.filter((task) => task.parentId === undefined)
}

/** How two folder paths name the same repo on Windows: case and a trailing separator do not matter. */
function folderKey(folder: string): string {
  return folder.trim().replace(/[\\/]+$/, '').trim().toLowerCase()
}

/**
 * D103: the knowledge build of one office repo, if Jarvis has ever scanned it. Matched the way Windows compares
 * folders, so the record found by a Settings path with another case still shows on the repo's row.
 */
export function knowledgeFor(
  entries: readonly OfficeKnowledgeEntry[],
  folder: string
): OfficeKnowledgeEntry | undefined {
  const wanted = folderKey(folder)
  if (wanted.length === 0) return undefined
  return entries.find((entry) => folderKey(entry.folder) === wanted)
}

/**
 * D103: the advisers consulted for a task, as one line for the card ("Asked: BA, SA"). The role id is upper-cased
 * unless the office has a title for it; the office's own titles read better for custom roles. Null when nobody was
 * asked, so a card with no advice stays as small as before.
 */
export function consultedLabel(
  consulted: readonly OfficeAdvisorRole[] | undefined,
  titles?: Readonly<Record<string, string>>
): string | null {
  if (consulted === undefined || consulted.length === 0) return null
  const labels = consulted.map((role) => {
    const title = titles?.[role]?.trim()
    return title !== undefined && title.length > 0 ? title : role.toUpperCase()
  })
  return `Asked: ${labels.join(', ')}`
}
