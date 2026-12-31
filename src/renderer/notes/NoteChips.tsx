// D148: the note chips a session card shows in its metadata row: the ticket key from the notes' ticket link, the link
// count (tooltip lists them) and a Next step icon whose tooltip is the line itself.
import { Link2, ListTodo } from 'lucide-react'
import type { ReactElement } from 'react'
import type { NoteLink } from '../../shared/types'
import { NOTE_LINK_KIND_LABELS, ticketKeyOf } from '../../shared/noteDetails'
import { Tooltip, TooltipContent, TooltipTrigger } from '../components/ui/tooltip'

export interface NoteChipsProps {
  readonly session: { readonly nextStep?: string; readonly noteLinks?: readonly NoteLink[] }
}

export function NoteChips({ session }: NoteChipsProps): ReactElement | null {
  const ticket = ticketKeyOf(session)
  const links = session.noteLinks ?? []
  const next = (session.nextStep ?? '').trim()
  if (ticket === null && links.length === 0 && next === '') return null
  return (
    <>
      {ticket !== null ? (
        <span
          data-note-ticket-chip={ticket}
          title={`Ticket ${ticket}`}
          className="inline-flex h-4 shrink-0 items-center rounded border border-sidebar-border px-1 text-[10px] font-medium leading-none text-muted-foreground"
        >
          {ticket}
        </span>
      ) : null}
      {links.length > 0 ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              data-note-links-chip={links.length}
              aria-label={`${links.length} link(s) in notes`}
              className="inline-flex shrink-0 items-center gap-0.5 text-[11px] leading-none tabular-nums text-muted-foreground/80"
            >
              <Link2 className="size-3" aria-hidden="true" />
              {links.length}
            </span>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4} className="max-w-xs">
            {links.map((link) => `${NOTE_LINK_KIND_LABELS[link.kind]}: ${link.label}`).join(' · ')}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {next !== '' ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              data-note-next-chip=""
              aria-label={`Next step: ${next}`}
              className="inline-flex shrink-0 items-center text-muted-foreground/80"
            >
              <ListTodo className="size-3" aria-hidden="true" />
            </span>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4} className="max-w-xs">
            Next step: {next}
          </TooltipContent>
        </Tooltip>
      ) : null}
    </>
  )
}
