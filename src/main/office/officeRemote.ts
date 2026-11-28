// Office mode (D104): the phone answers page. A small HTTP server on the local network lists the open Question hub
// questions and takes structured answers through the same path as the desktop hub. The page is one token-guarded link
// (no script, no external asset); all IO comes in through deps, so tests never open a port.
import { timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { Socket } from 'node:net'
import { errorMessage } from '../../shared/guards'
import type { OfficeAnswerInput, OfficeQuestion, OfficeQuestionOption, OfficeRemoteView } from '../../shared/officeTypes'

export type RemoteHandler = (request: RemoteRequest) => Promise<RemoteResponse>

export interface RemoteRequest {
  readonly method: string
  readonly url: string
  readonly body: string
}

export interface RemoteResponse {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly body: string
}

export interface RemoteServer {
  listen(port: number, host: string): Promise<void>
  close(): Promise<void>
}

export interface OfficeRemoteDeps {
  /** Open questions only (the Question hub's own filter). */
  readonly listOpen: () => Promise<readonly OfficeQuestion[]>
  /** The desktop hub's answer path; throws a plain Error on a bad answer. */
  readonly answer: (answers: readonly OfficeAnswerInput[]) => Promise<void>
  readonly taskTitle: (taskId: string) => string | undefined
  /** At least 32 url-safe characters, made by the caller and kept on disk so the link stays valid. */
  readonly token: string
  /** IPv4 LAN addresses (the caller filters os.networkInterfaces); used as they are. */
  readonly addresses: () => readonly string[]
  /** Injected so tests never open a port. */
  readonly createServer: (handler: RemoteHandler) => RemoteServer
  readonly onError: (message: string) => void
}

export interface OfficeRemote {
  /** Listens on 0.0.0.0:port; a failure is kept in view().error and rethrown. */
  start(port: number): Promise<void>
  stop(): Promise<void>
  /** { enabled: running, urls: one link per address, error? }. */
  view(): OfficeRemoteView
  /** Exposed for tests. */
  readonly handle: RemoteHandler
}

/** A phone page is small; a bigger body is refused before it reaches the handler. */
export const REMOTE_BODY_MAX = 64 * 1024
/** D104: 32 random bytes as base64url (43 characters). */
const REMOTE_TOKEN_BYTES = 32
const HTML_TYPE = 'text/html; charset=utf-8'
const TEXT_TYPE = 'text/plain; charset=utf-8'

// Every response carries these, the 403 included: a page about the office never sits in a cache or leaks a referrer.
const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'"
}

const PAGE_CSS = `:root { color-scheme: dark; }
* { box-sizing: border-box; }
body { margin: 0; padding: 16px; font: 16px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; background: #111418; color: #e8eaed; }
main { max-width: 640px; margin: 0 auto; }
h1 { font-size: 1.3rem; margin: 0 0 16px; }
h2 { font-size: 1.05rem; margin: 0 0 12px; color: #9fb3c8; word-break: break-word; }
form { background: #1a2027; border: 1px solid #2b3440; border-radius: 12px; padding: 16px; margin: 0 0 16px; }
.q { padding: 12px 0; border-top: 1px solid #2b3440; }
.q:first-of-type { border-top: 0; padding-top: 0; }
.text { margin: 0 0 6px; font-weight: 600; }
.ctx { margin: 0 0 10px; color: #9aa7b4; font-size: .9rem; white-space: pre-wrap; }
.opt { display: flex; gap: 10px; align-items: flex-start; padding: 8px 0; }
.opt input { margin: 3px 0 0; width: 20px; height: 20px; flex: none; }
.body { flex: 1; min-width: 0; }
.label { display: block; }
.desc { display: block; color: #9aa7b4; font-size: .85rem; }
.rec { display: inline-block; margin-top: 4px; color: #7dd3a0; font-size: .8rem; border: 1px solid #2f6b4b; border-radius: 999px; padding: 1px 8px; }
textarea, .other input { width: 100%; padding: 10px; border-radius: 8px; border: 1px solid #39434f; background: #0f1318; color: inherit; font: inherit; }
.other { display: block; margin-top: 8px; }
.other span { display: block; margin-bottom: 6px; color: #9aa7b4; font-size: .9rem; }
button { width: 100%; margin-top: 12px; padding: 12px; border: 0; border-radius: 10px; background: #2f7cf6; color: #fff; font: inherit; font-weight: 600; }
.banner { padding: 10px 12px; border-radius: 10px; margin: 0 0 16px; }
.ok { background: #14361f; color: #8ce7a8; }
.err { background: #3a1a1f; color: #f3a2ad; }`

