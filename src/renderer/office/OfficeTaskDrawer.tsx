// Office mode (D104): the task details drawer. Opened by clicking a card or its "Details" menu item; shows the whole
// task (dependencies, advice, tests, plan, landing, cost, report, questions and the timeline) without leaving the board.

import type { ReactElement } from 'react'
import { FileText } from 'lucide-react'
import type {
  OfficeQuestion,
  OfficeTaskStatus,
  OfficeTaskView
} from '../../shared/officeTypes'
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
import { OfficePlanBlock } from './OfficePlanBlock'
import { consultedLabel, formatCost, formatTime, taskTimeline } from './officeLogic'

const STATUS_LABELS: Readonly<Record<OfficeTaskStatus, string>> = {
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
  readonly busy: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly onViewReport: (taskId: string) => void
  readonly onTaskAction: (taskId: string, action: 'approve-plan') => void
  readonly onPlanFeedback: (taskId: string, text: string) => Promise<void>
}

export function OfficeTaskDrawer(props: OfficeTaskDrawerProps): ReactElement {
  const { task, tasks, questions, advisorTitles, busy, onOpenChange, onViewReport, onTaskAction, onPlanFeedback } =
    props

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
              </>
            ) : null}
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1 scrollbar-sleek">
          {task !== null ? (
            <>
              <Section title="Description">
                <p className="whitespace-pre-wrap break-words text-[11px] leading-snug text-foreground">
                  {task.description.trim().length > 0 ? task.description : 'No description.'}
                </p>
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

              <Section title="Tests">
                {task.test !== undefined ? (
                  <div data-office-drawer-test={task.test.verdict} className="flex flex-col gap-0.5">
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
                  </div>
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
