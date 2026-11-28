// Office mode (D102): the Reports inbox. Completion reports the team wrote for the tasks the person submitted; a
// row opens the markdown viewer and the unread dot stays until main marks the report read (officeReadReport).
// D105: the header also offers release notes for the last 7 / 30 / 90 days.

import { useMemo, type ReactElement } from 'react'
import { FileDown, FileText, Loader2 } from 'lucide-react'
import type { OfficeTaskView } from '../../shared/officeTypes'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useSharedNow } from '../state/useClock'
import { cn } from '@/lib/utils'
import { formatAgo, reportsList, unreadReports } from './officeLogic'

/** Refresh the relative labels on the same 30 s cadence as the rest of the app. */
const NOW_REFRESH_MS = 30_000
/** Longest summary excerpt a row shows before "…". */
const SUMMARY_CLIP = 160
/** D105: the ranges the Release notes button offers, in days. */
const RELEASE_NOTE_DAYS: readonly number[] = [7, 30, 90]

function clipSummary(summary: string): string {
  const oneLine = summary.replace(/\s+/g, ' ').trim()
  if (oneLine.length <= SUMMARY_CLIP) return oneLine
  return `${oneLine.slice(0, SUMMARY_CLIP - 1)}…`
}

export interface OfficeReportsProps {
  readonly tasks: readonly OfficeTaskView[]
  readonly onOpenReport: (taskId: string) => void
  /** D105: builds the notes of that range; the Office screen shows them in the markdown viewer. */
  readonly onReleaseNotes: (days: number) => void
  readonly releaseNotesBusy: boolean
}

export function OfficeReports({
  tasks,
  onOpenReport,
  onReleaseNotes,
  releaseNotesBusy
}: OfficeReportsProps): ReactElement {
  const now = useSharedNow(NOW_REFRESH_MS)
  const reports = useMemo(() => reportsList(tasks), [tasks])
  const unread = useMemo(() => unreadReports(tasks).length, [tasks])

  return (
    <section
      data-office-reports=""
      aria-labelledby="office-reports-title"
      className="rounded-xl border border-border bg-card/20"
    >
      <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
        <FileText className="size-4 text-muted-foreground" aria-hidden="true" />
        <h2 id="office-reports-title" className="text-[13px] font-semibold tracking-tight">
          Reports
        </h2>
        <Badge
          variant={unread > 0 ? 'default' : 'secondary'}
          className="h-4 min-w-[1rem] rounded-full px-1 text-[10px] font-medium leading-none"
        >
          {unread} unread
        </Badge>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-office-release-notes-button=""
              className="ml-auto shrink-0"
              disabled={releaseNotesBusy}
            >
              {releaseNotesBusy ? (
                <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : (
                <FileDown aria-hidden="true" />
              )}
              Release notes
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[9rem]">
            {RELEASE_NOTE_DAYS.map((days): ReactElement => (
              <DropdownMenuItem
                key={days}
                data-office-release-notes-days={days}
                onSelect={(): void => onReleaseNotes(days)}
              >
                Last {days} days
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="p-3">
        {reports.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-2 py-4 text-center text-[11px] italic text-muted-foreground/60">
            No reports yet. The team writes one when a task is done.
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {reports.map((task) => {
              const report = task.report
              if (report === undefined) return null
              const isUnread = task.origin === 'user' && !report.read
              return (
                <li key={task.id}>
                  <button
                    type="button"
                    data-office-report={task.id}
                    onClick={(): void => onOpenReport(task.id)}
                    className={cn(
                      'flex w-full flex-col gap-0.5 rounded-md border border-border/60 bg-background/60 px-2.5 py-1.5 text-left',
                      'hover:border-border hover:bg-accent/40 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50'
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      {isUnread ? (
                        <span
                          aria-label="Unread report"
                          className="size-1.5 shrink-0 rounded-full bg-primary"
                        />
                      ) : null}
                      <span className="min-w-0 flex-1 truncate text-[12px] font-medium leading-snug">
                        {task.title}
                      </span>
                      <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground/60">
                        {formatAgo(now, report.at)}
                      </span>
                    </span>
                    {clipSummary(report.summary).length > 0 ? (
                      <span className="truncate text-[10px] text-muted-foreground/70">
                        {clipSummary(report.summary)}
                      </span>
                    ) : null}
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </section>
  )
}
