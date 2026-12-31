// Office mode (D104, D105, D119, D120, D143): the task card's badges.
// The extra lines a card shows, the money format every cost label uses and the PR badge.
// Pure renderer logic: no React, no IO.

import type { OfficeTaskPr, OfficeTaskView } from '../../../shared/officeTypes'
import { pausedLabel, priorityLabel } from './labels'

/** The tone a task badge paints with (the classes live in the component, not here). */
export type OfficeTaskBadgeTone = 'muted' | 'amber' | 'done' | 'danger'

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
  | 'queued'
  | 'budget-warn'
  | 'review-verdict'
  | 'acceptance'
  | 'pr'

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

/** D120: the CI checks word a PR badge shows ('none' adds nothing: the repo has no checks). */
export function prChecksLabel(checks: OfficeTaskPr['checks']): string | null {
  if (checks === 'pending') return 'checks pending'
  if (checks === 'pass') return 'checks passing'
  if (checks === 'fail') return 'checks failing'
  return null
}

/** D120: the card's PR badge: number, state and checks; failing checks paint it red, a merge paints it green. */
export function prBadge(pr: OfficeTaskPr): OfficeTaskBadge {
  const checks = prChecksLabel(pr.checks)
  const parts = [`PR #${String(pr.number)}`, pr.state]
  if (checks !== null && pr.state === 'open') parts.push(checks)
  const failing = pr.failing?.filter((name) => name.trim().length > 0) ?? []
  return {
    id: 'pr',
    label: parts.join(' · '),
    tone: pr.state === 'merged' ? 'done' : pr.checks === 'fail' ? 'danger' : 'muted',
    title: failing.length > 0 ? `${pr.url} (failing: ${failing.join(', ')})` : pr.url
  }
}

/** D143: "14:05", the clock time of the watchdog's next automatic step (a countdown would go stale between pushes). */
export function clockTime(at: number): string {
  const date = new Date(at)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/**
 * D143: the stuck badge: who it waits on ("needs you" once the ladder reached the person) and, while the watchdog
 * still has a step left, when it tries next. The tooltip keeps the watchdog's own message.
 */
export function stuckBadge(stuck: NonNullable<OfficeTaskView['stuck']>, autoCheckAt: number | undefined): OfficeTaskBadge {
  const who = stuck.message.includes('left for the person') ? 'needs you' : `${stuck.role} (${String(stuck.count)})`
  const next = autoCheckAt !== undefined && Number.isFinite(autoCheckAt) ? ` · next try ${clockTime(autoCheckAt)}` : ''
  return { id: 'stuck', label: `Stuck: ${who}${next}`, tone: 'amber', title: stuck.message }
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
  if (task.queuedDeveloper !== undefined) {
    badges.push({
      id: 'queued',
      label: 'Queued',
      tone: 'muted',
      title: `Waiting for a free developer slot (${task.queuedDeveloper.name})`
    })
  }
  if (task.stuck !== undefined) {
    badges.push(stuckBadge(task.stuck, task.autoCheckAt))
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
  const acceptanceCriteria = task.test?.criteria
  if (acceptanceCriteria !== undefined && acceptanceCriteria.length > 0) {
    const passed = acceptanceCriteria.filter((criterion) => criterion.pass).length
    badges.push({
      id: 'acceptance',
      label: `${String(passed)}/${String(acceptanceCriteria.length)} criteria`,
      tone: passed === acceptanceCriteria.length ? 'done' : 'muted',
      title: 'Acceptance criteria the Tester passed'
    })
  }
  if (task.reviewed !== undefined) {
    badges.push({ id: 'reviewed', label: 'Reviewed', tone: 'done' })
  }
  if (task.review !== undefined) {
    badges.push({
      id: 'review-verdict',
      label: task.review.verdict === 'changes' ? 'Changes requested' : 'Reviewed',
      tone: task.review.verdict === 'changes' ? 'amber' : 'done',
      title: task.review.summary
    })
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
  if (task.pr !== undefined) {
    badges.push(prBadge(task.pr))
  }
  if (task.budgetWarn === true) {
    badges.push({
      id: 'budget-warn',
      label: '80% of budget',
      tone: 'amber',
      title: 'This task reached 80% of its budget cap'
    })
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