function response(status: number, headers: Readonly<Record<string, string>>, body: string): RemoteResponse {
  return { status, headers, body }
}

function page(status: number, body: string): RemoteResponse {
  return response(status, { 'Content-Type': HTML_TYPE, ...SECURITY_HEADERS }, body)
}

/** A short page with one line: nothing of the questions is rendered on a refusal. */
function plainPage(title: string, text: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
</head>
<body><p>${escapeHtml(text)}</p></body>
</html>
`
}

/** Everything the page prints goes through here: question text, context, labels and titles are not trusted. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function fieldName(questionId: string, field: 'sel' | 'text'): string {
  return `q.${questionId}.${field}`
}

/** True only for an equal-length match: a shorter or longer token never reaches timingSafeEqual. */
function sameToken(expected: string, given: string | null): boolean {
  if (given === null) return false
  const wanted = Buffer.from(expected, 'utf8')
  const got = Buffer.from(given, 'utf8')
  return wanted.length === got.length && timingSafeEqual(wanted, got)
}

function recommendedMark(recommended: boolean): string {
  return recommended ? ' <span class="rec">recommended</span>' : ''
}

function optionHtml(question: OfficeQuestion, option: OfficeQuestionOption, type: 'radio' | 'checkbox'): string {
  const id = escapeHtml(question.id)
  const checked = question.recommended === option.id ? ' checked' : ''
  const description =
    option.description !== undefined && option.description.length > 0
      ? `<span class="desc">${escapeHtml(option.description)}</span>`
      : ''
  return `<label class="opt"><input type="${type}" name="q.${id}.sel" value="${escapeHtml(option.id)}"${checked}>
<span class="body"><span class="label">${escapeHtml(option.label)}${recommendedMark(question.recommended === option.id)}</span>${description}</span></label>`
}

function confirmHtml(question: OfficeQuestion, value: 'yes' | 'no', label: string): string {
  const id = escapeHtml(question.id)
  const checked = question.recommended === value ? ' checked' : ''
  return `<label class="opt"><input type="radio" name="q.${id}.sel" value="${value}"${checked}>
<span class="body"><span class="label">${label}${recommendedMark(question.recommended === value)}</span></span></label>`
}

/** One question as its form control: radio, checkboxes, yes/no radios or a textarea, plus "Other" when allowed. */
function questionHtml(question: OfficeQuestion): string {
  const kind = question.kind ?? 'text'
  const id = escapeHtml(question.id)
  const parts: string[] = ['<div class="q">']
  parts.push(`<p class="text">${escapeHtml(question.text)}</p>`)
  if (question.context.trim().length > 0) parts.push(`<p class="ctx">${escapeHtml(question.context)}</p>`)

  if (kind === 'single' || kind === 'multi') {
    const type = kind === 'single' ? 'radio' : 'checkbox'
    for (const option of question.options ?? []) parts.push(optionHtml(question, option, type))
    if (question.allowOther === true) {
      parts.push(
        `<label class="other"><span>Other</span><input type="text" name="q.${id}.text" placeholder="Type another answer"></label>`
      )
    }
  } else if (kind === 'confirm') {
    parts.push(confirmHtml(question, 'yes', 'Yes'))
    parts.push(confirmHtml(question, 'no', 'No'))
  } else {
    parts.push(`<textarea name="q.${id}.text" rows="3" placeholder="Your answer"></textarea>`)
  }
  parts.push('</div>')
  return parts.join('\n')
}

interface TaskGroup {
  readonly task: string
  readonly questions: OfficeQuestion[]
}

/** Open questions grouped by task, first appearance first (one card and one form per task). */
function groupByTask(questions: readonly OfficeQuestion[]): readonly TaskGroup[] {
  const groups: TaskGroup[] = []
  const byTask = new Map<string, TaskGroup>()
  for (const question of questions) {
    const existing = byTask.get(question.task)
    if (existing !== undefined) {
      existing.questions.push(question)
      continue
    }
    const group: TaskGroup = { task: question.task, questions: [question] }
    byTask.set(question.task, group)
    groups.push(group)
  }
  return groups
}

interface PageInput {
  readonly questions: readonly OfficeQuestion[]
  readonly titleFor: (taskId: string) => string | undefined
  readonly token: string
  readonly ok: boolean
  /** '' = no error banner. */
  readonly error: string
}

function renderPage(input: PageInput): string {
  const groups = groupByTask(input.questions)
  const parts: string[] = [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>Office questions</title>',
    `<style>${PAGE_CSS}</style>`,
    '</head>',
    '<body>',
    '<main>',
    '<h1>Questions for you</h1>'
  ]
  if (input.ok) parts.push('<p class="banner ok" role="status">Answers sent</p>')
  if (input.error.length > 0) parts.push(`<p class="banner err" role="alert">${escapeHtml(input.error)}</p>`)
  if (groups.length === 0) parts.push('<p>No open questions</p>')

  for (const group of groups) {
    const title = input.titleFor(group.task)
    const heading = title !== undefined && title.trim().length > 0 ? title : group.task
    parts.push('<form method="post" action="/answer">')
    parts.push(`<input type="hidden" name="t" value="${escapeHtml(input.token)}">`)
    parts.push(`<h2>${escapeHtml(heading)}</h2>`)
    for (const question of group.questions) parts.push(questionHtml(question))
    parts.push('<button type="submit">Send answers</button>')
    parts.push('</form>')
  }

  parts.push('</main>', '</body>', '</html>')
  return `${parts.join('\n')}\n`
}

/** One answer per open question present in the form; ids that are not open are ignored (and the hub refuses none). */
function answersFrom(questions: readonly OfficeQuestion[], form: URLSearchParams): readonly OfficeAnswerInput[] {
  const answers: OfficeAnswerInput[] = []
  for (const question of questions) {
    const selectedKey = fieldName(question.id, 'sel')
    const textKey = fieldName(question.id, 'text')
    if (!form.has(selectedKey) && !form.has(textKey)) continue
    const selected = form
      .getAll(selectedKey)
      .map((id) => id.trim())
      .filter((id) => id.length > 0)
    const text = (form.get(textKey) ?? '').trim()
    // An empty textarea is always posted: a question left blank is not answered, so the others still go through.
    if (selected.length === 0 && text.length === 0) continue
    answers.push({ questionId: question.id, selected, text })
  }
  return answers
}

export function createOfficeRemote(deps: OfficeRemoteDeps): OfficeRemote {
  let server: RemoteServer | null = null
  let running = false
  let port = 0
  let lastError: string | undefined

  const handle: RemoteHandler = async (request) => {
    const target = new URL(request.url, 'http://office.local')
    const method = request.method.toUpperCase()
    const isPage = method === 'GET' && target.pathname === '/'
    const isAnswer = method === 'POST' && target.pathname === '/answer'
    if (!isPage && !isAnswer) return page(404, plainPage('Not found', 'Not found.'))

    if (isAnswer) {
      const form = new URLSearchParams(request.body)
      if (!sameToken(deps.token, form.get('t'))) {
        return page(403, plainPage('Not allowed', 'This link is not valid.'))
      }
      let questions: readonly OfficeQuestion[]
      try {
        questions = await deps.listOpen()
      } catch (error) {
        deps.onError(`Phone answers page: ${errorMessage(error)}`)
        return page(500, plainPage('Error', 'Something went wrong.'))
      }
      try {
        const answers = answersFrom(questions, form)
        if (answers.length === 0) throw new Error('Pick or type at least one answer.')
        await deps.answer(answers)
      } catch (error) {
        // The person is still holding the page: show the hub's own words and let them fix the answer.
        return page(
          400,
          renderPage({
            questions,
            titleFor: deps.taskTitle,
            token: deps.token,
            ok: false,
            error: errorMessage(error)
          })
        )
      }
      return response(
        303,
        { Location: `/?t=${encodeURIComponent(deps.token)}&ok=1`, ...SECURITY_HEADERS },
        ''
      )
    }

    if (!sameToken(deps.token, target.searchParams.get('t'))) {
      return page(403, plainPage('Not allowed', 'This link is not valid.'))
    }
    let questions: readonly OfficeQuestion[]
    try {
      questions = await deps.listOpen()
    } catch (error) {
      deps.onError(`Phone answers page: ${errorMessage(error)}`)
      return page(500, plainPage('Error', 'Something went wrong.'))
    }
    return page(
      200,
      renderPage({
        questions,
        titleFor: deps.taskTitle,
        token: deps.token,
        ok: target.searchParams.get('ok') === '1',
        error: ''
      })
    )
  }

  async function dropServer(): Promise<void> {
    const current = server
    server = null
    running = false
    if (current === null) return
    try {
      await current.close()
    } catch (error) {
      deps.onError(`Phone answers page could not stop: ${errorMessage(error)}`)
    }
  }

  return {
    handle,

    async start(nextPort: number): Promise<void> {
      // A second start replaces the running server: one page, one port.
      if (server !== null) await dropServer()
      const created = deps.createServer(handle)
      try {
        await created.listen(nextPort, '0.0.0.0')
      } catch (error) {
        lastError = `Phone answers page could not start on port ${nextPort}: ${errorMessage(error)}`
        deps.onError(lastError)
        throw error
      }
      server = created
      running = true
      port = nextPort
      lastError = undefined
    },

    stop: dropServer,

    view(): OfficeRemoteView {
      return {
        enabled: running,
        urls: running ? deps.addresses().map((address) => `http://${address}:${port}/?t=${deps.token}`) : [],
        ...(lastError !== undefined ? { error: lastError } : {})
      }
    }
  }
}

