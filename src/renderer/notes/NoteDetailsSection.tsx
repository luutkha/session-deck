// D148: the structured top of a session's Notes panel: Next step line, freshness stamp, link chips (ticket, MR/PR,
// doc, CI, preview, log, file), ticket key, branch + repo and Copy handoff. Renders only; state lives in the hook.
import { Copy, ExternalLink, FileText, GitBranch, Plus, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import type { NoteLink, Session } from '../../shared/types'
import { prChecksMark, prStateLabel, prStatusTitle, prTargetOf, type NoteLinkStatus } from '../../shared/prLink'
import {
  NOTE_LINK_KINDS,
  NOTE_LINK_KIND_LABELS,
  NOTE_LINK_LABEL_MAX,
  NOTE_LINK_URL_MAX,
  NOTE_NEXT_STEP_MAX,
  guessLinkKind,
  noteLinkValueProblem,
  ticketKeyOf,
  type NoteLinkKind
} from '../../shared/noteDetails'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { cn } from '../lib/utils'
import { requestFileView } from '../viewer/previewBus'
import { handoffMarkdown, hasHandoffContent, isNotesStale, noteFreshnessText } from './noteDetailsLogic'
import type { NewNoteLink } from './useSessionNotes'

const CLOCK_TICK_MS = 30_000
const COPIED_MS = 1500
const LINK_STATUS_POLL_MS = 60_000

export interface NoteDetailsSectionProps {
  readonly session: Session
  readonly nextStep: string
  readonly onNextStepChange: (text: string) => void
  readonly onNextStepBlur: () => void
  readonly links: readonly NoteLink[]
  readonly onAddLink: (input: NewNoteLink) => void
  readonly onRemoveLink: (id: string) => void
  readonly branch: string | null
  readonly repoLabel: string
}

export function NoteDetailsSection(props: NoteDetailsSectionProps): ReactElement {
  const { session, nextStep, onNextStepChange, onNextStepBlur, links, onAddLink, onRemoveLink, branch, repoLabel } = props
  const [now, setNow] = useState<number>(() => Date.now())
  const [adding, setAdding] = useState(false)
  const [url, setUrl] = useState('')
  const [label, setLabel] = useState('')
  const [kind, setKind] = useState<NoteLinkKind>('other')
  const [kindTouched, setKindTouched] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState<'handoff' | 'branch' | null>(null)
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [statuses, setStatuses] = useState<Record<string, NoteLinkStatus>>({})
  const statusRequest = useRef(0)

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_TICK_MS)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => () => {
    if (copiedTimer.current !== null) clearTimeout(copiedTimer.current)
  }, [])

  // D149: live PR / MR status for the link chips that point at a GitHub PR or a GitLab MR. Polled every minute while
  // the panel is open, refreshed when the links change, when the window regains focus and when a badge is clicked.
  const prKey = Array.from(new Set(links.filter((link) => prTargetOf(link.url) !== null).map((link) => link.url))).join('\n')

  const refreshStatuses = useCallback(async (): Promise<void> => {
    const urls = prKey.length === 0 ? [] : prKey.split('\n')
    if (urls.length === 0) {
      statusRequest.current++
      setStatuses((prev) => (Object.keys(prev).length === 0 ? prev : {}))
      return
    }
    const ticket = ++statusRequest.current
    try {
      const list = await window.api.sessionLinkStatus(session.id, urls)
      if (statusRequest.current !== ticket) return
      const next: Record<string, NoteLinkStatus> = {}
      for (const status of list) next[status.url] = status
      setStatuses(next)
    } catch {
      // Keep the last known badges; the next refresh tries again.
    }
  }, [session.id, prKey])

  useEffect(() => {
    void refreshStatuses()
    if (prKey.length === 0) return
    const timer = setInterval(() => { void refreshStatuses() }, LINK_STATUS_POLL_MS)
    return () => clearInterval(timer)
  }, [refreshStatuses, prKey])

  useEffect(() => {
    const onFocus = (): void => { void refreshStatuses() }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refreshStatuses])

  const freshness = noteFreshnessText(session, now)
  const stale = isNotesStale(session)
  const ticket = ticketKeyOf(session)
  const handoffReady = hasHandoffContent(session)
  const statusNote = (() => {
    if (prKey.length === 0) return null
    for (const url of prKey.split('\n')) {
      const status = statuses[url]
      if (status !== undefined && !status.ok) return `Live PR/MR status unavailable: ${status.reason ?? 'unknown reason'}`
    }
    return null
  })()

  const changeUrl = useCallback((value: string): void => {
    setUrl(value)
    if (!kindTouched) setKind(guessLinkKind(value.trim()))
  }, [kindTouched])

  function submitLink(): void {
    const value = url.trim()
    const text = label.trim()
    if (text.length === 0 || noteLinkValueProblem(kind, value) !== null) return
    onAddLink({ kind, label: text, url: value })
    setUrl('')
    setLabel('')
    setKind('other')
    setKindTouched(false)
    setAdding(false)
  }

  function openLink(link: NoteLink): void {
    setError(null)
    if (link.kind === 'file') {
      const opened = requestFileView({ sessionId: session.id, text: link.url })
      if (!opened) setError('Could not open this file here.')
      return
    }
    void window.api.openLink(session.id, link.url, false).then(
      (result) => {
        if (!result.ok) setError(result.error ?? 'Could not open this link.')
      },
      () => setError('Could not open this link.')
    )
  }

  function markCopied(which: 'handoff' | 'branch'): void {
    setError(null)
    setCopied(which)
    if (copiedTimer.current !== null) clearTimeout(copiedTimer.current)
    copiedTimer.current = setTimeout(() => setCopied(null), COPIED_MS)
  }

  function copyHandoff(): void {
    if (!handoffReady) return
    const text = handoffMarkdown(session, branch)
    void navigator.clipboard.writeText(text).then(
      () => markCopied('handoff'),
      () => setError('Could not copy to the clipboard.')
    )
  }

  function copyBranch(): void {
    if (branch === null || branch.length === 0) return
    void navigator.clipboard.writeText(branch).then(
      () => markCopied('branch'),
      () => setError('Could not copy to the clipboard.')
    )
  }

  const urlTrim = url.trim()
  const valueProblem = urlTrim.length === 0 ? null : noteLinkValueProblem(kind, urlTrim)
  const canAdd = label.trim().length > 0 && urlTrim.length > 0 && valueProblem === null

  return (
    <section className="flex flex-col gap-3" data-note-details={session.id}>
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <h2 className="text-[13px] font-medium tracking-tight">Next step</h2>
            {ticket !== null ? (
              <span
                data-note-ticket={ticket}
                title={`Ticket ${ticket}`}
                className="inline-flex h-4 shrink-0 items-center rounded border border-sidebar-border px-1 text-[10px] font-medium leading-none text-muted-foreground"
              >
                {ticket}
              </span>
            ) : null}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-note-copy-handoff
            aria-label="Copy handoff"
            title="Copy session, branch, next step, links and todos as markdown"
            disabled={!handoffReady}
            className="shrink-0 text-xs text-muted-foreground"
            onClick={copyHandoff}
          >
            <Copy className="size-3" aria-hidden="true" />
            {copied === 'handoff' ? 'Copied' : 'Copy handoff'}
          </Button>
        </div>
        <Input
          value={nextStep}
          maxLength={NOTE_NEXT_STEP_MAX}
          aria-label="Next step"
          placeholder="What to do next..."
          data-note-next-step=""
          className="h-8 text-sm"
          onChange={(event): void => onNextStepChange(event.target.value)}
          onBlur={onNextStepBlur}
          onKeyDown={(event): void => {
            if (event.key === 'Enter') onNextStepBlur()
          }}
        />
        <div className="flex min-h-4 items-center justify-between gap-2 text-[11px] text-muted-foreground">
          {freshness !== null ? (
            <span data-note-freshness="" className="truncate">{freshness}</span>
          ) : (
            <span aria-hidden="true" />
          )}
          {stale ? (
            <span
              data-note-stale=""
              title="The session was active after these notes were last written"
              className="shrink-0 text-[var(--status-warning)]"
            >
              Changed since
            </span>
          ) : null}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[13px] font-medium tracking-tight">
            Links
            {links.length > 0 ? (
              <span className="ml-1 text-[11px] font-normal tabular-nums text-muted-foreground">{links.length}</span>
            ) : null}
          </h2>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-note-add-link=""
            aria-label="Add link"
            aria-expanded={adding}
            className="shrink-0 text-xs text-muted-foreground"
            onClick={(): void => setAdding((open) => !open)}
          >
            <Plus className="size-3" aria-hidden="true" />
            Add link
          </Button>
        </div>
        {links.length === 0 && !adding ? (
          <p className="text-[11px] text-muted-foreground/80" data-note-links-empty="">
            No links yet. Add a Jira ticket, MR / PR, doc, CI run or file path.
          </p>
        ) : null}
        {links.length > 0 ? (
          <ul className="flex flex-col gap-1" data-note-link-list="">
            {links.map((link) => (
              <li
                key={link.id}
                data-note-link={link.id}
                data-note-link-kind={link.kind}
                className="flex min-w-0 items-center gap-1.5 rounded-md border border-sidebar-border/70 px-1.5 py-1 text-xs"
              >
                <span className={cn('inline-flex h-4 shrink-0 items-center rounded border border-sidebar-border px-1 text-[10px] font-medium leading-none text-muted-foreground')}>
                  {NOTE_LINK_KIND_LABELS[link.kind]}
                </span>
                <button
                  type="button"
                  data-note-link-open=""
                  className="flex min-w-0 flex-1 items-center gap-1 text-left hover:underline"
                  title={link.url}
                  onClick={(): void => openLink(link)}
                >
                  {link.kind === 'file' ? <FileText className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" /> : null}
                  <span className="truncate">{link.label}</span>
                  {link.kind !== 'file' ? <ExternalLink className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" /> : null}
                </button>
                <PrStatusBadge status={statuses[link.url]} onRefresh={(): void => { void refreshStatuses() }} />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  data-note-link-remove=""
                  aria-label={`Remove link ${link.label}`}
                  title="Remove link"
                  className="shrink-0 text-muted-foreground"
                  onClick={(): void => onRemoveLink(link.id)}
                >
                  <X className="size-3" aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        {adding ? (
          <form
            className="flex flex-col gap-1.5 rounded-md border border-sidebar-border p-2"
            data-note-link-form=""
            onSubmit={(event): void => {
              event.preventDefault()
              submitLink()
            }}
          >
            <Input
              value={url}
              maxLength={kind === 'file' ? 400 : NOTE_LINK_URL_MAX}
              aria-label="Link URL or file path"
              placeholder="https://... or src/file.ts:12"
              data-note-link-url=""
              className="h-7 text-xs"
              onChange={(event): void => changeUrl(event.target.value)}
              autoFocus
            />
            <div className="flex gap-1.5">
              <Input
                value={label}
                maxLength={NOTE_LINK_LABEL_MAX}
                aria-label="Link label"
                placeholder="Label (e.g. JIRA-142)"
                data-note-link-label=""
                className="h-7 min-w-0 flex-1 text-xs"
                onChange={(event): void => setLabel(event.target.value)}
              />
              <select
                value={kind}
                aria-label="Link kind"
                data-note-link-kind-select=""
                className="h-7 rounded-md border border-input bg-transparent px-1.5 text-xs"
                onChange={(event): void => {
                  setKind(event.target.value as NoteLinkKind)
                  setKindTouched(true)
                }}
              >
                {NOTE_LINK_KINDS.map((value) => (
                  <option key={value} value={value}>{NOTE_LINK_KIND_LABELS[value]}</option>
                ))}
              </select>
            </div>
            {valueProblem !== null ? (
              <p role="alert" data-note-link-problem="" className="text-[11px] text-destructive">{valueProblem}</p>
            ) : null}
            <div className="flex justify-end gap-1.5">
              <Button type="button" variant="ghost" size="xs" data-note-link-cancel="" onClick={(): void => setAdding(false)}>Cancel</Button>
              <Button type="submit" size="xs" data-note-link-submit="" disabled={!canAdd}>Add</Button>
            </div>
          </form>
        ) : null}
        {statusNote !== null ? (
          <p data-note-link-status-note="" title={statusNote} className="truncate text-[11px] text-muted-foreground/80">
            {statusNote}
          </p>
        ) : null}
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <GitBranch className="size-3" aria-hidden="true" />
          {branch !== null && branch.length > 0 ? (
            <>
              <span data-note-branch="" className="max-w-44 truncate font-mono text-foreground/90">{branch}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                data-note-copy-branch=""
                aria-label="Copy branch name"
                title="Copy branch name"
                className="size-4 text-muted-foreground"
                onClick={copyBranch}
              >
                <Copy className="size-3" aria-hidden="true" />
              </Button>
              {copied === 'branch' ? <span data-note-branch-copied="" className="text-[10px] text-status-success">Copied</span> : null}
            </>
          ) : (
            <span data-note-branch-empty="">No branch</span>
          )}
        </span>
        {repoLabel.length > 0 ? <span data-note-repo="" className="truncate">{repoLabel}</span> : null}
      </div>

      {error !== null ? <p role="alert" data-note-open-error="" className="text-[11px] text-destructive">{error}</p> : null}
    </section>
  )
}

/** D149: the badge colour: a merge is green, failing checks red, running checks amber, anything else muted. */
function prBadgeClass(status: NoteLinkStatus): string {
  if (status.state === 'merged') return 'border-[var(--attn-done)]/50 text-[var(--attn-done)]'
  if (status.checks === 'failing') return 'border-destructive/50 text-destructive'
  if (status.checks === 'pending') return 'border-[var(--status-warning-border)] text-[var(--status-warning)]'
  return 'border-sidebar-border text-muted-foreground'
}

/** D149: live state of one PR / MR link (Open / Draft / Merged / Closed, plus a checks mark); a click refreshes. */
function PrStatusBadge(props: { readonly status: NoteLinkStatus | undefined; readonly onRefresh: () => void }): ReactElement | null {
  const { status, onRefresh } = props
  if (status === undefined || !status.ok || status.state === undefined) return null
  const title = prStatusTitle(status)
  const checks = status.checks ?? 'none'
  return (
    <button
      type="button"
      data-note-link-status=""
      data-pr-state={status.state}
      data-pr-checks={checks}
      title={title}
      aria-label={`${title}. Refresh status`}
      className={cn(
        'inline-flex h-4 shrink-0 items-center gap-0.5 rounded border px-1 text-[10px] font-medium leading-none',
        prBadgeClass(status)
      )}
      onClick={(event): void => {
        event.stopPropagation()
        onRefresh()
      }}
    >
      {prStateLabel(status.state)}
      {checks !== 'none' ? <span aria-hidden="true">{prChecksMark(checks)}</span> : null}
    </button>
  )
}
