// Office mode (D101, D102): the helpers the Office wiring needs but does not want to own: the developer lookup rule
// (pure, so the Tech Lead's name matching is tested apart), the send refusal check (Jarvis reports a trust question as
// text, not as a thrown error), the answer/report/developer-file rules and the real fs/path/ids/timers/MCP-server
// surface the wiring injects. Kept out of officeWiring.ts so that file stays small; tests pass a Partial<OfficeWiringIo>
// to replace any of it.
import { randomBytes, randomUUID } from 'node:crypto'
import { exec } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { copyFile, mkdir, readFile, readdir, stat, unlink } from 'node:fs/promises'
import type { IncomingHttpHeaders } from 'node:http'
import { networkInterfaces } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { errorMessage, isRecord } from '../../shared/guards'
import { createMcpHttpServer } from '../jarvis/mcpHttpServer'
import type { McpTool } from '../jarvis/mcpProtocol'
import type { OfficeDeveloperInfo, OfficeTask } from './officeContract'
import type { Session } from '../../shared/types'
import type {
  OfficeAnswerInput,
  OfficeDeveloperAgent,
  OfficeDeveloperConfig,
  OfficeQuestion,
  OfficeSettingsFile,
  OfficeSubmitOptions,
  OfficeTaskAction,
  OfficeTaskIntent,
  OfficeTaskPriority,
  OfficeTaskTemplate
} from '../../shared/officeTypes'
import {
  OFFICE_ACCEPTANCE_MAX,
  OFFICE_CRITERION_MAX,
  OFFICE_DEVELOPER_AGENTS,
  OFFICE_JIRA_IMPORT_MAX,
  OFFICE_JIRA_TICKET_RE,
  OFFICE_TASK_ACTIONS
} from '../../shared/officeTypes'
import { createNodeRemoteServer, type RemoteHandler, type RemoteServer } from './officeRemote'
import { assertNonEmptyString } from '../app/ipcValidation'
import { writeFileAtomic } from './safeFile'
import {
  DEV_INSTRUCTIONS_MAX,
  defaultOfficeSettings,
  parseDeveloperAgent,
  parseDeveloperConfig,
  parseOfficeSettings,
  serializeOfficeSettings
} from './officeConfigFile'

export type StartServer = (options: {
  readonly token: string
  readonly tools: (headers?: IncomingHttpHeaders) => readonly McpTool[]
}) => Promise<{ readonly port: number; readonly stop: () => Promise<void> }>

/** Everything the wiring must not implement itself: fs, path, ids, timers, the HTTP server. Tests pass fakes. */
export interface OfficeWiringIo {
  readFile(path: string): Promise<string | null>
  /** Synchronous because the knowledge hub / host read the settings inside sync getters. */
  readFileSync(path: string): string | null
  writeFile(path: string, text: string): Promise<void>
  readdir(path: string): Promise<readonly string[]>
  /** true only when a folder exists at the path (a knowledge build scans a folder, not a file). */
  exists(path: string): Promise<boolean>
  /** D120: true only when a FILE exists at the path (worktree setup copies files; `exists` is folders only). */
  fileExists(path: string): Promise<boolean>
  mkdir(path: string): Promise<void>
  /** D120: worktree setup copies the repo's untracked files into a new worktree. */
  copyFile(from: string, to: string): Promise<void>
  /** D120: worktree setup deletes one brief file; a missing file is not an error. */
  removeFile(path: string): Promise<void>
  /** D120: worktree setup runs the repo's own setup command (with a shell, as the person wrote it). */
  runCommand(command: string, cwd: string, timeoutMs: number): Promise<{ readonly code: number; readonly output: string }>
  writeFileSync(path: string, data: string): void
  mkdirSync(path: string): void
  join(...parts: string[]): string
  resolve(...parts: string[]): string
  readonly sep: string
  newToken(): string
  newId(): string
  now(): number
  setTimeout(callback: () => void, ms: number): ReturnType<typeof setTimeout>
  clearTimeout(timer: ReturnType<typeof setTimeout>): void
  /** D122: a real pause (an adviser's first turn can take a moment to start); tests pass one that returns at once. */
  sleep(ms: number): Promise<void>
  startServer: StartServer
  /** D104: the phone page's link token; injected so a test can make a token it can predict. */
  randomBytes(count: number): Buffer
  /** D104: the IPv4 addresses of this PC on its networks (loopback left out), one link per address. */
  lanAddresses(): readonly string[]
  /** D104: the phone page's HTTP server; tests inject a fake so no port ever opens. */
  createRemoteServer: (handler: RemoteHandler) => RemoteServer
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT'
}

