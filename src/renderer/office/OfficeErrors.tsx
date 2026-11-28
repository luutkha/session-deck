// Office mode (D104): the Office error banner. Main keeps the recent failures (an adviser that did not start, the MCP
// server, a lost notice) until the person dismisses them; the newest three are enough to act on, the rest are counted.

import type { ReactElement } from 'react'
import { AlertTriangle } from 'lucide-react'
import type { OfficeErrorEntry } from '../../shared/officeTypes'
import { Button } from '@/components/ui/button'
import { formatTime } from './officeLogic'

/** How many failures fit the banner; the rest are one "+N more" line. */
const ERRORS_SHOWN = 3

export interface OfficeErrorsProps {
  /** Newest first (main builds the list that way). */
  readonly errors: readonly OfficeErrorEntry[]
  readonly busy: boolean
  readonly onDismiss: () => Promise<void>
}

export function OfficeErrors({ errors, busy, onDismiss }: OfficeErrorsProps): ReactElement | null {
  if (errors.length === 0) return null
  const shown = errors.slice(0, ERRORS_SHOWN)
  const hidden = errors.length - shown.length

  return (
    <div
      role="alert"
      data-office-errors=""
      className="shrink-0 border-b border-destructive/40 bg-destructive/10 px-4 py-2"
    >
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-destructive" aria-hidden="true" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="text-[11px] font-medium text-destructive">Office reported a problem</p>
          <ul className="flex flex-col gap-0.5">
            {shown.map((entry): ReactElement => {
              const time = formatTime(entry.at)
              return (
                <li key={entry.id} data-office-error-entry={entry.id} className="text-[11px] text-destructive">
                  <span className="font-medium">{entry.where}:</span> {entry.message}
                  {time.length > 0 ? (
                    <span className="ml-1.5 tabular-nums text-destructive/70">{time}</span>
                  ) : null}
                </li>
              )
            })}
          </ul>
          {hidden > 0 ? (
            <p className="text-[11px] text-destructive/80">+{hidden} more</p>
          ) : null}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-office-dismiss-errors=""
          className="shrink-0 text-destructive hover:bg-destructive/15 hover:text-destructive"
          disabled={busy}
          onClick={(): void => {
            void onDismiss()
          }}
        >
          Dismiss
        </Button>
      </div>
    </div>
  )
}
