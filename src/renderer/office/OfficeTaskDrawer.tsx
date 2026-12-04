// Office mode (D104): the task details drawer. Opened by clicking a card or its "Details" menu item; shows the whole
// task (dependencies, advice, tests, plan, landing, cost, report, questions and the timeline) without leaving the board.
// D105: the pause and its Continue button, the budget cap, the review, the priority and the imported issue.

import { useEffect, useState, type ReactElement } from 'react'
import { ExternalLink, FileText, Play } from 'lucide-react'
import type {
  OfficeFlowPlan,
  OfficeQuestion,
  OfficeTaskStatus,
  OfficeTaskView
} from '../../shared/officeTypes'
import { errorMessage } from '../../shared/guards'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { OfficeActivity } from './OfficeActivity'
import { OfficePlanBlock } from './OfficePlanBlock'
import {
  baseMovedLine,
  commandOutput,
  drawerFlowLine,
  groupReviewFindings,
  riskReasons,
  scopePaths,
  scopeWaitLine,
  sizeLabel
} from './officeDrawerLogic'
import {
  consultedLabel,
  formatCost,
  formatTime,
  pausedLabel,
  prChecksLabel,
  priorityLabel,
  taskTimeline
} from './officeLogic'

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

const QUESTION_STATUS_LABELS = {
  open: 'Open',
  answered: 'Answered',
  withdrawn: 'Withdrawn'
} as const

/** One titled block of the drawer; nothing is rendered for a section with no content. */
function Section({
  title,
  children
}: {
  readonly title: string
  readonly children: ReactElement | null
}): ReactElement | null {
  if (children === null) return null
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
      {children}
    </section>
  )
}

export interface OfficeTaskDrawerProps {
  /** The task to show; null = closed. */
  readonly task: OfficeTaskView | null
  /** Every task, for the titles of this task's dependencies. */
  readonly tasks: readonly OfficeTaskView[]
  /** Every question, filtered here to this task's own. */
  readonly questions: readonly OfficeQuestion[]
  /** D103: adviser role -> title (absent = upper-cased role ids). */
  readonly advisorTitles?: Readonly<Record<string, string>>
  /** D121: the office's flow, so a task says which route and step it follows (absent = nothing to show). */
  readonly flowPlan?: OfficeFlowPlan
  /** D105: the session the issue link opens through (absent = the issue number stays plain text). */
  readonly ownerSessionId?: string
  readonly busy: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly onViewReport: (taskId: string) => void
  readonly onTaskAction: (taskId: string, action: 'approve-plan' | 'continue') => void
  readonly onPlanFeedback: (taskId: string, text: string) => Promise<void>
}