/** The real surface: node fs/path, crypto ids and the shared MCP HTTP server with the app's version. */
export function createDefaultIo(appVersion: string): OfficeWiringIo {
  return {
    readFile: async (path) => {
      try {
        return await readFile(path, 'utf-8')
      } catch (error) {
        if (isMissingFile(error)) return null
        throw error
      }
    },
    readFileSync: (path) => {
      try {
        return readFileSync(path, 'utf-8')
      } catch (error) {
        if (isMissingFile(error)) return null
        throw error
      }
    },
    writeFile: (path, text) => writeFileAtomic(path, text),
    readdir: async (path) => {
      try {
        return await readdir(path)
      } catch (error) {
        if (isMissingFile(error)) return []
        throw error
      }
    },
    // A file at the path is not a folder to scan; anything unreadable is "does not exist" for the caller's message.
    exists: async (path) => {
      try {
        return (await stat(path)).isDirectory()
      } catch {
        return false
      }
    },
    fileExists: async (path) => {
      try {
        return (await stat(path)).isFile()
      } catch {
        return false
      }
    },
    mkdir: (path) => mkdir(path, { recursive: true }).then(() => undefined),
    copyFile: (from, to) => copyFile(from, to),
    removeFile: async (path) => {
      try {
        await unlink(path)
      } catch (error) {
        if (isMissingFile(error)) return
        throw error
      }
    },
    // A shell command, because the person writes it as they would in a terminal (npm install, pnpm run setup, ...).
    runCommand: (command, cwd, timeoutMs) =>
      new Promise((done) => {
        // exec already runs in the platform shell; a boolean `shell` is not a valid ExecOptions value.
        exec(
          command,
          { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 10 * 1024 * 1024 },
          (error, stdout, stderr) => {
            const rawCode = error === null ? undefined : (error as { code?: unknown }).code
            const code = error === null ? 0 : typeof rawCode === 'number' ? rawCode : -1
            done({ code, output: `${stdout}${stderr}` })
          }
        )
      }),
    writeFileSync: (path, data) => writeFileSync(path, data, 'utf-8'),
    mkdirSync: (path) => mkdirSync(path, { recursive: true }),
    join,
    resolve,
    sep,
    newToken: () => randomBytes(32).toString('hex'),
    newId: () => randomUUID(),
    now: () => Date.now(),
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    clearTimeout: (timer) => clearTimeout(timer),
    startServer: async (options) => {
      const server = createMcpHttpServer({ ...options, version: appVersion })
      const { port } = await server.start()
      return { port, stop: () => server.stop() }
    },
    randomBytes: (count) => randomBytes(count),
    lanAddresses: () => {
      const addresses: string[] = []
      for (const list of Object.values(networkInterfaces())) {
        for (const info of list ?? []) {
          // IPv4 only (the page builds http links) and no loopback (a phone cannot reach it).
          if (info.family === 'IPv4' && !info.internal) addresses.push(info.address)
        }
      }
      return addresses
    },
    createRemoteServer: (handler) => createNodeRemoteServer(handler)
  }
}

/**
 * The developer lookup the Tech Lead's tools use: exact id wins (it is unambiguous), then an exact name, then a unique
 * substring. Two matches are refused rather than guessing which developer to type into.
 */
export function findDeveloper(developers: readonly OfficeDeveloperInfo[], nameOrId: string): OfficeDeveloperInfo | undefined {
  const wanted = nameOrId.trim()
  if (wanted === '') return undefined
  const byId = developers.find((developer) => developer.sessionId === wanted)
  if (byId !== undefined) return byId
  const lower = wanted.toLowerCase()
  const exact = developers.filter((developer) => developer.name.trim().toLowerCase() === lower)
  if (exact.length === 1) return exact[0]
  if (exact.length > 1) return undefined
  const partial = developers.filter((developer) => developer.name.toLowerCase().includes(lower))
  return partial.length === 1 ? partial[0] : undefined
}

/** Any thrown value as one plain Error: an IPC rejection (or a tool failure) must not leak an object to the renderer. */
export function plainError(error: unknown): Error {
  return new Error(errorMessage(error))
}

/** The part of Jarvis's send_prompt refusal that means Claude asked the folder-trust question and nothing was typed. */
const TRUST_REFUSAL = 'asking whether to trust'

/** True when Jarvis's send_prompt result is the folder-trust refusal (text, not a thrown error). */
export function isTrustRefusal(result: string): boolean {
  return result.toLowerCase().includes(TRUST_REFUSAL)
}

/** D119: the checkout line of a Tester brief; undefined when the task names no ref. */
export function testerTestRefLine(testRef: string | undefined): string | undefined {
  const ref = testRef?.trim() ?? ''
  if (ref.length === 0) return undefined
  return `Check out ${ref} in your folder before testing (git fetch && git checkout ${ref}).`
}

/** D119: send_prompt's result when the session was busy and the prompt only joined its queue (not typed now). */
export function isQueuedSend(result: string): boolean {
  return /^(queued for|queued as number)\b/i.test(result.trim())
}

/** D119: get_last_answer's "no conversation"/"no reply yet" texts are not an answer. */
export function isUnreadableAnswer(answer: string): boolean {
  const text = answer.trim()
  return text.startsWith('No saved conversation to read') || text.startsWith('The last prompt has no reply yet')
}

/** D119: a brief longer than this is written to a file and the session gets its path (send_prompt's 4000 cap). */
export const OFFICE_BRIEF_FILE_MAX = 3500

/** D119: true when the text must go to the briefs folder instead of the session. */
export function briefNeedsFile(text: string): boolean {
  return text.length > OFFICE_BRIEF_FILE_MAX
}

/** D119: the first non-empty line of a brief, kept in the pointer so the session knows what it is about. */
export function firstBriefLine(text: string): string {
  const line = text.split(/\r?\n/).find((candidate) => candidate.trim().length > 0)
  return (line ?? '').trim()
}

/** D119: what the session is told when its full brief was written to a file. */
export function briefPointerText(path: string, text: string): string {
  return `[Office] Your full brief is in this file; read it completely before you act: ${path}\n${firstBriefLine(text)}`
}

/** D118: separator between the Tester title and the ticket/task suffix in session names. */
export const OFFICE_TESTER_NAME_SEP = ' · '

/**
 * D118: display name for a ticket/task-bound Tester session (`Tester · SHGHL-4231` or `Tester · <taskId>`).
 *
 * @param {string} suffix - ticket id or task id (required; bare "Tester" is never allowed)
 * @returns {string} - the session name
 * @throws {Error} - when the suffix is empty
 */
export function officeTesterSessionName(suffix: string): string {
  const trimmed = suffix.trim()
  if (trimmed.length === 0) throw new Error('A Tester session needs a ticket or task id in its name.')
  return `Tester${OFFICE_TESTER_NAME_SEP}${trimmed}`
}

/**
 * D118: true when a session name is the bare role title (or missing a suffix), which Office must never create.
 *
 * @param {string} name - session display name
 * @returns {boolean} - true when the name is not a ticket/task-bound Tester name
 */
