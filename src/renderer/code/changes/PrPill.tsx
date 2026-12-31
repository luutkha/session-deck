// D151: "#12" with the CI state as its colour (sidebar worktree row), and the Changes panel's PR line with Open.
import type { ReactElement } from 'react'
import { ExternalLink, GitPullRequest } from 'lucide-react'
import type { Id } from '../../../shared/types'
import { cn } from '../../lib/utils'
import { PR_TONE_CLASS, prLine, prPill } from './prStatusLogic'
import { useWorktreePr } from './prStatusStore'

export function PrPill({ worktreeId }: { readonly worktreeId: Id }): ReactElement | null {
  const view = prPill(useWorktreePr(worktreeId))
  if (view === null) return null
  return (
    <span data-pr-pill={view.tone} title={view.title} className={cn('ml-1 inline-flex shrink-0 items-center gap-0.5 rounded-sm border px-1 text-[10px] font-medium tabular-nums', PR_TONE_CLASS[view.tone])}>
      <GitPullRequest className="size-2.5" aria-hidden="true" />
      {view.text}
    </span>
  )
}

export function PrLine({ worktreeId }: { readonly worktreeId: Id }): ReactElement | null {
  const status = useWorktreePr(worktreeId)
  const view = prPill(status)
  const text = prLine(status)
  if (view === null || text === null) return null
  return (
    <div data-pr-line={view.tone} title={view.title} className="flex shrink-0 items-center gap-1.5 border-b border-border px-3 py-1 text-[11px]">
      <GitPullRequest className={cn('size-3 shrink-0', PR_TONE_CLASS[view.tone].split(' ').filter((c) => c.startsWith('text-')).join(' '))} aria-hidden="true" />
      <span className={cn('min-w-0 flex-1 truncate', PR_TONE_CLASS[view.tone].split(' ').filter((c) => c.startsWith('text-')).join(' '))}>{text}</span>
      <button type="button" data-pr-open="" className="inline-flex shrink-0 items-center gap-0.5 text-foreground underline-offset-2 hover:underline" onClick={(): void => { void window.api.openWorktreePr(worktreeId).catch(() => undefined) }}>
        Open <ExternalLink className="size-3" aria-hidden="true" />
      </button>
    </div>
  )
}