export function OfficeTaskDrawer(props: OfficeTaskDrawerProps): ReactElement {
  const {
    task,
    tasks,
    questions,
    advisorTitles,
    flowPlan,
    ownerSessionId,
    busy,
    onOpenChange,
    onViewReport,
    onTaskAction,
    onPlanFeedback
  } = props
  // D120: opening a brief or PR is a main-resolved link; its failure stays in the drawer.
  const [linkError, setLinkError] = useState<string | null>(null)
  const taskId = task?.id
  useEffect((): void => setLinkError(null), [taskId])

  function openTaskLink(taskId: string, kind: 'brief' | 'pr'): void {
    setLinkError(null)
    void window.api.officeOpenTaskLink(taskId, kind).catch((err: unknown): void => {
      setLinkError(errorMessage(err))
    })
  }

  const dependencyTitles =
    task?.dependsOn?.map((id) => tasks.find((candidate) => candidate.id === id)?.title ?? id) ?? []
  const ownQuestions =
    task === null
      ? []
      : questions
          .filter((question) => question.task === task.id)
          .sort(
            (a, b) =>
              b.createdAt - a.createdAt || a.id.localeCompare(b.id)
          )
  const timeline = task !== null ? taskTimeline(task) : []
  const consulted = task !== null ? consultedLabel(task.consulted, advisorTitles) : null
  const priority = task !== null ? priorityLabel(task.priority) : null
  const staleTest = task !== null && task.testStale === true
  // D119: the branch, tag or commit a test-only task tests.
  const testRef =
    task?.testRef !== undefined && task.testRef.trim().length > 0 ? task.testRef.trim() : null
  // D120: the criteria the Tester checked, by index; the drawer pairs each with its line.
  const acceptance = task?.acceptance ?? []
  const criteria = task?.test?.criteria ?? []
  const commands = task?.test?.commands ?? []
  const briefPath =
    task?.briefPath !== undefined && task.briefPath.trim().length > 0 ? task.briefPath.trim() : null
  // D122: the route and step this task follows, from the snapshot it was submitted with (or the plan by id); the
  // develop step of an advise-first route is where a task starts, not step 1. The version note appears when they differ.
  const flowLine =
    task !== null
      ? drawerFlowLine(
          flowPlan,
          task,
          (role): string => advisorTitles?.[role] ?? role.toUpperCase()
        )
      : null
  // D122: size, scope, risk and base details, shown only when the task has them.
  const size = task !== null ? sizeLabel(task.size) : null
  const scope = task !== null ? scopePaths(task.scope) : null
  const waiting = task !== null ? scopeWaitLine(task.scopeWait, tasks) : null
  const risk = task !== null ? riskReasons(task.risk) : []
  const baseMoved = task !== null ? baseMovedLine(task.syncBase) : null
  const findings = task !== null ? groupReviewFindings(task.review?.findings) : []

  return (
    <Dialog open={task !== null} onOpenChange={onOpenChange}>
      <DialogContent
        data-office-task-drawer=""
        className="top-0 right-0 left-auto flex h-full max-h-full w-full max-w-md translate-x-0 translate-y-0 flex-col gap-3 rounded-none rounded-l-lg border-y-0 border-r-0 border-l p-4 sm:max-w-md"
        overlayClassName="bg-black/40"
      >
        <DialogHeader className="shrink-0 pr-8">
          <DialogTitle className="break-words text-[15px] leading-snug">
            {task?.title ?? 'Task'}
          </DialogTitle>
          <DialogDescription className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {task !== null ? (
              <>
                <Badge variant="outline" className="h-4 px-1 text-[9px] font-medium leading-none text-muted-foreground">
                  {STATUS_LABELS[task.status]}
                </Badge>
                <span>{task.origin === 'user' ? 'You' : 'Sub-task'}</span>
                {task.paused !== undefined ? (
                  <Badge
                    variant="outline"
                    data-office-drawer-paused={task.paused.reason}
                    className="h-4 px-1 text-[9px] font-medium leading-none text-[var(--attn-permission)]"
                  >
                    {pausedLabel(task.paused)}
                  </Badge>
                ) : null}
                {priority !== null ? (
                  <Badge
                    variant="outline"
                    data-office-drawer-priority=""
                    className="h-4 px-1 text-[9px] font-medium leading-none text-muted-foreground"
                  >
                    {priority}
                  </Badge>
                ) : null}
                {task.reviewed !== undefined ? (
                  <Badge
                    variant="outline"
                    data-office-drawer-reviewed=""
                    className="h-4 px-1 text-[9px] font-medium leading-none text-[var(--attn-done)]"
                  >
                    Reviewed
                  </Badge>
                ) : null}
                {task.issue !== undefined ? (
                  <Badge
                    variant="outline"
                    data-office-drawer-issue={task.issue.number}
                    className="h-4 px-1 text-[9px] font-medium leading-none"
                    title={task.issue.url}
                  >
                    {ownerSessionId !== undefined ? (
                      <a
                        href={task.issue.url}
                        className="text-muted-foreground"
                        onClick={(event): void => {
                          event.preventDefault()
                          void window.api.openLink(ownerSessionId, task.issue?.url ?? '', false)
                        }}
                      >
                        #{task.issue.number}
                      </a>
                    ) : (
                      <span className="text-muted-foreground">#{task.issue.number}</span>
                    )}
                  </Badge>
                ) : null}
                {flowLine !== null ? (
                  <span data-office-drawer-flow="" className="w-full text-[10px] leading-snug text-muted-foreground">
                    {flowLine}
                  </span>
                ) : null}
              </>
            ) : null}
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1 scrollbar-sleek">
          {task !== null ? (
            <>
              {linkError !== null ? (
                <p role="alert" data-office-drawer-link-error="" className="text-[11px] text-destructive">
                  {linkError}
                </p>
              ) : null}

              <Section title="Description">
                <p className="whitespace-pre-wrap break-words text-[11px] leading-snug text-foreground">
                  {task.description.trim().length > 0 ? task.description : 'No description.'}
                </p>
              </Section>

              <Section title="Brief">
                {briefPath !== null ? (
                  <div className="flex min-w-0 flex-col gap-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      data-office-drawer-brief=""
                      className="w-fit"
                      onClick={(): void => openTaskLink(task.id, 'brief')}
                    >
                      <FileText aria-hidden="true" />
                      Open brief
                    </Button>
                    <span className="break-all text-[10px] text-muted-foreground/70">{briefPath}</span>
                  </div>
                ) : null}
              </Section>

              <Section title="Paused">
                {task.paused !== undefined ? (
                  <div data-office-drawer-paused-block="" className="flex flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge
                        variant="outline"
                        className="h-4 px-1 text-[9px] font-medium leading-none text-[var(--attn-permission)]"
                      >
                        {pausedLabel(task.paused)}
                      </Badge>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        data-office-drawer-continue=""
                        disabled={busy}
                        onClick={(): void => onTaskAction(task.id, 'continue')}
                      >
                        <Play aria-hidden="true" />
                        Continue
                      </Button>
                    </div>
                    <p className="text-[10px] leading-snug text-muted-foreground">
                      {task.paused.reason === 'budget'
                        ? "Continue raises this task's budget by one more per-task budget."
                        : 'Continue sends its last step again.'}
                    </p>
                  </div>
                ) : null}
              </Section>

              <Section title="Depends on">
                {dependencyTitles.length > 0 ? (
                  <ul data-office-drawer-dependencies="" className="flex flex-col gap-0.5">
                    {task.dependsOn?.map((id, index): ReactElement => {
                      const done = tasks.find((candidate) => candidate.id === id)?.status === 'done'
                      return (
                        <li key={id} className="flex items-center gap-1.5 text-[11px]">
                          <span
                            aria-hidden="true"
                            className={cn(
                              'size-1.5 shrink-0 rounded-full',
                              done ? 'bg-[var(--attn-done)]' : 'bg-[var(--attn-permission)]'
                            )}
                          />
                          <span className={cn('truncate', done && 'text-muted-foreground')}>
                            {dependencyTitles[index] ?? id}
                          </span>
                        </li>
                      )
                    })}
                  </ul>
                ) : null}
              </Section>

              <Section title="Advisers consulted">
                {consulted !== null ? (
                  <p data-office-drawer-consulted="" className="text-[11px] text-foreground">
                    {consulted}
                  </p>
                ) : null}
              </Section>

              {/* D122: the PM's size and a sub-task's declared files, only when the task has them. */}
              <Section title="Size">
                {size !== null ? (
                  <p data-office-drawer-size="" className="text-[11px] text-foreground">
                    {size}
                  </p>
                ) : null}
              </Section>

              <Section title="Scope">
                {scope !== null || waiting !== null ? (
                  <div data-office-drawer-scope="" className="flex flex-col gap-0.5">
                    {scope !== null ? (
                      <p className="break-all font-mono text-[10px] leading-snug text-muted-foreground">{scope}</p>
                    ) : null}
                    {waiting !== null ? (
                      <p className="text-[11px] leading-snug text-[var(--attn-permission)]">{waiting}</p>
                    ) : null}
                  </div>
                ) : null}
              </Section>

              <Section title="Acceptance criteria">
                {acceptance.length > 0 ? (
                  <ul data-office-drawer-acceptance="" className="flex flex-col gap-1">
                    {acceptance.map((criterion, index): ReactElement => {
                      const result = criteria.find((candidate) => candidate.index === index)
                      return (
                        <li key={`${String(index)}-${criterion}`} className="flex items-start gap-1.5 text-[11px] leading-snug">
                          <span
                            aria-label={
                              result === undefined
                                ? 'Not checked'
                                : result.pass
                                  ? 'Passed'
                                  : 'Failed'
                            }
                            className={cn(
                              'shrink-0 font-semibold',
                              result === undefined
                                ? 'text-muted-foreground/50'
                                : result.pass
                                  ? 'text-[var(--attn-done)]'
                                  : 'text-destructive'
                            )}
                          >
                            {result === undefined ? '·' : result.pass ? '✓' : '✗'}
                          </span>
                          <span className="min-w-0 flex-1 break-words">
                            {criterion}
                            {result !== undefined && result.note.trim().length > 0 ? (
                              <span className="mt-0.5 block text-[10px] text-muted-foreground">
                                {result.note}
                              </span>
                            ) : null}
                          </span>
                        </li>
                      )
                    })}
                  </ul>
                ) : null}
              </Section>

              <Section title="Tests">
                {task.test !== undefined || staleTest || testRef !== null ? (
                  <div
                    data-office-drawer-test={task.test?.verdict ?? (staleTest ? 'stale' : 'ref')}
                    className="flex flex-col gap-0.5"
                  >
                    {testRef !== null ? (
                      <p data-office-drawer-test-ref="" className="break-all text-[11px] text-foreground">
                        <span className="text-muted-foreground">Testing: </span>
                        <span className="font-mono text-[10px]">{testRef}</span>
                      </p>
                    ) : null}
                    {task.test !== undefined ? (
                      <>
                        <Badge
                          variant="outline"
                          className={cn(
                            'h-4 w-fit px-1 text-[9px] font-medium leading-none',
                            task.test.verdict === 'pass'
                              ? 'border-[var(--attn-done)]/50 text-[var(--attn-done)]'
                              : 'border-destructive/50 text-destructive'
                          )}
                        >
                          {task.test.verdict === 'pass' ? 'Tests pass' : 'Tests fail'}
                        </Badge>
                        <p className="whitespace-pre-wrap break-words text-[11px] leading-snug text-muted-foreground">
                          {task.test.summary}
                        </p>
                      </>
                    ) : null}
                    {staleTest ? (
                      <Badge
                        variant="outline"
                        data-office-drawer-test-stale=""
                        className="h-4 w-fit px-1 text-[9px] font-medium leading-none text-[var(--attn-permission)]"
                        title="Another branch landed in this repo after the Tester passed this task"
                      >
                        Test again
                      </Badge>
                    ) : null}
                    {commands.length > 0 ? (
                      <ul data-office-drawer-commands="" className="mt-1 flex flex-col gap-0.5">
                        {commands.map((run, index): ReactElement => {
                          // D122: the output is the proof a pass rests on; keep the row small until it is opened.
                          const output = commandOutput(run)
                          const head = (
                            <>
                              <span className="min-w-0 flex-1 break-all font-mono text-[10px]">
                                {run.command}
                              </span>
                              <span
                                className={cn(
                                  'shrink-0 tabular-nums',
                                  run.exitCode === 0 ? 'text-[var(--attn-done)]' : 'text-destructive'
                                )}
                                title="Exit code"
                              >
                                exit {run.exitCode}
                              </span>
                            </>
                          )
                          return (
                            <li key={`${String(index)}-${run.command}`} className="text-[11px] leading-snug">
                              {output === null ? (
                                <div className="flex items-start gap-1.5">{head}</div>
                              ) : (
                                <details data-office-drawer-command-details="" className="group">
                                  <summary className="flex cursor-pointer list-none items-start gap-1.5 rounded outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
                                    {head}
                                  </summary>
                                  <pre
                                    data-office-drawer-command-output=""
                                    className="mt-0.5 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded border border-border/60 bg-background/60 p-1.5 font-mono text-[10px] leading-snug text-muted-foreground"
                                  >
                                    {output}
                                  </pre>
                                </details>
                              )}
                            </li>
                          )
                        })}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
              </Section>

              {/* D122: why a change was risky and whether its base branch moved, only when there is something to say. */}
              <Section title="Risk">
                {risk.length > 0 ? (
                  <ul data-office-drawer-risk="" className="flex flex-col gap-0.5">
                    {risk.map((reason, index): ReactElement => (
                      <li
                        key={`${String(index)}-${reason}`}
                        className="flex items-start gap-1.5 text-[11px] leading-snug text-[var(--attn-permission)]"
                      >
                        <span aria-hidden="true" className="shrink-0">
                          •
                        </span>
                        <span className="min-w-0 break-words">{reason}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </Section>

              <Section title="Base">
                {baseMoved !== null ? (
                  <p data-office-drawer-base-moved="" className="text-[11px] leading-snug text-foreground">
                    {baseMoved}
                  </p>
                ) : null}
              </Section>

              <Section title="Plan">
                {task.plan !== undefined ? (
                  <OfficePlanBlock
                    task={task}
                    busy={busy}
                    onApprove={(): void => onTaskAction(task.id, 'approve-plan')}
                    onFeedback={(text): Promise<void> => onPlanFeedback(task.id, text)}
                  />
                ) : null}
              </Section>

              <Section title="Review">
                {task.review !== undefined ? (
                  <div data-office-drawer-review={task.review.verdict} className="flex flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge
                        variant="outline"
                        className={cn(
                          'h-4 px-1 text-[9px] font-medium leading-none',
                          task.review.verdict === 'approve'
                            ? 'border-[var(--attn-done)]/50 text-[var(--attn-done)]'
                            : 'border-[var(--attn-permission)]/50 text-[var(--attn-permission)]'
                        )}
                      >
                        {task.review.verdict === 'approve' ? 'Approved' : 'Changes requested'}
                      </Badge>
                      <span className="text-[10px] text-muted-foreground">
                        {advisorTitles?.[task.review.by] ?? task.review.by} · {formatTime(task.review.at)}
                      </span>
                    </div>
                    <p className="whitespace-pre-wrap break-words text-[11px] leading-snug text-muted-foreground">
                      {task.review.summary}
                    </p>
                    {task.review.files !== undefined && task.review.files.length > 0 ? (
                      <ul className="flex flex-col gap-0.5">
                        {task.review.files.map((file, index): ReactElement => (
                          <li
                            key={`${String(index)}-${file.path}`}
                            data-office-drawer-review-file={file.verdict}
                            className="flex items-start gap-1.5 text-[11px] leading-snug"
                          >
                            <span
                              className={cn(
                                'shrink-0 font-semibold',
                                file.verdict === 'ok' ? 'text-[var(--attn-done)]' : 'text-destructive'
                              )}
                            >
                              {file.verdict === 'ok' ? '✓' : '✗'}
                            </span>
                            <span className="min-w-0 flex-1 break-all font-mono text-[10px]">
                              {file.path}
                              {file.note.trim().length > 0 ? (
                                <span className="ml-1 font-sans text-muted-foreground">{file.note}</span>
                              ) : null}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {/* D122: findings grouped by severity, blocking first, so the person sees what sends work back. */}
                    {findings.length > 0 ? (
                      <div data-office-drawer-findings="" className="flex flex-col gap-1.5">
                        {findings.map((group): ReactElement => (
                          <div
                            key={group.severity}
                            data-office-drawer-findings-group={group.severity}
                            className="flex flex-col gap-0.5"
                          >
                            <span
                              className={cn(
                                'text-[10px] font-semibold uppercase tracking-wide',
                                group.severity === 'blocking' ? 'text-destructive' : 'text-muted-foreground'
                              )}
                            >
                              {group.label}
                            </span>
                            <ul className="flex flex-col gap-0.5">
                              {group.findings.map((finding, index): ReactElement => (
                                <li
                                  key={`${group.severity}-${String(index)}-${finding.path}`}
                                  className="flex items-start gap-1.5 text-[11px] leading-snug"
                                >
                                  <span className="min-w-0 flex-1 break-all font-mono text-[10px]">
                                    {finding.path}
                                    {finding.note.trim().length > 0 ? (
                                      <span className="ml-1 font-sans text-muted-foreground">{finding.note}</span>
                                    ) : null}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </Section>

              <Section title="Pull request">
                {task.pr !== undefined ? (
                  <div data-office-drawer-pr="" className="flex flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        className="w-fit"
                        onClick={(): void => openTaskLink(task.id, 'pr')}
                      >
                        <ExternalLink aria-hidden="true" />
                        PR #{task.pr.number}
                      </Button>
                      <Badge
                        variant="outline"
                        className={cn(
                          'h-4 px-1 text-[9px] font-medium leading-none',
                          task.pr.state === 'merged'
                            ? 'border-[var(--attn-done)]/50 text-[var(--attn-done)]'
                            : task.pr.checks === 'fail'
                              ? 'border-destructive/50 text-destructive'
                              : 'border-border text-muted-foreground'
                        )}
                      >
                        {task.pr.state}
                        {prChecksLabel(task.pr.checks) !== null
                          ? ` · ${prChecksLabel(task.pr.checks) ?? ''}`
                          : ''}
                      </Badge>
                    </div>
                    <span className="break-all text-[10px] text-muted-foreground/70">{task.pr.url}</span>
                    {task.pr.failing !== undefined && task.pr.failing.length > 0 ? (
                      <p className="text-[10px] text-destructive">
                        Failing: {task.pr.failing.join(', ')}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </Section>

              <Section title="Landed">
                {task.landed !== undefined ? (
                  <p data-office-drawer-landed="" className="text-[11px] text-[var(--attn-done)]">
                    {task.landed.message}
                    <span className="ml-1.5 text-muted-foreground/70">{formatTime(task.landed.at)}</span>
                  </p>
                ) : null}
              </Section>

              <Section title="Cost">
                {task.costUsd !== undefined && Number.isFinite(task.costUsd) ? (
                  <p data-office-drawer-cost="" className="text-[11px] tabular-nums text-foreground">
                    {formatCost(task.costUsd)} of developer turns
                    {task.budgetCapUsd !== undefined && task.budgetCapUsd > 0 ? (
                      <span data-office-drawer-budget="" className="text-muted-foreground">
                        {' '}
                        / {formatCost(task.budgetCapUsd)} budget
                      </span>
                    ) : null}
                  </p>
                ) : null}
              </Section>

              <Section title="Report">
                {task.report !== undefined ? (
                  <div className="flex flex-col gap-1">
                    <p className="whitespace-pre-wrap break-words text-[11px] leading-snug text-muted-foreground">
                      {task.report.summary}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      data-office-drawer-report=""
                      className="w-fit"
                      onClick={(): void => {
                        onOpenChange(false)
                        onViewReport(task.id)
                      }}
                    >
                      <FileText aria-hidden="true" />
                      Open report
                    </Button>
                  </div>
                ) : null}
              </Section>

              <Section title="Questions">
                {ownQuestions.length > 0 ? (
                  <ul data-office-drawer-questions="" className="flex flex-col gap-1">
                    {ownQuestions.map((question): ReactElement => (
                      <li
                        key={question.id}
                        data-office-drawer-question={question.id}
                        className="rounded-md border border-border/60 bg-background/60 px-2 py-1.5"
                      >
                        <div className="flex items-start gap-1.5">
                          <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-[11px] leading-snug">
                            {question.text}
                          </span>
                          <Badge
                            variant="outline"
                            className={cn(
                              'h-4 shrink-0 px-1 text-[9px] font-medium leading-none',
                              question.status === 'open'
                                ? 'border-[var(--attn-permission)]/50 text-[var(--attn-permission)]'
                                : 'border-border text-muted-foreground'
                            )}
                          >
                            {QUESTION_STATUS_LABELS[question.status]}
                          </Badge>
                        </div>
                        {question.answer !== undefined && question.answer.trim().length > 0 ? (
                          <p className="mt-1 whitespace-pre-wrap break-words text-[10px] text-muted-foreground">
                            {question.answer}
                          </p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </Section>

              <OfficeActivity taskId={task.id} updatedAt={task.updatedAt} />

              <Section title="Timeline">
                {timeline.length > 0 ? (
                  <ol data-office-drawer-timeline="" className="flex flex-col gap-1">
                    {timeline.map((entry, index): ReactElement => (
                      <li
                        key={`${String(index)}-${entry.text}`}
                        className="flex items-start gap-1.5 text-[11px] leading-snug"
                      >
                        <span className="w-10 shrink-0 tabular-nums text-muted-foreground/70">
                          {entry.at !== null ? formatTime(entry.at) : ''}
                        </span>
                        <span className="min-w-0 whitespace-pre-wrap break-words">{entry.text}</span>
                      </li>
                    ))}
                  </ol>
                ) : null}
              </Section>
            </>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}
