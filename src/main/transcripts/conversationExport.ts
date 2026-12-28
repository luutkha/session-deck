// D123 (#17): a session's saved conversation as a Markdown or a self-contained HTML file. The text of every user and
// assistant message (tool calls and tool output are not in the saved text). Pure: main asks where to save it.
import { marked, type Tokens } from 'marked'
import type { TranscriptMessage } from './conversationSearch'

export type ExportFormat = 'markdown' | 'html'

export interface ExportMeta {
  readonly sessionName: string
  readonly agent: string
  readonly folder: string
  readonly exportedAt: number
}

function stamp(at: number | null): string {
  if (at === null) return ''
  const d = new Date(at)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function speaker(role: TranscriptMessage['role'], agent: string): string {
  return role === 'user' ? 'You' : agent === 'opencode' ? 'OpenCode' : agent === 'cursor' ? 'Cursor' : 'Claude'
}

/** A file name from the session name and the day: letters, digits, space, dot, dash, underscore; 80 chars. */
export function exportFileName(meta: ExportMeta, format: ExportFormat): string {
  const safe = meta.sessionName.replace(/[^\p{L}\p{N} ._-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'conversation'
  return `${safe} ${stamp(meta.exportedAt).slice(0, 10)}.${format === 'markdown' ? 'md' : 'html'}`
}

export function conversationMarkdown(messages: readonly TranscriptMessage[], meta: ExportMeta): string {
  const lines = [
    `# ${meta.sessionName}`,
    '',
    `- Agent: ${meta.agent}`,
    `- Folder: \`${meta.folder}\``,
    `- Exported: ${stamp(meta.exportedAt)}`,
    `- Messages: ${String(messages.length)} (text only; tool calls and their output are not included)`,
    ''
  ]
  for (const message of messages) {
    const when = stamp(message.at)
    lines.push('---', '', `### ${speaker(message.role, meta.agent)}${when ? ` · ${when}` : ''}`, '', message.text, '')
  }
  return lines.join('\n')
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c)
}

/** Markdown to HTML where raw HTML in a message is shown as text and only http(s)/mailto links stay links. */
function renderMessage(text: string): string {
  const renderer = new marked.Renderer()
  renderer.html = ({ text: raw }: Tokens.HTML | Tokens.Tag): string => escapeHtml(raw)
  const baseLink = renderer.link.bind(renderer)
  renderer.link = (token: Tokens.Link): string => (/^(https?:|mailto:)/i.test(token.href) ? baseLink(token) : escapeHtml(token.text))
  renderer.image = (token: Tokens.Image): string => escapeHtml(`[image: ${token.text || token.href}]`)
  return marked.parse(text, { renderer, async: false, gfm: true, breaks: true }) as string
}

const STYLE = `
:root{--bg:#ffffff;--fg:#1a1a1a;--muted:#6b6b6b;--card:#f6f6f6;--you:#eef4ff;--border:#e2e2e2;--code:#f0f0f0}
@media (prefers-color-scheme: dark){:root{--bg:#0a0a0a;--fg:#ededed;--muted:#9a9a9a;--card:#151515;--you:#14213a;--border:#2a2a2a;--code:#1d1d1d}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif}
main{max-width:860px;margin:0 auto;padding:32px 16px 64px}h1{font-size:22px;margin:0 0 6px}
.meta{color:var(--muted);font-size:13px;margin:0 0 24px}.meta code{font-size:12px}
.msg{border:1px solid var(--border);background:var(--card);border-radius:10px;padding:12px 16px;margin:12px 0}
.msg.user{background:var(--you)}.who{font-size:12px;font-weight:600;color:var(--muted);margin-bottom:6px}
.msg pre{background:var(--code);padding:10px 12px;border-radius:6px;overflow-x:auto;font-size:13px}
.msg code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px}
.msg :first-child{margin-top:0}.msg :last-child{margin-bottom:0}.msg table{border-collapse:collapse}.msg td,.msg th{border:1px solid var(--border);padding:4px 8px}
a{color:#3b82f6}`

export function conversationHtml(messages: readonly TranscriptMessage[], meta: ExportMeta): string {
  const body = messages.map((message) => {
    const when = stamp(message.at)
    return `<section class="msg ${message.role}"><div class="who">${escapeHtml(speaker(message.role, meta.agent))}${when ? ` · ${escapeHtml(when)}` : ''}</div>${renderMessage(message.text)}</section>`
  }).join('\n')
  return [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">`,
    `<title>${escapeHtml(meta.sessionName)}</title><style>${STYLE}</style></head><body><main>`,
    `<h1>${escapeHtml(meta.sessionName)}</h1>`,
    `<p class="meta">${escapeHtml(meta.agent)} · <code>${escapeHtml(meta.folder)}</code> · exported ${escapeHtml(stamp(meta.exportedAt))} · ${String(messages.length)} messages (text only; tool calls and their output are not included)</p>`,
    body,
    '</main></body></html>',
    ''
  ].join('\n')
}
