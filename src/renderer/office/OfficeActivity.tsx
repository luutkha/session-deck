// Office mode (D120): the drawer's Activity section. Loads the task's activity log when the drawer opens and again when
// the task itself changed (its updatedAt), not on every snapshot push. Errors stay inline, so a failed read never
// takes the drawer down.

import { useEffect, useState, type ReactElement } from 'react'
import type { OfficeActivityEntry } from '../../shared/officeTypes'
import { errorMessage } from '../../shared/guards'
import { formatCost, formatTime } from './officeLogic'
import { ACTIVITY_KIND_LABELS, activityCostTotal } from './officeActivityLogic'

export interface OfficeActivityProps {
  readonly taskId: string
  /** The task's updatedAt: a change means its log may have grown, so reload then (not on every snapshot). */
  readonly updatedAt: number
}

export function OfficeActivity({ taskId, updatedAt }: OfficeActivityProps): ReactElement {
  const [entries, setEntries] = useState<readonly OfficeActivityEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState<boolean>(false)

  useEffect((): (() => void) => {
    let cancelled = false
    setLoading(true)
    setError(null)
    setEntries(null)
    void window.api.officeTaskActivity(taskId).then(
      (list: readonly OfficeActivityEntry[]): void => {
        if (cancelled) return
        setEntries(list)
        setLoading(false)
      },
      (err: unknown): void => {
        if (cancelled) return
        setError(errorMessage(err))
        setLoading(false)
      }
    )
    return (): void => {
      cancelled = true
    }
  }, [taskId, updatedAt])

  const total = entries !== null ? activityCostTotal(entries) : 0

  return (
    <section data-office-drawer-activity="" className="flex flex-col gap-1">
      <div className="flex items-center gap-1.5">
        <h3 className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
          Activity
        </h3>
        {total > 0 ? (
          <span
            data-office-drawer-activity-total=""
            className="ml-auto text-[10px] tabular-nums text-muted-foreground"
            title="Total of this task's turn costs"
          >
            {formatCost(total)} total
          </span>
        ) : null}
      </div>

      {loading ? <p className="text-[11px] text-muted-foreground">Loading activity...</p> : null}

      {error !== null ? (
        <p role="alert" data-office-drawer-activity-error="" className="text-[11px] text-destructive">
          {error}
        </p>
      ) : null}

      {!loading && error === null && entries !== null && entries.length === 0 ? (
        <p className="text-[11px] italic text-muted-foreground/60">No activity yet.</p>
      ) : null}

      {entries !== null && entries.length > 0 ? (
        <ol className="flex flex-col gap-1">
          {entries.map((entry, index): ReactElement => (
            <li
              key={`${String(index)}-${String(entry.at)}`}
              data-office-activity-entry={entry.kind}
              className="flex items-start gap-1.5 text-[11px] leading-snug"
            >
              <span className="w-10 shrink-0 tabular-nums text-muted-foreground/70">
                {formatTime(entry.at)}
              </span>
              <span className="min-w-0 flex-1">
                <span className="text-muted-foreground">{entry.actor}</span>{' '}
                <span className="text-muted-foreground/60">{ACTIVITY_KIND_LABELS[entry.kind]}</span>{' '}
                <span className="whitespace-pre-wrap break-words">{entry.text}</span>
              </span>
              {entry.kind === 'turn' &&
              entry.costUsd !== undefined &&
              Number.isFinite(entry.costUsd) ? (
                <span className="shrink-0 tabular-nums text-muted-foreground/70">
                  {formatCost(entry.costUsd)}
                </span>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  )
}
