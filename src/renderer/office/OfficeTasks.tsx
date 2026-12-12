// Office mode (D101): the task board. Columns come from officeLogic.groupTasks (every column present, newest first);
// cancelled tasks are hidden behind a toggle so the board stays readable. D102: every card has a right-click menu
// (retry, nudge, open, report, cancel), an origin chip and a report icon. D103: the card also shows which advisers the
// Tech Lead consulted and the Tester's verdict. D104: badges (blocked, plan waiting, landed, cost, a hold without
// questions), the details drawer, landing and reopening, and the plan approval block. D105: the backlog column with
// Start and a priority picker, Continue for a paused task, the review gate, templates and the day's spend.

import { Fragment, useMemo, useState, type ReactElement } from 'react'
import {
  Bell,
  CheckCheck,
  ExternalLink,
  FileText,
  GitCompare,
  GitMerge,
  GitPullRequest,
  Info,
  ListChecks,
  Play,
  PlayCircle,
  RotateCcw,
  Save,
  Undo2,
  Unlock,
  XCircle,
  type LucideIcon
} from 'lucide-react'
import type {
  OfficeFlowPlan,
  OfficeLandMode,
  OfficeQuestion,
  OfficeRepoView,
  OfficeSessionView,
  OfficeTaskAction,
  OfficeTaskPriority,
  OfficeTaskStatus,
  OfficeTaskView
} from '../../shared/officeTypes'
import { errorMessage } from '../../shared/guards'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { useSharedNow } from '../state/useClock'
import { OfficePlanBlock } from './OfficePlanBlock'
import { OfficeSpendChip } from './OfficeSpendChip'
import { OfficeTaskDrawer } from './OfficeTaskDrawer'
import {
  PRIORITY_LABELS,
  RELEASE_HOLD_CONFIRM,
  badgeAction,
  consultedLabel,
  continueConfirmText,
  dayCapWarningText,
  developerSlotsText,
  formatAgo,
  groupTasks,
  landAllConfirmText,
  landAllGroups,
  landConfirmText,
  restartPausedCount,
  taskBadges,
  taskCounts,
  taskMenuItems,
  taskOwnerSession,
  taskReposLabel,
  toPriority,
  type OfficeLandAllGroup,
  type OfficeTaskBadgeTone,
  type OfficeTaskMenuItemId
} from './officeLogic'

/** Refresh the relative labels on the same 30 s cadence as the rest of the app. */
const NOW_REFRESH_MS = 30_000
/** Longest note excerpt a card shows before "…". */
const NOTE_CLIP = 80
/** The priority choices the backlog card offers, in the order the picker shows them. */
const PRIORITIES: readonly OfficeTaskPriority[] = [0, 1, 2, 3]

/** The status word shown on a card, including the column that is normally hidden. */
const STATUS_LABELS: Readonly<Record<OfficeTaskStatus, string>> = {
  backlog: 'Backlog',
  planning: 'Planning',
  assigned: 'Assigned',
  'in-progress': 'In progress',
  'pending-question': 'Waiting for you',
  review: 'Review',
  done: 'Done',
  cancelled: 'Cancelled'
}

/** The class each badge tone paints with (the same tones the rest of the Office screen uses). */
const BADGE_TONES: Readonly<Record<OfficeTaskBadgeTone, string>> = {
  muted: 'border-border/60 text-muted-foreground/80',
  amber: 'border-[var(--attn-permission)]/50 text-[var(--attn-permission)]',
  done: 'border-[var(--attn-done)]/50 text-[var(--attn-done)]',
  danger: 'border-destructive/50 text-destructive'
}

/** What a badge's click runs: releasing a hold or merging a done branch always asks first. */
const ACTIONABLE_BADGE_TONE = 'cursor-pointer hover:bg-[var(--attn-permission)]/10'

