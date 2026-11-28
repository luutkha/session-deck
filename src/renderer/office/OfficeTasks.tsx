// Office mode (D101): the task board. Columns come from officeLogic.groupTasks (every column present, newest first);
// cancelled tasks are hidden behind a toggle so the board stays readable.

import { useMemo, useState, type ReactElement } from 'react'
import { ListChecks } from 'lucide-react'
import type { OfficeSessionView, OfficeTaskStatus, OfficeTaskView } from '../../shared/officeTypes'
import { Badge } from '@/components/ui/badge'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { useSharedNow } from '../state/useClock'
import { formatAgo, groupTasks, taskCounts } from './officeLogic'

/** Refresh the relative labels on the same 30 s cadence as the rest of the app. */
const NOW_REFRESH_MS = 30_000
/** Longest note excerpt a card shows before "…". */
const NOTE_CLIP = 80

/** The status word shown on a card, including the column that is normally hidden. */
const STATUS_LABELS: Readonly<Record<OfficeTaskStatus, string>> = {
  planning: 'Planning',
  assigned: 'Assigned',
  'in-progress': 'In progress',
  'pending-question': 'Waiting for you',
  review: 'Review',
  done: 'Done',
  cancelled: 'Cancelled'
}

function clipNote(note: string): string {
  if (note.length <= NOTE_CLIP) return note
  return `${note.slice(0, NOTE_CLIP - 1)}…`
}

interface TaskCardProps {
  readonly task: OfficeTaskView
  readonly now: number
  readonly developerName: string | null
}

function TaskCard({ task, now, developerName }: TaskCardProps): ReactElement {
  const note = task.notes.at(-1)?.trim() ?? ''
  return (
    <li
      data-office-task={task.id}
      className="flex flex-col gap-1 rounded-md border border-border/60 bg-background/60 px-2 py-1.5"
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
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-muted-foreground/80">
        {developerName !== null ? <span className="truncate">Dev: {developerName}</span> : null}
        <span className="ml-auto shrink-0 tabular-nums text-muted-foreground/60">
          {formatAgo(now, task.updatedAt)}
        </span>
      </div>
      {note.length > 0 ? (
        <p className="truncate text-[10px] text-muted-foreground/60" title={note}>
          {clipNote(note)}
        </p>
      ) : null}
    </li>
  )
}

export interface OfficeTasksProps {
  readonly tasks: readonly OfficeTaskView[]
  readonly developers: readonly OfficeSessionView[]
}

export function OfficeTasks({ tasks, developers }: OfficeTasksProps): ReactElement {
  const [showCancelled, setShowCancelled] = useState<boolean>(false)
  const now = useSharedNow(NOW_REFRESH_MS)
  const columns = useMemo(() => groupTasks(tasks, showCancelled), [tasks, showCancelled])
  const counts = useMemo(() => taskCounts(tasks), [tasks])
  const developerNames = useMemo((): ReadonlyMap<string, string> => {
    const map = new Map<string, string>()
    for (const developer of developers) map.set(developer.sessionId, developer.name)
    return map
  }, [developers])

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
    </section>
  )
}
