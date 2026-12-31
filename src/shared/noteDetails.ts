// D148: the structured parts of a session's Notes panel — the Next step line, link chips (ticket, MR/PR, doc, CI,
// preview, log, file) and the freshness stamp. Pure helpers shared by main (validation, store) and the renderer (UI).

export const NOTE_NEXT_STEP_MAX = 300
export const NOTE_LINKS_MAX = 20
export const NOTE_LINK_ID_MAX = 64
export const NOTE_LINK_LABEL_MAX = 60
export const NOTE_LINK_URL_MAX = 2000
export const NOTE_LINK_FILE_MAX = 400
/** Notes are called stale when the session was active this long after they were last written. */
export const NOTE_STALE_MS = 10 * 60_000

export const NOTE_LINK_KINDS = ['ticket', 'mr', 'doc', 'ci', 'preview', 'log', 'file', 'other'] as const
export type NoteLinkKind = (typeof NOTE_LINK_KINDS)[number]

export const NOTE_LINK_KIND_LABELS: Readonly<Record<NoteLinkKind, string>> = {
  ticket: 'Ticket',
  mr: 'MR / PR',
  doc: 'Doc',
  ci: 'CI',
  preview: 'Preview',
  log: 'Log',
  file: 'File',
  other: 'Other'
}

/** Who last wrote the notes (the Notes panel = the user, Jarvis / an outside MCP agent = the agent). */
export type NoteAuthor = 'user' | 'agent'

export function isNoteLinkKind(value: unknown): value is NoteLinkKind {
  return typeof value === 'string' && (NOTE_LINK_KINDS as readonly string[]).includes(value)
}

/** One Next step line: runs of whitespace (including newlines) become one space, ends trimmed. */
export function cleanNextStep(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim()
}

/** Throws a plain message when the value is not an acceptable Next step line; returns the cleaned line. */
export function validateNextStep(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('Next step must be a string')
  const value = cleanNextStep(raw)
  if (value.length > NOTE_NEXT_STEP_MAX) throw new Error(`Next step too long (max ${NOTE_NEXT_STEP_MAX} characters)`)
  return value
}

