import { LayoutDashboard, Plus, Search } from 'lucide-react'
import { useEffect, useRef, type ReactElement } from 'react'
import type { Id } from '../../shared/types'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '../components/ui/tooltip'
import { cn } from '../lib/utils'
import { comboParts, useShortcutHint } from '../shortcuts/useShortcutHint'
import { modChord } from '../shell/modLabel'

export interface SidebarNavProps {
  readonly searchOpen: boolean
  readonly searchValue: string
  readonly onToggleSearch: () => void
  readonly onSearchChange: (value: string) => void
  readonly onClearSearch: () => void
  readonly onNewSession: (groupId?: Id | null) => void
  /** Opens the Hub board (sessions by status). Omitted = no Hub entry. */
  readonly onOpenHub?: () => void
  readonly hubActive?: boolean
  /** D132: bump (with search open) to re-focus the search field. */
  readonly focusSearchEpoch?: number
}

/** Small keycap chips for the New session row (matches the old look, uses Cmd on Mac). */
function ShortcutChips({ parts, ...rest }: { readonly parts: readonly string[]; readonly 'data-new-session-keys'?: string }): ReactElement {
  // D151 (#27): text-muted-foreground, not a faded sidebar colour, so the chips pass the contrast check.
  return (
    <span className="ml-auto inline-flex items-center gap-0.5 text-[10px] text-muted-foreground" {...rest}>
      {parts.map((part, index) => (
        <span key={`${part}-${String(index)}`} className="inline-flex items-center gap-0.5">
          {index > 0 ? <span className="text-[9px]">+</span> : null}
          <span className="rounded border border-sidebar-border/80 bg-worktree-sidebar-accent px-1 py-px text-[9px] tracking-tight shadow-none">
            {part}
          </span>
        </span>
      ))}
    </span>
  )
}

export function SidebarNav(props: SidebarNavProps): ReactElement {
  // D151 (#30): the key chips follow Settings > Shortcuts (Cmd on macOS by default).
  const newSessionKeys = comboParts(useShortcutHint('newSession'))
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect((): void => {
    if (props.searchOpen) {
      inputRef.current?.focus()
    }
  }, [props.searchOpen, props.focusSearchEpoch])

  return (
    <div className="flex flex-col gap-0.5 px-2 pt-2 pb-1">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={(): void => props.onNewSession()}
            className="h-7 w-full justify-start gap-2 rounded-md px-2 py-1.5 text-[13px] font-medium tracking-tight text-sidebar-foreground/70 hover:bg-worktree-sidebar-accent hover:text-worktree-sidebar-accent-foreground"
          >
            <Plus className="size-4 shrink-0 text-sidebar-foreground/40" strokeWidth={1.75} aria-hidden="true" />
            <span className="flex-1 text-left">New session</span>
            <ShortcutChips parts={newSessionKeys} data-new-session-keys="" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={6}>
          New session ({newSessionKeys.join('+')})
        </TooltipContent>
      </Tooltip>
      {props.onOpenHub !== undefined && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={props.onOpenHub}
              aria-label="Open Hub"
              aria-pressed={props.hubActive === true}
              className={cn(
                'h-7 w-full justify-start gap-2 rounded-md px-2 py-1.5 text-[13px] font-medium tracking-tight hover:bg-worktree-sidebar-accent hover:text-worktree-sidebar-accent-foreground',
                props.hubActive === true ? 'bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground' : 'text-sidebar-foreground/70'
              )}
            >
              <LayoutDashboard className="size-4 shrink-0 text-sidebar-foreground/40" strokeWidth={1.75} aria-hidden="true" />
              <span className="flex-1 text-left">Hub</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={6}>
            Hub ({modChord('Shift+U')})
          </TooltipContent>
        </Tooltip>
      )}
      <div
        className={
          props.searchOpen
            ? 'flex items-center gap-2 rounded-md bg-worktree-sidebar-accent/50 px-2 py-1.5 text-[13px]'
            : 'hidden'
        }
      >
        <Search className="size-4 shrink-0 text-sidebar-foreground/40" strokeWidth={1.75} aria-hidden="true" />
        <Input
          ref={inputRef}
          value={props.searchValue}
          onChange={(event): void => props.onSearchChange(event.target.value)}
          onKeyDown={(event): void => {
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              props.onClearSearch()
            }
          }}
          placeholder="Search sessions"
          aria-label="Search sessions"
          className="h-6 border-0 bg-transparent px-0 py-0 text-[13px] shadow-none focus-visible:ring-0 focus-visible:ring-offset-0"
        />
      </div>
      {!props.searchOpen && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={props.onToggleSearch}
              aria-label="Search sessions"
              className="h-7 w-full justify-start gap-2 rounded-md px-2 py-1.5 text-[13px] font-medium tracking-tight text-sidebar-foreground/70 hover:bg-worktree-sidebar-accent hover:text-worktree-sidebar-accent-foreground"
            >
              <Search className="size-4 shrink-0 text-sidebar-foreground/40" strokeWidth={1.75} aria-hidden="true" />
              <span className="flex-1 text-left">Search</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={6}>
            Search sessions ({modChord('E')})
          </TooltipContent>
        </Tooltip>
      )}
    </div>
  )
}