const MENU_ICONS: Readonly<Record<OfficeTaskMenuItemId, LucideIcon>> = {
  retry: RotateCcw,
  nudge: Bell,
  reroute: ListChecks,
  open: ExternalLink,
  report: FileText,
  details: Info,
  continue: Play,
  start: PlayCircle,
  changes: GitCompare,
  land: GitMerge,
  'open-pr': GitPullRequest,
  'view-pr': ExternalLink,
  reviewed: CheckCheck,
  template: Save,
  reopen: Undo2,
  release: Unlock,
  cancel: XCircle
}

/** The confirmation the board shows before it changes a branch, ends a hold or spends more budget. */
type ConfirmAction = 'cancel' | 'land' | 'release' | 'continue' | 'open-pr'

interface TaskConfirm {
  readonly task: OfficeTaskView
  readonly action: ConfirmAction
}

const CONFIRM_TITLES: Readonly<Record<ConfirmAction, string>> = {
  cancel: 'Cancel this task?',
  land: 'Merge into base?',
  release: 'Release the hold?',
  continue: 'Continue this task?',
  'open-pr': 'Open a pull request?'
}

const CONFIRM_LABELS: Readonly<Record<ConfirmAction, string>> = {
  cancel: 'Cancel task',
  land: 'Merge into base',
  release: 'Release hold',
  continue: 'Continue',
  'open-pr': 'Open PR'
}

const KEEP_LABELS: Readonly<Record<ConfirmAction, string>> = {
  cancel: 'Keep task',
  land: 'Keep the branch',
  release: 'Keep the hold',
  continue: 'Keep it paused',
  'open-pr': 'Keep the branch'
}

/** D120: what "Open PR" asks before it pushes the developer's branch. */
const OPEN_PR_CONFIRM = 'Push the branch and open a pull request?'

function clipNote(note: string): string {
  if (note.length <= NOTE_CLIP) return note
  return `${note.slice(0, NOTE_CLIP - 1)}…`
}

interface TaskCardProps {
  readonly task: OfficeTaskView
  readonly now: number
  readonly developerName: string | null
  readonly parentTitle: string | null
  readonly ownerSessionId: string | undefined
  /** D103: adviser role -> title, for the consulted chip (absent = upper-cased role ids). */
  readonly advisorTitles: Readonly<Record<string, string>> | undefined
  /** D106: repo id -> name, for the card's repo line. */
  readonly repoNames: Readonly<Record<string, string>>
  readonly busy: boolean
  /** D105: Merge into base waits for "Mark changes reviewed" while the workflow says so. */
  readonly reviewBeforeLand: boolean
  readonly onTaskAction: (taskId: string, action: OfficeTaskAction) => void
  readonly onSetPriority: (taskId: string, priority: OfficeTaskPriority) => void
  readonly onSaveTemplate: (taskId: string) => void
  readonly onOpenSession: (sessionId: string) => void
  readonly onViewReport: (taskId: string) => void
  readonly onViewChanges: (worktreeId: string) => void
  readonly onOpenDetails: (taskId: string) => void
  readonly onPlanFeedback: (taskId: string, text: string) => Promise<void>
  readonly onAskConfirm: (task: OfficeTaskView, action: ConfirmAction) => void
  /** D120: opens a task file main resolves (the PR page or the brief); never a renderer path. */
  readonly onOpenTaskLink: (taskId: string, kind: 'brief' | 'pr') => void
}

