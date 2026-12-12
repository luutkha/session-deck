import type { ReactElement } from 'react'
import { SquareTerminal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { modChord } from './modLabel'

export interface EmptyStateProps {
  readonly onNewSession: () => void
  /** Defaults are the Ops copy. */
  readonly title?: string
  readonly description?: string
  readonly buttonLabel?: string
  /** D142: an error line under the button (e.g. adding a repository failed). */
  readonly note?: string | null
}

const OPS_TITLE = 'No open sessions'
const OPS_BUTTON = 'New session'

function defaultOpsDescription(): string {
  return `Pick a session in the sidebar, or press ${modChord('Shift+N')} to start a new one.`
}

export function EmptyState({
  onNewSession,
  title = OPS_TITLE,
  description = defaultOpsDescription(),
  buttonLabel = OPS_BUTTON,
  note = null
}: EmptyStateProps): ReactElement {
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-4 p-6 text-center">
      <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground">
        <SquareTerminal size={16} aria-hidden="true" />
      </div>
      <div className="flex flex-col items-center gap-1">
        <p className="text-sm font-medium text-foreground">{title}</p>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <Button onClick={onNewSession}>{buttonLabel}</Button>
      {note !== null ? <p role="alert" className="max-w-md text-xs text-destructive">{note}</p> : null}
      <p className="text-[11px] text-muted-foreground/70" data-empty-shortcuts-hint="">
        Press {modChord('/')} for all keyboard shortcuts.
      </p>
    </div>
  )
}