/** http(s) URL with a host, no whitespace or control characters. */
export function isHttpUrl(value: string): boolean {
  if (value.length === 0 || value.length > NOTE_LINK_URL_MAX) return false
  if (/[\s\u0000-\u001f\u007f]/.test(value)) return false
  return /^https?:\/\/[^/?#]+[^\s]*$/i.test(value)
}

/** A file reference for a 'file' link: a path (optionally with :line:col), never blank, no control characters. */
export function isNoteFilePath(value: string): boolean {
  if (value.length === 0 || value.length > NOTE_LINK_FILE_MAX) return false
  if (/[\u0000-\u001f\u007f]/.test(value)) return false
  return value.trim().length > 0 && !/^https?:\/\//i.test(value)
}

/** Null when the value fits its kind, otherwise a plain reason for the user. */
export function noteLinkValueProblem(kind: NoteLinkKind, value: string): string | null {
  if (kind === 'file') {
    return isNoteFilePath(value) ? null : `File path must be 1 to ${NOTE_LINK_FILE_MAX} characters without control characters`
  }
  return isHttpUrl(value) ? null : 'URL must start with http:// or https:// (no spaces)'
}

/** Best guess of a link's kind from its value (a path is a file; URLs are recognised by their host/path). */
export function guessLinkKind(value: string): NoteLinkKind {
  const raw = value.trim()
  if (raw.length === 0) return 'other'
  if (!/^https?:\/\//i.test(raw)) return 'file'
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return 'other'
  }
  const host = url.hostname.toLowerCase()
  const path = url.pathname.toLowerCase()
  if (/(^|\.)atlassian\.net$/.test(host)) {
    if (path.includes('/browse/') || url.searchParams.has('selectedIssue')) return 'ticket'
    if (path.includes('/wiki/') || path.includes('/display/')) return 'doc'
    if (path.includes('/pipelines/') || path.includes('/jobs/')) return 'ci'
  }
  if (host === 'linear.app' && path.includes('/issue/')) return 'ticket'
  if (host === 'github.com' || host === 'www.github.com') {
    if (/\/issues\/\d+/.test(path)) return 'ticket'
    if (/\/pull\/\d+/.test(path)) return 'mr'
    if (/\/actions\/runs\//.test(path)) return 'ci'
  }
  if (host === 'gitlab.com' || host.endsWith('.gitlab.com')) {
    if (/\/-\/issues\/\d+/.test(path)) return 'ticket'
    if (path.includes('/-/merge_requests/')) return 'mr'
    if (path.includes('/-/pipelines/') || path.includes('/-/jobs/')) return 'ci'
    if (path.includes('/-/wikis/')) return 'doc'
  }
  if (host.includes('bitbucket.org')) {
    if (path.includes('/issues/')) return 'ticket'
    if (path.includes('/pull-requests/')) return 'mr'
  }
  if (host === 'dev.azure.com' || host.endsWith('.visualstudio.com')) {
    if (path.includes('/pullrequest/')) return 'mr'
    if (path.includes('_build') || path.includes('/pipelines')) return 'ci'
  }
  if (host === 'figma.com' || host === 'www.figma.com' || host === 'notion.so' || host === 'www.notion.so' || host.endsWith('.notion.site') || host === 'docs.google.com' || host.endsWith('.sharepoint.com') || host.includes('confluence') || host === 'miro.com' || host === 'whimsical.com') return 'doc'
  if (host === 'circleci.com' || host.includes('jenkins') || host === 'buildkite.com' || host === 'app.codemagic.io' || host.includes('teamcity') || host === 'travis-ci.com' || host === 'app.travis-ci.com') return 'ci'
  if (host === 'sentry.io' || host.includes('sentry.io') || host.includes('kibana') || host === 'app.datadoghq.com' || host === 'grafana.com' || host.endsWith('.grafana.net') || host.includes('logrocket') || host.includes('elastic.co') || host.includes('cloudwatch')) return 'log'
  if (host === 'localhost' || host === '127.0.0.1' || host.endsWith('.vercel.app') || host.endsWith('.netlify.app') || host.endsWith('.pages.dev') || host.endsWith('.surge.sh') || host.endsWith('.ngrok.io') || host.endsWith('.ngrok-free.app') || host.endsWith('.onrender.com') || host.endsWith('.up.railway.app') || host.endsWith('.fly.dev')) return 'preview'
  return 'other'
}

const TICKET_KEY_RE = /\b([A-Z][A-Z0-9]+-\d+)\b/

/** The issue key (e.g. JIRA-142) in a label or URL, or null. */
export function ticketKeyFromText(text: string): string | null {
  let decoded = text
  try {
    decoded = decodeURIComponent(text)
  } catch {
    /* keep the raw text */
  }
  const browse = /\/browse\/([A-Z][A-Z0-9]+-\d+)/.exec(decoded)
  if (browse !== null) return browse[1]
  const selected = /[?&]selectedIssue=([A-Z][A-Z0-9]+-\d+)/.exec(decoded)
  if (selected !== null) return selected[1]
  const match = TICKET_KEY_RE.exec(decoded)
  return match === null ? null : match[1]
}

/** A ticket key taken from the session's ticket links (label, then URL). */
export function ticketKeyOf(session: { readonly noteLinks?: readonly { readonly kind: string; readonly label: string; readonly url: string }[] }): string | null {
  for (const link of session.noteLinks ?? []) {
    if (link.kind !== 'ticket') continue
    const key = ticketKeyFromText(link.label) ?? ticketKeyFromText(link.url)
    if (key !== null) return key
  }
  return null
}

/** Throws `Invalid links: <reason>` unless the list is valid; returns trimmed, normalized links. */
export function validateNoteLinks(raw: unknown): readonly { readonly id: string; readonly kind: NoteLinkKind; readonly label: string; readonly url: string }[] {
  const bad = (reason: string): Error => new Error(`Invalid links: ${reason}`)
  if (!Array.isArray(raw)) throw bad('must be an array')
  const list: unknown[] = raw
  if (list.length > NOTE_LINKS_MAX) throw bad(`at most ${NOTE_LINKS_MAX} links`)
  const seen = new Set<string>()
  return list.map((item, index) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw bad(`item ${index} must be an object`)
    const obj = item as Record<string, unknown>
    const id = obj.id
    if (typeof id !== 'string' || id.length === 0 || id.length > NOTE_LINK_ID_MAX) {
      throw bad(`item ${index} id must be a non-empty string up to ${NOTE_LINK_ID_MAX} characters`)
    }
    if (seen.has(id)) throw bad(`duplicate id "${id}"`)
    seen.add(id)
    if (!isNoteLinkKind(obj.kind)) throw bad(`item ${index} kind must be one of ${NOTE_LINK_KINDS.join(', ')}`)
    const kind = obj.kind
    if (typeof obj.label !== 'string') throw bad(`item ${index} label must be a string`)
    const label = obj.label.trim()
    if (label.length < 1 || label.length > NOTE_LINK_LABEL_MAX) {
      throw bad(`item ${index} label must be 1 to ${NOTE_LINK_LABEL_MAX} characters`)
    }
    if (typeof obj.url !== 'string') throw bad(`item ${index} value must be a string`)
    const url = obj.url.trim()
    const problem = noteLinkValueProblem(kind, url)
    if (problem !== null) throw bad(`item ${index} ${problem}`)
    return { id, kind, label, url }
  })
}

/** Parses a stored links list leniently: a bad whole list or a bad item is dropped, never fatal. */
export function parseStoredNoteLinks(raw: unknown): readonly { readonly id: string; readonly kind: NoteLinkKind; readonly label: string; readonly url: string }[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const valid: { readonly id: string; readonly kind: NoteLinkKind; readonly label: string; readonly url: string }[] = []
  const seen = new Set<string>()
  for (const item of raw.slice(0, NOTE_LINKS_MAX)) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue
    const obj = item as Record<string, unknown>
    const id = obj.id
    if (typeof id !== 'string' || id.length === 0 || id.length > NOTE_LINK_ID_MAX || seen.has(id)) continue
    if (!isNoteLinkKind(obj.kind) || typeof obj.label !== 'string' || typeof obj.url !== 'string') continue
    const label = obj.label.trim()
    const url = obj.url.trim()
    if (label.length < 1 || label.length > NOTE_LINK_LABEL_MAX) continue
    if (noteLinkValueProblem(obj.kind, url) !== null) continue
    seen.add(id)
    valid.push({ id, kind: obj.kind, label, url })
  }
  return valid.length > 0 ? valid : undefined
}