function TaskCard(props: TaskCardProps): ReactElement {
  const {
    task,
    now,
    developerName,
    parentTitle,
    ownerSessionId,
    advisorTitles,
    repoNames,
    busy,
    reviewBeforeLand,
    onTaskAction,
    onSetPriority,
    onSaveTemplate,
    onOpenSession,
    onViewReport,
    onViewChanges,
    onOpenDetails,
    onPlanFeedback,
    onAskConfirm,
    onOpenTaskLink
  } = props
  const note = task.notes.at(-1)?.trim() ?? ''
  const menuItems = taskMenuItems(task, ownerSessionId, { reviewBeforeLand })
  const badges = taskBadges(task)
  const onHold = task.status === 'pending-question'
  const backlog = task.status === 'backlog'
  const reportUnread = task.report !== undefined && !task.report.read
  const consulted = consultedLabel(task.consulted, advisorTitles)
  const reposLabel = taskReposLabel(task, repoNames)
  const planWaiting = task.plan?.status === 'waiting'

  function runMenu(id: OfficeTaskMenuItemId): void {
    switch (id) {
      case 'retry':
        onTaskAction(task.id, 'retry')
        return
      case 'nudge':
        onTaskAction(task.id, 'nudge')
        return
      case 'reroute':
        onTaskAction(task.id, 'reroute')
        return
      case 'open':
        if (ownerSessionId !== undefined) onOpenSession(ownerSessionId)
        return
      case 'report':
        onViewReport(task.id)
        return
      case 'details':
        onOpenDetails(task.id)
        return
      case 'continue':
        onAskConfirm(task, 'continue')
        return
      case 'start':
        onTaskAction(task.id, 'start')
        return
      case 'changes':
        if (task.worktreeId !== undefined) onViewChanges(task.worktreeId)
        return
      case 'land':
        onAskConfirm(task, 'land')
        return
      case 'open-pr':
        onAskConfirm(task, 'open-pr')
        return
      case 'view-pr':
        onOpenTaskLink(task.id, 'pr')
        return
      case 'reviewed':
        onTaskAction(task.id, 'mark-reviewed')
        return
      case 'template':
        onSaveTemplate(task.id)
        return
      case 'reopen':
        onTaskAction(task.id, 'reopen')
        return
      case 'release':
        onAskConfirm(task, 'release')
        return
      case 'cancel':
        onAskConfirm(task, 'cancel')
    }
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <li
          data-office-task={task.id}
          role="button"
          tabIndex={0}
          aria-label={`Task details: ${task.title}`}
          onClick={(): void => onOpenDetails(task.id)}
          onKeyDown={(event): void => {
            if (event.key !== 'Enter' && event.key !== ' ') return
            // Why: the card holds its own buttons; Space on one of them must not also open the drawer.
            if (event.target !== event.currentTarget) return
            event.preventDefault()
            onOpenDetails(task.id)
          }}
          className={cn(
            'flex cursor-pointer flex-col gap-1 rounded-md border bg-background/60 px-2 py-1.5 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
            onHold
              ? 'border-[var(--attn-permission)]/50 bg-[var(--attn-permission)]/5'
              : 'border-border/60'
          )}
        >
          <div className="flex min-w-0 items-start gap-1.5">
            <span className="min-w-0 flex-1 text-[12px] font-medium leading-snug">{task.title}</span>
            <Badge
              variant="outline"
              className="h-4 shrink-0 px-1 text-[9px] font-medium leading-none text-muted-foreground"
            >
              {STATUS_LABELS[task.status]}
            </Badge>
          </div>

          {backlog ? (
            <div
              className="flex items-center gap-1.5"
              // Why: the card opens the drawer on click; its controls must not.
              onClick={(event): void => event.stopPropagation()}
            >
              <Select
                value={String(task.priority ?? 0)}
                onValueChange={(value: string): void => onSetPriority(task.id, toPriority(value))}
                disabled={busy}
              >
                <SelectTrigger
                  size="sm"
                  data-office-task-priority-picker={task.id}
                  aria-label={`Priority of ${task.title}`}
                  className="h-6 w-24 text-[10px]"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {PRIORITIES.map((value) => (
                    <SelectItem key={value} value={String(value)} className="text-xs">
                      {PRIORITY_LABELS[value]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                type="button"
                size="xs"
                data-office-task-start={task.id}
                disabled={busy}
                onClick={(): void => onTaskAction(task.id, 'start')}
              >
                <PlayCircle aria-hidden="true" />
                Start
              </Button>
            </div>
          ) : null}

          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-muted-foreground/80">
            <Badge
              variant="outline"
              className="h-4 shrink-0 px-1 text-[9px] font-medium leading-none text-muted-foreground/80"
            >
              {task.origin === 'user' ? 'You' : 'Sub-task'}
            </Badge>
            {consulted !== null ? (
              <Badge
                variant="outline"
                data-office-task-consulted=""
                className="h-4 shrink-0 px-1 text-[9px] font-medium leading-none text-muted-foreground/80"
                title={task.consulted?.join(', ')}
              >
                {consulted}
              </Badge>
            ) : null}
            {reposLabel !== null ? (
              <span
                data-office-task-repos=""
                className="min-w-0 truncate"
                title={reposLabel}
              >
                {reposLabel}
              </span>
            ) : null}
            {task.test !== undefined ? (
              <Badge
                variant="outline"
                data-office-task-test={task.test.verdict}
                className={cn(
                  'h-4 shrink-0 px-1 text-[9px] font-medium leading-none',
                  task.test.verdict === 'pass'
                    ? 'border-[var(--attn-done)]/50 text-[var(--attn-done)]'
                    : 'border-destructive/50 text-destructive'
                )}
                // The Tester's paragraph is too long for the card; it stays in the tooltip.
                title={task.test.summary}
              >
                {task.test.verdict === 'pass' ? 'Tests pass' : 'Tests fail'}
              </Badge>
            ) : null}
            {badges.map((badge): ReactElement => {
              const classes = cn(
                'h-4 shrink-0 px-1 text-[9px] font-medium leading-none',
                BADGE_TONES[badge.tone]
              )
              const action = badgeAction(badge.id)
              if (action !== null) {
                return (
                  <Badge
                    key={badge.id}
                    asChild
                    variant="outline"
                    data-office-task-badge={badge.id}
                    className={cn(classes, ACTIONABLE_BADGE_TONE)}
                    title={badge.title}
                  >
                    <button
                      type="button"
                      onClick={(event): void => {
                        event.stopPropagation()
                        onAskConfirm(task, action)
                      }}
                    >
                      {badge.label}
                    </button>
                  </Badge>
                )
              }
              const href = badge.href
              if (href !== undefined && ownerSessionId !== undefined) {
                return (
                  <Badge
                    key={badge.id}
                    asChild
                    variant="outline"
                    data-office-task-badge={badge.id}
                    className={cn(classes, 'cursor-pointer hover:bg-accent/40')}
                    title={badge.title}
                  >
                    <a
                      href={href}
                      // Main re-resolves the URL (D12); the owner session is only the context it needs.
                      onClick={(event): void => {
                        event.preventDefault()
                        event.stopPropagation()
                        void window.api.openLink(ownerSessionId, href, false)
                      }}
                    >
                      {badge.label}
                    </a>
                  </Badge>
                )
              }
              return (
                <Badge
                  key={badge.id}
                  variant="outline"
                  data-office-task-badge={badge.id}
                  className={cn(classes, badge.id === 'cost' && 'tabular-nums')}
                  title={badge.title}
                >
                  {badge.label}
                </Badge>
              )
            })}
            {parentTitle !== null ? (
              <span className="min-w-0 truncate" title={`Parent: ${parentTitle}`}>
                parent: {parentTitle}
              </span>
            ) : null}
            {onHold ? (
              <span className="shrink-0 text-[var(--attn-permission)]">On hold</span>
            ) : null}
            {task.report !== undefined ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="relative shrink-0 text-muted-foreground hover:text-foreground"
                aria-label="View report"
                title="View report"
                onClick={(event): void => {
                  event.stopPropagation()
                  onViewReport(task.id)
                }}
              >
                <FileText className="size-3" aria-hidden="true" />
                {reportUnread ? (
                  <span
                    aria-hidden="true"
                    data-office-report-unread=""
                    className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-primary"
                  />
                ) : null}
              </Button>
            ) : null}
            <span className="ml-auto shrink-0 tabular-nums text-muted-foreground/60">
              {formatAgo(now, task.updatedAt)}
            </span>
          </div>

          {task.paused !== undefined ? (
            <div
              className="flex items-center gap-1.5"
              onClick={(event): void => event.stopPropagation()}
            >
              <Button
                type="button"
                variant="outline"
                size="xs"
                data-office-task-continue={task.id}
                disabled={busy}
                onClick={(): void => onAskConfirm(task, 'continue')}
              >
                <Play aria-hidden="true" />
                Continue
              </Button>
            </div>
          ) : null}

          {developerName !== null ? (
            <div className="min-w-0 text-[10px] text-muted-foreground/80">
              <span className="truncate">Dev: {developerName}</span>
            </div>
          ) : null}

          {note.length > 0 ? (
            <p className="truncate text-[10px] text-muted-foreground/60" title={note}>
              {clipNote(note)}
            </p>
          ) : null}

          {planWaiting ? (
            <div
              className="rounded-md border border-[var(--attn-permission)]/40 bg-background/40 p-1.5"
              onClick={(event): void => event.stopPropagation()}
            >
              <OfficePlanBlock
                task={task}
                busy={busy}
                compact
                onApprove={(): void => onTaskAction(task.id, 'approve-plan')}
                onFeedback={(text): Promise<void> => onPlanFeedback(task.id, text)}
              />
            </div>
          ) : null}
        </li>
      </ContextMenuTrigger>

      <ContextMenuContent>
        {menuItems.map((item): ReactElement => {
          const Icon = MENU_ICONS[item.id]
          return (
            <Fragment key={item.id}>
              {item.id === 'changes' || item.id === 'template' || item.id === 'cancel' ? (
                <ContextMenuSeparator />
              ) : null}
              <ContextMenuItem
                data-office-task-menu={item.id}
                disabled={!item.enabled}
                variant={item.destructive ? 'destructive' : 'default'}
                title={item.hint}
                onSelect={(): void => runMenu(item.id)}
              >
                <Icon aria-hidden="true" />
                {item.label}
                {/* A disabled Radix item takes no hover, so the reason stays visible as text. */}
                {item.hint !== undefined ? (
                  <span className="ml-auto pl-2 text-[10px] text-muted-foreground">{item.hint}</span>
                ) : null}
              </ContextMenuItem>
            </Fragment>
          )
        })}
      </ContextMenuContent>
    </ContextMenu>
  )
}

export interface OfficeTasksProps {
  readonly tasks: readonly OfficeTaskView[]
  readonly developers: readonly OfficeSessionView[]
  readonly questions: readonly OfficeQuestion[]
  /** D106: the office repos, so a task that spans several shows their names. */
  readonly repos: readonly OfficeRepoView[]
  readonly onTaskAction: (taskId: string, action: OfficeTaskAction) => void
  /** D105: the backlog card's priority picker. */
  readonly onSetPriority: (taskId: string, priority: OfficeTaskPriority) => void
  /** D105: "Save as template" in the card's menu. */
  readonly onSaveTemplate: (taskId: string) => void
  readonly onOpenSession: (sessionId: string) => void
  readonly onViewReport: (taskId: string) => void
  readonly onViewChanges: (worktreeId: string) => void
  readonly onPlanFeedback: (taskId: string, text: string) => Promise<void>
  readonly busy: boolean
  readonly techLeadSessionId?: string
  /** D103: adviser role -> title for the consulted chip (absent = upper-cased role ids). */
  readonly advisorTitles?: Readonly<Record<string, string>>
  /** D121: the office's flow, so the drawer can name the route and step a task follows. */
  readonly flowPlan?: OfficeFlowPlan
  /** D104: the test gate is on, so the land confirm warns about a test that did not pass. */
  readonly testGateOn: boolean
  /** D105: the workflow asks the person to review the changes before they merge. */
  readonly reviewBeforeLand: boolean
  /** D105: developer spend today (local day), USD. */
  readonly todayCostUsd: number
  /** D105: the day cap, 0 = none (the header then shows the spend alone). */
  readonly budgetPerDayUsd: number
  /** D120: today's cap in force (absent = no cap; the amber warning waits for it). */
  readonly todayCapUsd?: number
  /** D120: what Land all does (absent = merge locally). */
  readonly landMode?: OfficeLandMode
  /** D120: developers working now / the cap and how many tasks wait for a slot. */
  readonly developerSlots?: { readonly running: number; readonly max: number; readonly queued: number }
  /** D144: today's spend of the open Office sessions by role (the header chip's breakdown). */
  readonly spendByRole?: readonly { readonly role: string; readonly costUsd: number }[]
  /** D144: the settings already run Economy (absent = yes, so no button). */
  readonly economyOn?: boolean
  /** D144: applies Economy to the saved settings. */
  readonly onApplyEconomy?: () => Promise<void>
}

export function OfficeTasks(props: OfficeTasksProps): ReactElement {
  const {
    tasks,
    developers,
    questions,
    repos,
    onTaskAction,
    onSetPriority,
    onSaveTemplate,
    onOpenSession,
    onViewReport,
    onViewChanges,
    onPlanFeedback,
    busy,
    techLeadSessionId,
    advisorTitles,
    flowPlan,
    testGateOn,
    reviewBeforeLand,
    todayCostUsd,
    budgetPerDayUsd,
    todayCapUsd,
    landMode,
    developerSlots,
    spendByRole,
    economyOn,
    onApplyEconomy
  } = props
  const [showCancelled, setShowCancelled] = useState<boolean>(false)
  const [confirm, setConfirm] = useState<TaskConfirm | null>(null)
  const [landAllConfirm, setLandAllConfirm] = useState<OfficeLandAllGroup | null>(null)
  const [detailsTaskId, setDetailsTaskId] = useState<string | null>(null)
  // D120: the board's own actions report here; OfficeView's banner only sees the hook's own calls.
  const [actionError, setActionError] = useState<string | null>(null)
  const now = useSharedNow(NOW_REFRESH_MS)
  const columns = useMemo(() => groupTasks(tasks, showCancelled), [tasks, showCancelled])
  const counts = useMemo(() => taskCounts(tasks), [tasks])
  const developerNames = useMemo((): ReadonlyMap<string, string> => {
    const map = new Map<string, string>()
    for (const developer of developers) map.set(developer.sessionId, developer.name)
    return map
  }, [developers])
  const titles = useMemo((): ReadonlyMap<string, string> => {
    const map = new Map<string, string>()
    for (const task of tasks) map.set(task.id, task.title)
    return map
  }, [tasks])
  // D106: repo id -> name for the card's repo line.
  const repoNames = useMemo((): Readonly<Record<string, string>> => {
    const map: Record<string, string> = {}
    for (const repo of repos) map[repo.id] = repo.name
    return map
  }, [repos])
  const detailsTask =
    detailsTaskId !== null ? (tasks.find((task) => task.id === detailsTaskId) ?? null) : null
  // D120 header: the restart pauses, the repos with a merge pending, the developer slots and the day warning.
  const restartCount = useMemo(() => restartPausedCount(tasks), [tasks])
  const landGroups = useMemo(() => landAllGroups(tasks, repoNames), [tasks, repoNames])
  const slotsText = developerSlotsText(developerSlots)
  const dayWarning = dayCapWarningText(todayCostUsd, todayCapUsd)

  function askConfirm(task: OfficeTaskView, action: ConfirmAction): void {
    setConfirm({ task, action })
  }

  async function continueAll(): Promise<void> {
    setActionError(null)
    try {
      await window.api.officeContinueAll()
    } catch (err: unknown) {
      setActionError(errorMessage(err))
    }
  }

  async function landAll(group: OfficeLandAllGroup): Promise<void> {
    setActionError(null)
    try {
      await window.api.officeLandAll(group.repoId)
    } catch (err: unknown) {
      setActionError(errorMessage(err))
    }
  }

  function openTaskLink(taskId: string, kind: 'brief' | 'pr'): void {
    setActionError(null)
    void window.api.officeOpenTaskLink(taskId, kind).catch((err: unknown): void => {
      setActionError(errorMessage(err))
    })
  }

  const confirmDescription =
    confirm === null
      ? ''
      : confirm.action === 'cancel'
        ? `"${confirm.task.title}" stops here. The team will not work on it again.`
        : confirm.action === 'land'
          ? landConfirmText(confirm.task, testGateOn)
          : confirm.action === 'continue'
            ? continueConfirmText(confirm.task)
            : confirm.action === 'open-pr'
              ? OPEN_PR_CONFIRM
              : RELEASE_HOLD_CONFIRM

  return (
    <section aria-labelledby="office-tasks-title" className="rounded-xl border border-border bg-card/20">
      <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-3 py-2">
        <ListChecks className="size-4 text-muted-foreground" aria-hidden="true" />
        <h2 id="office-tasks-title" className="text-[13px] font-semibold tracking-tight">
          Tasks
        </h2>
        <p className="text-[11px] text-muted-foreground">
          {counts.active} active · {counts.waitingForYou} waiting for you · {counts.done} done
        </p>
        <OfficeSpendChip
          todayCostUsd={todayCostUsd}
          budgetPerDayUsd={budgetPerDayUsd}
          spendByRole={spendByRole ?? []}
          {...(advisorTitles !== undefined ? { advisorTitles } : {})}
          economyOn={economyOn ?? true}
          {...(onApplyEconomy !== undefined ? { onApplyEconomy } : {})}
        />
        {dayWarning !== null ? (
          <span
            data-office-day-warning=""
            role="status"
            className="text-[11px] font-medium text-[var(--attn-permission)]"
          >
            {dayWarning}
          </span>
        ) : null}
        {slotsText !== null ? (
          <span
            data-office-developer-slots=""
            className="text-[11px] tabular-nums text-muted-foreground"
          >
            {slotsText}
          </span>
        ) : null}
        {restartCount > 0 ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-office-continue-all=""
            disabled={busy}
            title="Continue every task an app restart paused"
            onClick={(): void => {
              void continueAll()
            }}
          >
            <Play aria-hidden="true" />
            Continue all ({restartCount})
          </Button>
        ) : null}
        {landGroups.map((group) => (
          <Button
            key={group.repoId}
            type="button"
            variant="outline"
            size="xs"
            data-office-land-all={group.repoId}
            disabled={busy}
            title={landAllConfirmText(group.count, landMode)}
            onClick={(): void => setLandAllConfirm(group)}
          >
            <GitMerge aria-hidden="true" />
            Land all · {group.name} ({group.count})
          </Button>
        ))}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <Switch
            id="office-show-cancelled"
            checked={showCancelled}
            onCheckedChange={setShowCancelled}
            aria-label="Show cancelled tasks"
          />
          <Label htmlFor="office-show-cancelled" className="text-[11px] text-muted-foreground">
            Show cancelled
          </Label>
        </div>
      </div>

      {actionError !== null ? (
        <p
          role="alert"
          data-office-board-error=""
          className="border-b border-border/60 bg-destructive/10 px-3 py-1.5 text-[11px] text-destructive"
        >
          {actionError}
        </p>
      ) : null}

      <div className="flex gap-2 overflow-x-auto p-3 scrollbar-sleek">
        {columns.map((column) => (
          <section
            key={column.status}
            data-office-column={column.status}
            aria-label={`${column.label}, ${String(column.tasks.length)} tasks`}
            className="flex w-60 min-w-56 shrink-0 flex-col rounded-lg border border-border bg-card/40"
          >
            <div className="flex h-8 shrink-0 items-center gap-1.5 border-b border-border/60 px-2">
              <span className="flex-1 truncate text-[11px] font-semibold tracking-tight text-muted-foreground">
                {column.label}
              </span>
              <Badge
                variant="secondary"
                className="h-4 min-w-[1rem] rounded-full px-1 text-[10px] font-medium leading-none text-muted-foreground/70"
              >
                {column.tasks.length}
              </Badge>
            </div>
            <ul className="flex min-h-16 flex-col gap-1 p-1.5">
              {column.tasks.map((task) => (
                <TaskCard
                  key={task.id}
                  task={task}
                  now={now}
                  developerName={
                    task.developerSession !== undefined
                      ? (developerNames.get(task.developerSession) ?? null)
                      : null
                  }
                  parentTitle={
                    task.parentId !== undefined ? (titles.get(task.parentId) ?? null) : null
                  }
                  ownerSessionId={taskOwnerSession(task, techLeadSessionId)}
                  advisorTitles={advisorTitles}
                  repoNames={repoNames}
                  busy={busy}
                  reviewBeforeLand={reviewBeforeLand}
                  onTaskAction={onTaskAction}
                  onSetPriority={onSetPriority}
                  onSaveTemplate={onSaveTemplate}
                  onOpenSession={onOpenSession}
                  onViewReport={onViewReport}
                  onViewChanges={onViewChanges}
                  onOpenDetails={setDetailsTaskId}
                  onPlanFeedback={onPlanFeedback}
                  onAskConfirm={askConfirm}
                  onOpenTaskLink={openTaskLink}
                />
              ))}
              {column.tasks.length === 0 ? (
                <li className="flex flex-1 items-center justify-center rounded border border-dashed border-border/70 px-2 py-3 text-center text-[10px] italic text-muted-foreground/60">
                  No tasks
                </li>
              ) : null}
            </ul>
          </section>
        ))}
      </div>

      {/* Cancelling is irreversible for the team, so the menu item only opens this small confirmation. Landing and
          releasing a hold share it: both change something the team cannot simply undo from the card. */}
      <Dialog
        open={confirm !== null}
        onOpenChange={(open): void => {
          if (!open) setConfirm(null)
        }}
      >
        <DialogContent
          data-office-cancel-dialog=""
          data-office-confirm={confirm?.action ?? 'none'}
          className="sm:max-w-md"
        >
          <DialogHeader>
            <DialogTitle>{confirm !== null ? CONFIRM_TITLES[confirm.action] : ''}</DialogTitle>
            <DialogDescription>{confirmDescription}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={(): void => setConfirm(null)}>
              {confirm !== null ? KEEP_LABELS[confirm.action] : 'Close'}
            </Button>
            <Button
              type="button"
              variant={confirm?.action === 'cancel' ? 'destructive' : 'default'}
              size="sm"
              onClick={(): void => {
                if (confirm === null) return
                if (confirm.action === 'open-pr') {
                  setActionError(null)
                  void window.api.officeOpenPr(confirm.task.id).catch((err: unknown): void => {
                    setActionError(errorMessage(err))
                  })
                } else {
                  onTaskAction(confirm.task.id, confirm.action)
                }
                setConfirm(null)
              }}
            >
              {confirm !== null ? CONFIRM_LABELS[confirm.action] : ''}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* D120: Land all changes one repo's branches one after the other, so it names the count and the mode first. */}
      <Dialog
        open={landAllConfirm !== null}
        onOpenChange={(open): void => {
          if (!open) setLandAllConfirm(null)
        }}
      >
        <DialogContent data-office-land-all-dialog="" className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {landAllConfirm !== null ? `Land all in ${landAllConfirm.name}?` : ''}
            </DialogTitle>
            <DialogDescription>
              {landAllConfirm !== null ? landAllConfirmText(landAllConfirm.count, landMode) : ''}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={(): void => setLandAllConfirm(null)}>
              Keep them
            </Button>
            <Button
              type="button"
              size="sm"
              data-office-land-all-run=""
              disabled={busy}
              onClick={(): void => {
                if (landAllConfirm !== null) void landAll(landAllConfirm)
                setLandAllConfirm(null)
              }}
            >
              Land all
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <OfficeTaskDrawer
        task={detailsTask}
        tasks={tasks}
        questions={questions}
        advisorTitles={advisorTitles}
        flowPlan={flowPlan}
        ownerSessionId={
          detailsTask !== null ? taskOwnerSession(detailsTask, techLeadSessionId) : undefined
        }
        busy={busy}
        onOpenChange={(open): void => {
          if (!open) setDetailsTaskId(null)
        }}
        onViewReport={onViewReport}
        onTaskAction={onTaskAction}
        onPlanFeedback={onPlanFeedback}
      />
    </section>
  )
}
