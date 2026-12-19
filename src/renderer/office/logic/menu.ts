// Office mode (D104, D105, D120): the task card's context menu.
// Which actions a task may run, the items the menu offers and the texts its confirmations show.
// Pure renderer logic: no React, no IO.

import type { OfficeTaskView } from '../../../shared/officeTypes'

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
  /** D120: a finished task with a developer worktree, no PR yet and not landed can open one. */
  readonly canOpenPr: boolean
  /** D120: the task already has a PR to open. */
  readonly canViewPr: boolean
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
    canMarkReviewed: task.worktreeId !== undefined && task.reviewed === undefined,
    canOpenPr:
      task.worktreeId !== undefined &&
      (task.status === 'review' || task.status === 'done') &&
      task.pr === undefined &&
      !landed,
    canViewPr: task.pr !== undefined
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
  | 'open-pr'
  | 'view-pr'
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
  // D120: a finished branch can become a PR without landing; an existing PR opens even after a merge.
  if (state.canOpenPr) {
    items.push({ id: 'open-pr', label: 'Open PR', enabled: true, destructive: false })
  }
  if (state.canViewPr) {
    items.push({ id: 'view-pr', label: 'View PR', enabled: true, destructive: false })
  }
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

/** D104: the one sentence a released hold shows; the open questions are withdrawn. */
export const RELEASE_HOLD_CONFIRM =
  'The open questions are withdrawn and the Tech Lead decides without your answers.'