export function isBareOfficeTesterName(name: string): boolean {
  const trimmed = name.trim()
  if (trimmed === 'Tester') return true
  const prefix = `Tester${OFFICE_TESTER_NAME_SEP}`
  if (!trimmed.startsWith(prefix)) return true
  return trimmed.slice(prefix.length).trim().length === 0
}

/** D119: one Tester per task: `<ticket> · <first 6 chars of the task id>` when the task has a ticket, else the id. */
export function officeTesterTaskSessionName(task: { readonly id: string; readonly ticketId?: string }): string {
  const ticket = task.ticketId?.trim() ?? ''
  if (ticket.length > 0) {
    return officeTesterSessionName(`${ticket}${OFFICE_TESTER_NAME_SEP}${task.id.trim().slice(0, 6)}`)
  }
  return officeTesterSessionName(task.id)
}

/**
 * D119: whether a Tester session belongs to this task. The ticket is the stable part of the name (D117), so both the
 * older `Tester · <ticket>` and the new `Tester · <ticket> · <id>` match; a task without a ticket matches its id.
 */
export function isTesterSessionForTask(
  name: string,
  task: { readonly id: string; readonly ticketId?: string }
): boolean {
  const trimmed = name.trim()
  const prefix = `Tester${OFFICE_TESTER_NAME_SEP}`
  if (!trimmed.startsWith(prefix)) return false
  const suffix = trimmed.slice(prefix.length).trim()
  const ticket = task.ticketId?.trim() ?? ''
  if (ticket.length > 0) return suffix === ticket || suffix.startsWith(`${ticket}${OFFICE_TESTER_NAME_SEP}`)
  return suffix === task.id.trim()
}

/**
 * How many times Office re-sends after a trust refusal while D101 auto-trust answers the menu.
 * Matches Jarvis's schedule/voice retry count so a freshly launched ticket Tester is not failed mid-handoff.
 */
export const OFFICE_TRUST_SEND_RETRIES = 3
/** Pause between trust-refusal retries; covers auto-trust key gap plus enough pty output to leave the menu. */
export const OFFICE_TRUST_SEND_RETRY_MS = 3000

/**
 * Jarvis's send_prompt does not throw while Claude asks "Do you trust the files in this folder?"; it returns the
 * refusal as result text. A caller that drops that text reports a delivery that never happened, so every Office send
 * turns it into an error and lets the existing failure handling (a task note, an error to the person) take over.
 */
export function assertPromptTyped(sessionName: string, result: string): void {
  if (!isTrustRefusal(result)) return
  const detail = result.trim()
  throw new Error(
    detail === ''
      ? `"${sessionName}" is asking whether to trust its folder. Nothing was typed.`
      : detail
  )
}

export interface OfficeSettingsStoreDeps {
  readonly officeDir: string
  readonly configPath: string
  readonly readFileSync: (path: string) => string | null
  readonly writeFile: (path: string, text: string) => Promise<void>
  readonly mkdir: (path: string) => Promise<void>
  readonly onError: (error: unknown) => void
}

export interface OfficeSettingsStore {
  /** Parsed on EVERY call: a Settings save applies to the next getter, not to the next app start. */
  read(): OfficeSettingsFile
  /** Writes are chained, so two quick saves cannot interleave their file writes. */
  write(settings: OfficeSettingsFile): Promise<void>
}

export function createOfficeSettingsStore(deps: OfficeSettingsStoreDeps): OfficeSettingsStore {
  let writes: Promise<void> = Promise.resolve()
  return {
    read(): OfficeSettingsFile {
      try {
        const text = deps.readFileSync(deps.configPath)
        return text === null ? defaultOfficeSettings() : parseOfficeSettings(JSON.parse(text))
      } catch (error) {
        deps.onError(error)
        return defaultOfficeSettings()
      }
    },
    write(settings: OfficeSettingsFile): Promise<void> {
      const text = serializeOfficeSettings(settings)
      const run = writes.then(async () => {
        await deps.mkdir(deps.officeDir)
        await deps.writeFile(deps.configPath, text)
      })
      writes = run.catch(() => undefined)
      return run
    }
  }
}

/** Settings.hubRoot wins; empty means the default folder under <userData>/office. */
export function resolvedHubRoot(settings: OfficeSettingsFile, defaultHubRoot: string): string {
  return settings.hubRoot !== '' ? settings.hubRoot : defaultHubRoot
}

/** Settings.questionHubPath wins; empty means the default file under <userData>/office. */
export function resolvedQuestionPath(settings: OfficeSettingsFile, defaultQuestionPath: string): string {
  return settings.questionHubPath !== '' ? settings.questionHubPath : defaultQuestionPath
}

// ---- D102: answers release a hold -------------------------------------------------------------------------------

/**
 * The questions about one task. The hub may have been given the task id (the tools do) or its title (an old hand
 * edit), so both are matched, case-insensitively and trimmed, exactly like the tools' on-hold check.
 */
export function questionsForTask(
  questions: readonly OfficeQuestion[],
  task: { readonly id: string; readonly title: string }
): readonly OfficeQuestion[] {
  const keys = new Set([task.id.trim().toLowerCase(), task.title.trim().toLowerCase()])
  return questions.filter((question) => keys.has(question.task.trim().toLowerCase()))
}

/** The questions of a task the real person still has to answer: while any exists the task stays on hold. */
export function openQuestionsForTask(
  questions: readonly OfficeQuestion[],
  task: { readonly id: string; readonly title: string }
): readonly OfficeQuestion[] {
  return questionsForTask(questions, task).filter((question) => question.status === 'open')
}

