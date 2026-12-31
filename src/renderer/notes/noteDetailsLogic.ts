// D148: renderer-side rules for the structured session notes (Next step, link chips, freshness) and the pure
// helpers behind the Notes panel, the session cards and the sidebar search. No React, DOM or IPC.
import type { NoteLink, Session } from '../../shared/types'
import type { NoteAuthor } from '../../shared/noteDetails'
import { NOTE_LINK_KIND_LABELS, NOTE_STALE_MS, ticketKeyOf } from '../../shared/noteDetails'
import { relativeTime } from '../state/formatTime'
import { lastPathSegment } from '../Sidebar/uiLogic'

export interface NoteChipData {
  readonly nextStep?: string
  readonly noteLinks?: readonly NoteLink[]
}

/** True when two sessions would draw the same note chips (Next step tooltip, links count, ticket key). */
export function sameNoteChipData(a: NoteChipData, b: NoteChipData): boolean {
  if ((a.nextStep ?? '') !== (b.nextStep ?? '')) return false
  const left = a.noteLinks ?? []
  const right = b.noteLinks ?? []
  if (left.length !== right.length) return false
  return left.every((link, index) => {
    const other = right[index]
    return link.id === other.id && link.kind === other.kind && link.label === other.label && link.url === other.url
  })
}

/** "just now" / "5m ago" / "2h ago" / "3d ago" for the freshness line. */
export function agoLabel(now: number, at: number): string {
  const rel = relativeTime(now, at)
  if (rel === '') return ''
  return rel === 'now' ? 'just now' : `${rel} ago`
}

/** "Updated by agent 12m ago" / "Updated by you just now"; null until a write was recorded. */
export function noteFreshnessText(
  session: { readonly notesUpdatedAt?: number; readonly notesUpdatedBy?: NoteAuthor },
  now: number
): string | null {
  if (session.notesUpdatedAt === undefined) return null
  const who = session.notesUpdatedBy === 'agent' ? 'agent' : session.notesUpdatedBy === 'user' ? 'you' : 'someone'
  const ago = agoLabel(now, session.notesUpdatedAt)
  return ago === '' ? `Updated by ${who}` : `Updated by ${who} ${ago}`
}

/** D148: the session was active at least NOTE_STALE_MS after its notes were last written (the note may be out of date). */
export function isNotesStale(session: { readonly lastActiveAt?: number; readonly notesUpdatedAt?: number }): boolean {
  if (session.lastActiveAt === undefined || session.notesUpdatedAt === undefined) return false
  return session.lastActiveAt - session.notesUpdatedAt >= NOTE_STALE_MS
}

/** Sidebar / Hub search match on the note details: Next step, free-text notes, link labels, URLs, kinds, ticket key. */
export function noteDetailsMatchQuery(
  session: NoteChipData & { readonly notes?: string },
  query: string
): boolean {
  const needle = query.trim().toLowerCase()
  if (needle.length === 0) return false
  const haystack: string[] = []
  if (session.nextStep !== undefined) haystack.push(session.nextStep)
  if (session.notes !== undefined) haystack.push(session.notes)
  for (const link of session.noteLinks ?? []) haystack.push(link.label, link.url, NOTE_LINK_KIND_LABELS[link.kind])
  const ticket = ticketKeyOf(session)
  if (ticket !== null) haystack.push(ticket)
  return haystack.some((part) => part.toLowerCase().includes(needle))
}

/** Whether Copy handoff has anything to put in the clipboard. */
export function hasHandoffContent(
  session: { readonly nextStep?: string; readonly notes?: string; readonly noteLinks?: readonly NoteLink[]; readonly checklist?: readonly unknown[] }
): boolean {
  return (
    (session.nextStep ?? '').trim().length > 0 ||
    (session.notes ?? '').trim().length > 0 ||
    (session.noteLinks ?? []).length > 0 ||
    (session.checklist ?? []).length > 0
  )
}

/** D148: the compact markdown block Copy handoff puts on the clipboard (session, branch, next step, links, todo, notes). */
export function handoffMarkdown(session: Session, branch: string | null): string {
  const lines: string[] = [`# ${session.name}`, '']
  if (branch !== null && branch.length > 0) lines.push(`Branch: ${branch}`)
  lines.push(`Folder: ${session.cwd}`)
  const next = (session.nextStep ?? '').trim()
  if (next.length > 0) lines.push(`Next step: ${next}`)
  const links = session.noteLinks ?? []
  if (links.length > 0) {
    lines.push('', '## Links')
    for (const link of links) lines.push(`- [${NOTE_LINK_KIND_LABELS[link.kind]}] ${link.label}: ${link.url}`)
  }
  const checklist = session.checklist ?? []
  if (checklist.length > 0) {
    lines.push('', '## Todo')
    for (const item of checklist) lines.push(`- [${item.done ? 'x' : ' '}] ${item.text}`)
  }
  const notes = (session.notes ?? '').trim()
  if (notes.length > 0) lines.push('', '## Notes', notes)
  return `${lines.join('\n')}\n`
}

export interface RepoLookup {
  readonly repos?: readonly { readonly id: string; readonly name: string }[]
  readonly worktrees?: readonly { readonly id: string; readonly repoId: string }[]
}

/** The repo name for a Code worktree session, else the session folder's last segment. */
export function repoLabelFor(session: Pick<Session, 'cwd' | 'worktreeId'>, data: RepoLookup | null | undefined): string {
  if (data !== null && data !== undefined && session.worktreeId !== undefined) {
    const worktree = (data.worktrees ?? []).find((item) => item.id === session.worktreeId)
    const repo = worktree === undefined ? undefined : (data.repos ?? []).find((item) => item.id === worktree.repoId)
    if (repo !== undefined) return repo.name
  }
  return lastPathSegment(session.cwd)
}