/** Reads a request body up to REMOTE_BODY_MAX; null means it is over the cap (the caller answers 413). */
function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > REMOTE_BODY_MAX) {
        req.removeAllListeners('data')
        req.resume()
        resolve(null)
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(size > REMOTE_BODY_MAX ? null : Buffer.concat(chunks).toString('utf8')))
    req.on('error', () => resolve(null))
  })
}

/** The real node:http adapter: one request in, one response out, and a close that does not wait for phones. */
export function createNodeRemoteServer(handler: RemoteHandler): RemoteServer {
  let server: Server | null = null
  const sockets = new Set<Socket>()

  function write(res: ServerResponse, answer: RemoteResponse): void {
    if (res.writableEnded) return
    res.writeHead(answer.status, answer.headers)
    res.end(answer.body)
  }

  function onRequest(req: IncomingMessage, res: ServerResponse): void {
    readBody(req)
      .then(async (body) => {
        if (body === null) {
          write(res, response(413, { 'Content-Type': TEXT_TYPE, ...SECURITY_HEADERS }, 'Payload too large'))
          return
        }
        write(res, await handler({ method: req.method ?? 'GET', url: req.url ?? '/', body }))
      })
      .catch(() => {
        write(res, response(500, { 'Content-Type': TEXT_TYPE, ...SECURITY_HEADERS }, 'Something went wrong.'))
      })
  }

  return {
    listen(listenPort: number, host: string): Promise<void> {
      return new Promise((resolve, reject) => {
        const created = createServer(onRequest)
        created.on('connection', (socket: Socket) => {
          sockets.add(socket)
          socket.on('close', () => sockets.delete(socket))
        })
        // Also swallows a later server error: the promise is already settled and a crash would lose the page.
        created.once('error', reject)
        created.listen(listenPort, host, () => {
          server = created
          // A later server error (after listen) must not crash the app: the page just stops answering.
          created.on('error', () => undefined)
          resolve()
        })
      })
    },

    close(): Promise<void> {
      return new Promise((resolve) => {
        const current = server
        server = null
        // A phone keeps its connection alive; close() alone would wait on it.
        for (const socket of sockets) socket.destroy()
        sockets.clear()
        if (current === null) {
          resolve()
          return
        }
        current.close(() => resolve())
      })
    }
  }
}

/** D104: the link's token: 32 random bytes as base64url (43 url-safe characters). */
export function newRemoteToken(randomBytes: (n: number) => Buffer): string {
  return randomBytes(REMOTE_TOKEN_BYTES).toString('base64url')
}