/** The answered questions of a task, oldest answer first, so the Tech Lead reads them in the order they were given. */
export function answeredQuestionsForTask(
  questions: readonly OfficeQuestion[],
  task: { readonly id: string; readonly title: string }
): readonly OfficeQuestion[] {
  return questionsForTask(questions, task)
    .filter((question) => question.status === 'answered')
    .sort((a, b) => (a.answeredAt ?? a.createdAt) - (b.answeredAt ?? b.createdAt))
}

/** D114/D119: the confirm the Tester's PASS raises for posting the Jira QA comment. */
export const JIRA_GO_QUESTION_PREFIX = 'Post the QA comment to Jira for '

/** D119: a test-only PASS with a ticket gets the Jira-go confirm, so its report is not a plain "task done". */
export function expectsJiraConfirm(task: {
  readonly intent?: 'build' | 'test'
  readonly ownerRole?: string
  readonly ticketId?: string
  readonly test?: { readonly verdict: 'pass' | 'fail' }
}): boolean {
  return (
    task.intent === 'test' &&
    task.ownerRole === 'tester' &&
    task.test?.verdict === 'pass' &&
    (task.ticketId?.trim().length ?? 0) > 0
  )
}

/** D119: the answered question that closes a test-only task once its Jira QA comment answer is in. */
export function isJiraGoQuestion(
  question: OfficeQuestion,
  task: {
    readonly intent?: 'build' | 'test'
    readonly report?: unknown
    readonly test?: { readonly verdict: 'pass' | 'fail' }
  }
): boolean {
  return (
    question.kind === 'confirm' &&
    question.askedBy === 'tester' &&
    question.text.trim().startsWith(JIRA_GO_QUESTION_PREFIX) &&
    task.intent === 'test' &&
    task.test?.verdict === 'pass' &&
    task.report !== undefined
  )
}

/**
 * The ONE message the Tech Lead gets once every question of a task is answered (D102). It carries each question with
 * the answer the person gave, so the Tech Lead can continue without reading the Question hub itself, and ends with
 * the instruction that hands the task back.
 */
export function buildAnswersMessage(
  task: { readonly id: string; readonly title: string },
  questions: readonly OfficeQuestion[]
): string {
  const lines: string[] = [`[Office] The real person answered every question for task ${task.id}: ${task.title}`, '']
  for (const question of questions) {
    lines.push(`Q: ${question.text}`, `A: ${(question.answer ?? '').trim()}`, '')
  }
  lines.push(`All questions for task ${task.id} are answered; continue the task now.`)
  return lines.join('\n')
}

/** The IPC guard's limits: one answer card holds a batch, one line of choices stays short, a text can be a paragraph. */
const ANSWERS_MAX = 50
const ANSWER_SELECTED_MAX = 12
const ANSWER_SELECTION_CHARS_MAX = 40
const ANSWER_TEXT_MAX = 4000

/** The desktop notice shows the first question, not the whole card. */
const QUESTION_NOTICE_MAX = 120

/** The first line of the completion report, short enough for one inbox row. */
export const REPORT_SUMMARY_MAX = 300

/**
 * The IPC guard for structured answers (D102): a list of 1..50 answers, each naming a question, its picked option ids
 * and/or the typed answer. Validated before the hub writes anything, so a broken form saves nothing.
 */
export function asAnswerInputs(raw: unknown): readonly OfficeAnswerInput[] {
  if (!Array.isArray(raw)) throw new Error('Invalid answers: must be a list.')
  if (raw.length === 0 || raw.length > ANSWERS_MAX) {
    throw new Error(`Invalid answers: must have between 1 and ${ANSWERS_MAX} entries.`)
  }
  return raw.map((item, index): OfficeAnswerInput => {
    const where = `answer ${index + 1}`
    if (!isRecord(item)) throw new Error(`Invalid ${where}: must be an object.`)
    // A blank id names no question, and the hub would reject it later with a less clear message.
    const questionId = typeof item.questionId === 'string' ? item.questionId.trim() : ''
    if (questionId.length === 0) throw new Error(`Invalid ${where} question id: must be a non-empty string.`)
    if (!Array.isArray(item.selected) || item.selected.length > ANSWER_SELECTED_MAX) {
      throw new Error(`Invalid ${where}: selected must be a list of at most ${ANSWER_SELECTED_MAX} option ids.`)
    }
    const selected = item.selected.map((id, option) =>
      assertNonEmptyString(id, `${where} selection ${option + 1}`, ANSWER_SELECTION_CHARS_MAX)
    )
    if (typeof item.text !== 'string' || item.text.length > ANSWER_TEXT_MAX) {
      throw new Error(`Invalid ${where}: text must be a string of at most ${ANSWER_TEXT_MAX} characters.`)
    }
    return { questionId, selected, text: item.text }
  })
}

/** The IPC guard for a task action: exactly the actions the Office screen offers (D104 adds reopen, release, approve-plan, land). */
export function asTaskAction(raw: unknown): OfficeTaskAction {
  const action = OFFICE_TASK_ACTIONS.find((candidate) => candidate === raw)
  if (action !== undefined) return action
  throw new Error(`Invalid task action: must be one of ${OFFICE_TASK_ACTIONS.map((item) => `"${item}"`).join(', ')}.`)
}

/** The desktop notice for new questions: one per change, naming the first one so the person knows what it is about. */
export function questionsNotice(questions: readonly OfficeQuestion[]): { readonly title: string; readonly body: string } {
  return {
    title: `Office: ${questions.length} ${questions.length === 1 ? 'question' : 'questions'} for you`,
    body: clipText(questions[0]?.text ?? '', QUESTION_NOTICE_MAX)
  }
}

