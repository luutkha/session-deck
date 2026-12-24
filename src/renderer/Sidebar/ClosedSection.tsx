import { ChevronDown, ChevronRight, RotateCcw, Search, Trash2 } from 'lucide-react'
import { useMemo, useState, type ReactElement } from 'react'
import type { Id, Session } from '../../shared/types'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../components/ui/tooltip'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '../components/ui/context-menu'
import { lastPathSegment } from './uiLogic'
import { Input } from '../components/ui/input'
import { ConfirmDialog } from './ConfirmDialog'
import { CLOSED_SEARCH_MIN, closedBulkConfirm, filterClosed, type ClosedBulkAction } from './closedLogic'

export interface ClosedSectionProps {
  readonly sessions: readonly Session[]
  readonly collapsed: boolean
  readonly onToggle: () => void
  readonly onResume: (id: Id) => void
  readonly onRequestDelete: (id: Id) => void
  /** D123 (#16): reopen every shown session (after a confirm). */
  readonly onResumeMany: (ids: readonly Id[]) => void
  /** D123 (#16): delete every shown session forever (after a confirm). */
  readonly onDeleteMany: (ids: readonly Id[]) => void
}

export function ClosedSection(props: ClosedSectionProps): ReactElement {
  const [query, setQuery] = useState('')
  const [pending, setPending] = useState<ClosedBulkAction | null>(null)
  const searchable = props.sessions.length > CLOSED_SEARCH_MIN
  const shown = useMemo(() => filterClosed(props.sessions, searchable ? query : ''), [props.sessions, query, searchable])
  const filtered = searchable && query.trim().length > 0
  const confirm = pending === null ? null : closedBulkConfirm(pending, shown.length, filtered)
  const runPending = (): void => {
    const ids = shown.map((session) => session.id)
    const action = pending
    setPending(null)
    if (ids.length === 0) return
    if (action === 'restore') props.onResumeMany(ids)
    else if (action === 'delete') props.onDeleteMany(ids)
  }
  return (
    <div className="mt-2 flex flex-col gap-1 px-2 pt-1">
      <button
        type="button"
        onClick={props.onToggle}
        aria-expanded={!props.collapsed}
        className="group flex h-7 w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 text-left text-[12px] font-semibold tracking-tight text-muted-foreground hover:bg-worktree-sidebar-accent/40"
      >
        {props.collapsed ? (
          <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/70" aria-hidden="true" />
        ) : (
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground/70" aria-hidden="true" />
        )}
        <span className="flex-1 truncate">Closed</span>
        <Badge
          variant="secondary"
          className="ml-auto h-4 min-w-[1rem] rounded-full px-1 text-[10px] font-medium leading-none text-muted-foreground/70"
        >
          {props.sessions.length}
        </Badge>
      </button>
      {!props.collapsed && (
        <div className="flex items-center gap-1 pl-2" data-closed-tools="">
          {searchable && (
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-1.5 size-3 -translate-y-1/2 text-muted-foreground/70" aria-hidden="true" />
              <Input
                type="search"
                value={query}
                onChange={(event): void => setQuery(event.target.value)}
                onKeyDown={(event): void => {
                  if (event.key === 'Escape' && query !== '') {
                    event.stopPropagation()
                    setQuery('')
                  }
                }}
                placeholder="Search closed"
                aria-label="Search closed sessions"
                data-closed-search=""
                className="h-6 pl-5 text-[12px]"
              />
            </div>
          )}
          <div className={searchable ? 'flex shrink-0 items-center gap-0.5' : 'ml-auto flex shrink-0 items-center gap-0.5'}>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={shown.length === 0}
              onClick={(): void => setPending('restore')}
              data-closed-restore-all=""
              className="h-6 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
            >
              Restore all
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={shown.length === 0}
              onClick={(): void => setPending('delete')}
              data-closed-delete-all=""
              className="h-6 px-1.5 text-[11px] text-muted-foreground hover:bg-destructive/20 hover:text-destructive"
            >
              Delete all
            </Button>
          </div>
        </div>
      )}
      {!props.collapsed && filtered && shown.length === 0 && (
        <p className="pl-3 text-[11px] text-muted-foreground/70" data-closed-no-match="">No closed session matches.</p>
      )}
      {!props.collapsed && (
        <div className="flex max-h-[40vh] flex-col gap-1 overflow-y-auto pl-2">
          {shown.map((session) => (
            <ClosedCard
              key={session.id}
              session={session}
              onResume={props.onResume}
              onRequestDelete={props.onRequestDelete}
            />
          ))}
        </div>
      )}
      {confirm !== null && (
        <ConfirmDialog
          title={confirm.title}
          message={confirm.message}
          confirmLabel={confirm.confirmLabel}
          onConfirm={runPending}
          onCancel={(): void => setPending(null)}
        />
      )}
    </div>
  )
}

interface ClosedCardProps {
  readonly session: Session
  readonly onResume: (id: Id) => void
  readonly onRequestDelete: (id: Id) => void
}

function ClosedCard(props: ClosedCardProps): ReactElement {
  const { session } = props
  const folder = lastPathSegment(session.cwd)
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          data-closed-card={session.id}
          className="group/closed flex flex-col gap-1 rounded-lg border border-transparent px-2 py-1.5 opacity-70 hover:opacity-100"
          onDoubleClick={(): void => props.onResume(session.id)}
        >
      <div className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden="true"
          className="inline-block size-2 shrink-0 rounded-full border border-muted-foreground/40 bg-transparent"
        />
        <span className="flex-1 truncate text-[13px] font-medium tracking-tight text-muted-foreground">
          {session.name}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`Resume ${session.name}`}
                onClick={(): void => props.onResume(session.id)}
                className="size-5 text-muted-foreground hover:bg-worktree-sidebar-accent/80 hover:text-foreground"
              >
                <RotateCcw className="size-3" aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              Resume session
            </TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`Delete ${session.name}`}
                onClick={(): void => props.onRequestDelete(session.id)}
                className="size-5 text-muted-foreground hover:bg-destructive/20 hover:text-destructive"
              >
                <Trash2 className="size-3" aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              Delete
            </TooltipContent>
          </Tooltip>
        </div>
      </div>
      {folder.length > 0 && (
        <div className="flex min-w-0 items-center gap-1 text-[11px]">
          <span className="truncate text-muted-foreground/70" title={session.cwd}>
            {folder}
          </span>
        </div>
      )}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-[8rem]">
        <ContextMenuItem onSelect={(): void => props.onResume(session.id)}>
          <RotateCcw className="size-3.5" aria-hidden="true" />
          <span>Resume</span>
        </ContextMenuItem>
        <ContextMenuItem variant="destructive" onSelect={(): void => props.onRequestDelete(session.id)}>
          <Trash2 className="size-3.5" aria-hidden="true" />
          <span>Delete</span>
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}