/** A one-line clip of untrusted text for a notice; it truncates rather than wrapping in the desktop toast. */
function clipText(text: string, max: number): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}\u2026` : oneLine
}

// ---- D104: the project memory (lessons of finished tasks) -------------------------------------------------------

/** The memory file's name, in the Tech Lead's knowledge hub. */
export const LESSONS_FILE = 'project-memory.md'
/** The header above the lessons; the file is rewritten from the lessons, so the header is never duplicated. */
export const LESSONS_HEADER = '# Project memory (lessons from finished tasks)'
/** The newest lessons kept: enough history to matter, short enough to stay readable. */
export const LESSONS_MAX = 200

/** A lesson is one line: a newline in what the Tech Lead passed would break the list into two entries. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** The lesson entries of the memory file, oldest first: every "- " line, without its marker. */
export function parseLessons(fileText: string | null): readonly string[] {
  if (fileText === null) return []
  const lessons: string[] = []
  for (const rawLine of fileText.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line.startsWith('- ')) continue
    const lesson = line.slice(2).trim()
    if (lesson.length > 0) lessons.push(lesson)
  }
  return lessons
}

/**
 * The whole memory file after appending one line per new lesson and keeping the newest `max`. It is rebuilt from the
 * parsed lessons, so a hand-edited header or a stray line cannot duplicate itself or push a lesson out by accident.
 */
export function appendLessons(fileText: string | null, lines: readonly string[], max: number): string {
  const added = lines.map(oneLine).filter((line) => line.length > 0)
  const kept = [...parseLessons(fileText), ...added].slice(-Math.max(0, max))
  return `${[LESSONS_HEADER, ...kept.map((lesson) => `- ${lesson}`)].join('\n')}\n`
}

/**
 * The inbox summary of a completion report (D102): the first non-empty, non-heading lines, as one line. Headings and
 * list markers are dropped because the inbox shows plain text, not markdown.
 */
export function reportSummary(markdown: string): string {
  const lines: string[] = []
  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.length === 0 || line.startsWith('#')) continue
    // The inbox shows plain text: list markers and emphasis would read as noise there.
    lines.push(line.replace(/^[-*+]\s+/, '').replace(/\*\*|__/g, ''))
  }
  return lines.join(' ').replace(/\s+/g, ' ').trim().slice(0, REPORT_SUMMARY_MAX)
}

// ---- D102: developers.json -------------------------------------------------------------------------------------

/** A session id used as a key: the store's ids, capped so one broken entry cannot bloat the file. */
const DEVELOPER_SESSION_ID_MAX = 100

/** Office model ids use the same characters as officeConfigFile (which does not export it); D107 adds '=' for Cursor. */
const DEVELOPER_MODEL_RE = /^[A-Za-z0-9._:/[\]=\-]+$/
const DEVELOPER_MODEL_MAX = 80

/**
 * The parsed <userData>/office/developers.json (`{ version: 1, developers: { [sessionId]: config } }`). Broken entries
 * are dropped one by one: a hand-edited file must not stop any developer from starting.
 */
export function parseDevelopersFile(raw: unknown): ReadonlyMap<string, OfficeDeveloperConfig> {
  const developers = new Map<string, OfficeDeveloperConfig>()
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.developers)) return developers
  for (const [key, value] of Object.entries(raw.developers)) {
    const sessionId = key.trim()
    if (sessionId.length === 0 || sessionId.length > DEVELOPER_SESSION_ID_MAX || !isRecord(value)) continue
    const config = parseDeveloperConfig(value)
    // An override that overrides nothing is the same as none: dropping it keeps the card from showing an empty form.
    if (config.model === '' && config.extraInstructions === '') continue
    developers.set(sessionId, config)
  }
  return developers
}

/** The file text: versioned, 2-space JSON, trailing newline (the shape of every Office file). */
export function serializeDevelopersFile(developers: ReadonlyMap<string, OfficeDeveloperConfig>): string {
  const record: Record<string, OfficeDeveloperConfig> = {}
  for (const [sessionId, config] of developers) record[sessionId] = config
  return `${JSON.stringify({ version: 1, developers: record }, null, 2)}\n`
}

/**
 * D106: the agent an IPC call asks for; absent means "the Developer settings' agent", anything else must be a known
 * agent (a typo would otherwise start the developer on the wrong one without a word).
 */
export function asDeveloperAgent(raw: unknown): OfficeDeveloperAgent | undefined {
  if (raw === null || raw === undefined) return undefined
  const agent = parseDeveloperAgent(raw)
  if (agent !== undefined) return agent
  throw new Error(
    `Invalid developer agent: must be one of ${OFFICE_DEVELOPER_AGENTS.map((item) => `"${item}"`).join(', ')}.`
  )
}

/**
 * The IPC guard for one developer's settings (D102): the same rules as officeConfigFile's Developer section, but a
 * wrong value is refused with a plain message instead of being quietly reset to the default.
 */
export function validateDeveloperConfig(raw: unknown): OfficeDeveloperConfig {
  if (!isRecord(raw)) throw new Error('Developer settings must be an object.')
  if (typeof raw.model !== 'string') throw new Error('Invalid developer model: must be text.')
  const model = raw.model.trim()
  if (model.length > DEVELOPER_MODEL_MAX) {
    throw new Error(`Invalid developer model: must be at most ${DEVELOPER_MODEL_MAX} characters.`)
  }
  if (model.length > 0 && !DEVELOPER_MODEL_RE.test(model)) {
    throw new Error('Invalid developer model: may only contain letters, digits and . _ : / [ ] = -')
  }
  if (typeof raw.extraInstructions !== 'string') {
    throw new Error(`Developer instructions must be text of at most ${DEV_INSTRUCTIONS_MAX} characters.`)
  }
  if (raw.extraInstructions.length > DEV_INSTRUCTIONS_MAX) {
    throw new Error(`Developer instructions must be text of at most ${DEV_INSTRUCTIONS_MAX} characters.`)
  }
  // D106: an optional agent; a bad one would start the developer somewhere it cannot run.
  asDeveloperAgent(raw.agent)
  return parseDeveloperConfig(raw)
}

// ---- D105: the backlog, priorities and the release notes range ---------------------------------------------------

/** The IPC guard for the New task form's extras: null is none, and only the known fields are accepted. */
export function asSubmitOptions(raw: unknown): OfficeSubmitOptions {
  if (raw === null || raw === undefined) return {}
  if (!isRecord(raw)) throw new Error('Task options must be an object.')
  const unknown = Object.keys(raw).filter(
    (key) =>
      key !== 'backlog' &&
      key !== 'priority' &&
      key !== 'repoIds' &&
      key !== 'ticketId' &&
      key !== 'intent' &&
      key !== 'testRef' &&
      key !== 'acceptance'
  )
  if (unknown.length > 0) throw new Error(`Unknown task options: ${unknown.join(', ')}.`)
  if (raw.backlog !== undefined && typeof raw.backlog !== 'boolean') {
    throw new Error('The backlog option must be true or false.')
  }
  const priority = raw.priority === undefined ? undefined : asTaskPriority(raw.priority)
  const repoIds = raw.repoIds === undefined ? undefined : asSubmitRepoIds(raw.repoIds)
  const ticketId = raw.ticketId === undefined ? undefined : asSubmitTicketId(raw.ticketId)
  const intent = raw.intent === undefined ? undefined : asSubmitIntent(raw.intent)
  const testRef = raw.testRef === undefined ? undefined : asSubmitTestRef(raw.testRef)
  const acceptance = raw.acceptance === undefined ? undefined : asAcceptance(raw.acceptance)
  return {
    ...(typeof raw.backlog === 'boolean' ? { backlog: raw.backlog } : {}),
    ...(priority !== undefined ? { priority } : {}),
    ...(repoIds !== undefined ? { repoIds } : {}),
    ...(ticketId !== undefined ? { ticketId } : {}),
    ...(intent !== undefined ? { intent } : {}),
    ...(testRef !== undefined ? { testRef } : {}),
    ...(acceptance !== undefined ? { acceptance } : {})
  }
}

/** D106: a task spans a handful of office repos; their ids are short keys, not text. */
const SUBMIT_REPO_IDS_MAX = 10
const SUBMIT_REPO_ID_MAX = 100
const SUBMIT_TICKET_ID_MAX = 80

/** D106: the repos the New task form picked: 1 to 10 ids, each short and non-empty, with no repeats. */
function asSubmitRepoIds(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) throw new Error('The task repos must be a list of 1 to 10 repo ids.')
  if (raw.length === 0 || raw.length > SUBMIT_REPO_IDS_MAX) {
    throw new Error(`The task repos must be a list of 1 to ${SUBMIT_REPO_IDS_MAX} repo ids.`)
  }
  const ids: string[] = []
  for (const entry of raw) {
    const id = typeof entry === 'string' ? entry.trim() : ''
    if (id.length === 0 || id.length > SUBMIT_REPO_ID_MAX) {
      throw new Error(`Every task repo id must be text of 1 to ${SUBMIT_REPO_ID_MAX} characters.`)
    }
    if (!ids.includes(id)) ids.push(id)
  }
  return ids
}

/** Optional external ticket id (for example SHGHL-1234). */
function asSubmitTicketId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') throw new Error('The ticket id must be text.')
  const id = raw.trim()
  if (id.length === 0) return undefined
  if (id.length > SUBMIT_TICKET_ID_MAX) {
    throw new Error(`The ticket id must be at most ${SUBMIT_TICKET_ID_MAX} characters.`)
  }
  return id
}

/** Optional routing intent for user-submitted tasks. */
function asSubmitIntent(raw: unknown): 'build' | 'test' {
  if (raw === 'build' || raw === 'test') return raw
  throw new Error('The task intent must be "build" or "test".')
}

/** D119: the branch, tag or commit a test-only task tests. A ref never contains whitespace. */
const SUBMIT_TEST_REF_MAX = 200

function asSubmitTestRef(raw: unknown): string | undefined {
  if (typeof raw !== 'string') throw new Error('The test ref must be text.')
  const ref = raw.trim()
  if (ref.length === 0) return undefined
  if (ref.length > SUBMIT_TEST_REF_MAX) {
    throw new Error(`The test ref must be at most ${SUBMIT_TEST_REF_MAX} characters.`)
  }
  if (/\s/.test(ref)) throw new Error('The test ref must not contain whitespace.')
  return ref
}

/**
 * D120: the acceptance criteria a New task form or Jarvis may pass: trimmed, empty lines dropped, at most
 * OFFICE_ACCEPTANCE_MAX items of OFFICE_CRITERION_MAX characters. Undefined when nothing criteria-like is left.
 */
export function asAcceptance(raw: unknown): readonly string[] | undefined {
  if (raw === null || raw === undefined) return undefined
  if (!Array.isArray(raw)) throw new Error('The acceptance criteria must be a list of text.')
  const criteria: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') throw new Error('Every acceptance criterion must be text.')
    const text = item.trim()
    if (text.length === 0) continue
    if (text.length > OFFICE_CRITERION_MAX) {
      throw new Error(`Every acceptance criterion must be at most ${OFFICE_CRITERION_MAX} characters.`)
    }
    criteria.push(text)
  }
  if (criteria.length > OFFICE_ACCEPTANCE_MAX) {
    throw new Error(`The acceptance criteria must be at most ${OFFICE_ACCEPTANCE_MAX} items.`)
  }
  return criteria.length > 0 ? criteria : undefined
}

/**
 * D120: a task is only routed straight to the Tester on a clear testing phrase ("test only", "retest",
 * "verify the fix", ...). A lone "test" or "qa" is a build task, because most descriptions mention tests somewhere.
 */
export function guessOfficeTaskIntent(title: string, description: string): OfficeTaskIntent {
  const text = `${title}\n${description}`
  const clearTest =
    /\b(?:test|testing|qa)\s+only\b|\bonly\s+(?:test|testing|qa)\b|\bjust\s+test(?:ing)?\b|\bretest\b|\bregression\s+test(?:ing)?\b|\bverify\s+(?:the\s+)?(?:ticket|fix)\b/i.test(
      text
    )
  return clearTest ? 'test' : 'build'
}

/** D120: the Jira ids an import takes: 1..OFFICE_JIRA_IMPORT_MAX, each a ticket key like ABC-123, no repeats. */
export function asJiraTicketIds(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) throw new Error('The Jira ticket ids must be a list.')
  if (raw.length === 0 || raw.length > OFFICE_JIRA_IMPORT_MAX) {
    throw new Error(`Import 1 to ${OFFICE_JIRA_IMPORT_MAX} Jira tickets at a time.`)
  }
  const ids: string[] = []
  for (const item of raw) {
    const id = typeof item === 'string' ? item.trim() : ''
    if (!OFFICE_JIRA_TICKET_RE.test(id)) {
      throw new Error(`Invalid Jira ticket id "${id}": use a ticket key like ABC-123.`)
    }
    if (!ids.includes(id)) ids.push(id)
  }
  return ids
}

/** D105: 0 = none, 1 = low, 2 = normal, 3 = high; a fractional or larger value is a bug, not a priority. */
export function asTaskPriority(raw: unknown): OfficeTaskPriority {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > 3) {
    throw new Error('A task priority must be 0, 1, 2 or 3.')
  }
  return raw as OfficeTaskPriority
}

export const RELEASE_DAYS_MIN = 1
export const RELEASE_DAYS_MAX = 365

/** The release notes range: whole days, 1 to a year; anything else would build notes for no range or all of it. */
export function asReleaseDays(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < RELEASE_DAYS_MIN || raw > RELEASE_DAYS_MAX) {
    throw new Error(
      `The release notes range must be a whole number of days from ${RELEASE_DAYS_MIN} to ${RELEASE_DAYS_MAX}.`
    )
  }
  return raw
}

// ---- D105: saved task templates (<userData>/office/templates.json) -----------------------------------------------

/** The newest templates kept: a list long enough to be useful, short enough to read. */
export const TEMPLATES_MAX = 50
const TEMPLATE_ID_MAX = 100
const TEMPLATE_TITLE_MAX = 120
const TEMPLATE_DESCRIPTION_MAX = 8000
const TEMPLATE_REPO_ID_MAX = 100

/** One stored template, or null when it lacks what the New task form needs (an id and a title). */
function parseTaskTemplate(raw: unknown): OfficeTaskTemplate | null {
  if (!isRecord(raw)) return null
  if (typeof raw.id !== 'string' || raw.id.trim().length === 0 || raw.id.trim().length > TEMPLATE_ID_MAX) return null
  if (typeof raw.title !== 'string' || raw.title.trim().length === 0) return null
  if (typeof raw.description !== 'string') return null
  const repoId = typeof raw.repoId === 'string' ? raw.repoId.trim().slice(0, TEMPLATE_REPO_ID_MAX) : ''
  const priority =
    typeof raw.priority === 'number' && Number.isInteger(raw.priority) && raw.priority >= 0 && raw.priority <= 3
      ? (raw.priority as OfficeTaskPriority)
      : undefined
  return {
    id: raw.id.trim(),
    title: raw.title.trim().slice(0, TEMPLATE_TITLE_MAX),
    description: raw.description.trim().slice(0, TEMPLATE_DESCRIPTION_MAX),
    ...(repoId.length > 0 ? { repoId } : {}),
    ...(priority !== undefined ? { priority } : {})
  }
}

/**
 * The parsed templates file (`{ version: 1, templates: [...] }`). Broken entries are dropped one by one: a hand-edited
 * file must not stop the New task form from opening.
 */
export function parseTaskTemplates(raw: unknown): readonly OfficeTaskTemplate[] {
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.templates)) return []
  const templates: OfficeTaskTemplate[] = []
  for (const entry of raw.templates) {
    const template = parseTaskTemplate(entry)
    if (template !== null) templates.push(template)
  }
  return templates.slice(-TEMPLATES_MAX)
}

/** The file text: versioned, 2-space JSON, trailing newline (the shape of every Office file). */
export function serializeTaskTemplates(templates: readonly OfficeTaskTemplate[]): string {
  return `${JSON.stringify({ version: 1, templates: templates.slice(-TEMPLATES_MAX) }, null, 2)}\n`
}

// ---- D123: the PM's 15-minute round and the idle Office sessions ------------------------------------------------

/** D123: how often the PM reads the whole board while any task is open (15 minutes). */
export const PM_ROUND_MS = 15 * 60_000

/** D123: an Office session nobody touched for this long is removed (4 hours), unless it still owns work. */
export const OFFICE_IDLE_REMOVE_MS = 4 * 60 * 60_000

/** D123: a title on a PM-round line stays short enough to read in a 15-minute digest. */
const PM_ROUND_TITLE_MAX = 80

/** D123: a task the board still works on: not finished and not waiting in the backlog. */
export function isOpenOfficeTask(task: Pick<OfficeTask, 'status'>): boolean {
  return task.status !== 'done' && task.status !== 'cancelled' && task.status !== 'backlog'
}

/**
 * D145: backlog sort for auto-start — priority high→low, then oldest `createdAt` (FIFO), id for ties.
 * Matches the Team board's backlog column.
 */
export function backlogAutoStartOrder(
  a: Pick<OfficeTask, 'id' | 'priority' | 'createdAt'>,
  b: Pick<OfficeTask, 'id' | 'priority' | 'createdAt'>
): number {
  return (b.priority ?? 0) - (a.priority ?? 0) || a.createdAt - b.createdAt || a.id.localeCompare(b.id)
}

/**
 * D145: the next backlog task to auto-start when the board has no open (non-backlog) work.
 * Returns undefined when the setting is off, when anything outside the backlog is still unfinished, or when
 * the backlog is empty.
 */
export function nextAutoStartBacklogTask(
  tasks: readonly OfficeTask[],
  autoStartBacklog: boolean
): OfficeTask | undefined {
  if (!autoStartBacklog) return undefined
  if (tasks.some(isOpenOfficeTask)) return undefined
  const backlog = tasks.filter((task) => task.status === 'backlog').sort(backlogAutoStartOrder)
  return backlog[0]
}

/** D145: done/cancelled Office work is eligible for disk cleanup after this long (3 days). */
export const OFFICE_TASK_DISK_TTL_MS = 3 * 24 * 60 * 60_000

/** D145: merge into main or master triggers the same lifecycle cleanup as the TTL. */
export function isDefaultIntegrationBranch(branch: string | undefined): boolean {
  const name = branch?.trim().toLowerCase() ?? ''
  return name === 'main' || name === 'master'
}

/**
 * D145: tasks whose Office sessions/worktrees should be removed from disk — done/cancelled past the TTL, or
 * just merged into main/master (pass those ids in `mergedTaskIds`). Skips tasks with no developer/tester session left.
 */
export function officeTasksDueForLifecycleCleanup(
  tasks: readonly OfficeTask[],
  now: number,
  mergedTaskIds: ReadonlySet<string> = new Set()
): readonly OfficeTask[] {
  return tasks.filter((task) => {
    const hasSession = task.developerSession !== undefined || task.testerSession !== undefined
    if (!hasSession) return false
    if (mergedTaskIds.has(task.id)) return true
    if (task.status !== 'done' && task.status !== 'cancelled') return false
    return now - task.updatedAt >= OFFICE_TASK_DISK_TTL_MS
  })
}

/** D123: one board line: id, title, status, owner, minutes since the last progress and any flag that needs a look. */
function pmRoundTaskLine(task: OfficeTask, now: number): string {
  const since = task.lastStep?.at ?? task.updatedAt
  const idleMinutes = Math.max(0, Math.round((now - since) / 60_000))
  const flags: string[] = []
  if (task.status === 'pending-question') flags.push('waiting for the person')
  if (task.paused !== undefined) flags.push(`paused (${task.paused.reason})`)
  if (task.stuck !== undefined) flags.push(`stuck (${task.stuck.message})`)
  const suffix = flags.length > 0 ? ` [${flags.join('; ')}]` : ''
  return `- ${task.id}: ${clipText(task.title, PM_ROUND_TITLE_MAX)} — ${task.status}, owner ${task.ownerRole ?? 'pm'}, ${String(idleMinutes)}m since last progress${suffix}`
}

/**
 * D123: the ONE prompt the PM gets every 15 minutes while the board has open work: every open task with its owner, how
 * long it has been silent and its flags, plus the PM's instructions (nudge stuck work, leave paused and person-waiting
 * tasks alone, summary in 1-3 lines).
 */
export function pmRoundPrompt(tasks: readonly OfficeTask[], now: number): string {
  const open = tasks.filter(isOpenOfficeTask)
  const lines: string[] = [
    `[Office] PM round (every 15 min): ${String(open.length)} open ${open.length === 1 ? 'task' : 'tasks'} on the board.`,
    ''
  ]
  for (const task of open) lines.push(pmRoundTaskLine(task, now))
  lines.push(
    '',
    'You are the Project Manager. Review every task above like a real PM and find the work that is stuck on any side.',
    'For any task with no progress or stuck on any side, call office_nudge on it (or office_handoff / office_raise_question when a nudge will not help).',
    'Leave tasks that wait for the person and paused tasks alone.',
    'Do not redo the work yourself.',
    'Answer with a 1-3 line summary of what you did.'
  )
  return lines.join('\n')
}

export interface IdleOfficeSessionsInput {
  readonly sessions: readonly Session[]
  readonly tasks: readonly OfficeTask[]
  /** D105's cleanableDevelopers: developers with no unfinished work (and no done-but-unlanded worktree work). */
  readonly cleanableDeveloperIds: readonly string[]
  /** The runtime activity of a session ('working' keeps it); unknown reads as idle. */
  readonly activeOf: (sessionId: string) => string | null | undefined
  readonly now: number
}

/**
 * D123: the Office sessions that may be removed for being idle 4h+. A session goes only when it is an Office session (not
 * Jarvis), is not working, has been silent for the whole window and owns nothing unfinished: a developer must be
 * cleanable, a tester must not test an open task, and an adviser goes only when no non-backlog task is open at all
 * (ensureAdvisor recreates advisers lazily).
 */
export function idleOfficeSessionsToRemove(input: IdleOfficeSessionsInput): readonly string[] {
  const unfinished = input.tasks.filter((task) => task.status !== 'done' && task.status !== 'cancelled')
  const boardHasWork = input.tasks.some(isOpenOfficeTask)
  const idle: string[] = []
  for (const session of input.sessions) {
    if (session.officeRole === undefined || session.role === 'jarvis') continue
    if (input.activeOf(session.id) === 'working') continue
    if (input.now - (session.lastActiveAt ?? session.createdAt) < OFFICE_IDLE_REMOVE_MS) continue
    if (session.officeRole === 'developer') {
      // A developer that never got a task is not in cleanableDevelopers (it skips those), but owns nothing either.
      const neverAssigned = !input.tasks.some((task) => task.developerSession === session.id)
      if (!neverAssigned && !input.cleanableDeveloperIds.includes(session.id)) continue
    } else if (session.officeRole === 'tester') {
      if (unfinished.some((task) => task.testerSession === session.id)) continue
    } else if (boardHasWork) {
      continue
    }
    idle.push(session.id)
  }
  return idle
}

