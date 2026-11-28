// Office mode (D101): the interfaces the Office pieces share, so they can be built and tested apart. Types only.
// Claude Code first: an Office session is a Claude session launched with the role's system prompt and an MCP config
// that points at ONE shared Office MCP server; the headers of the config say which role and session is calling.
import type { OfficeAdvisorRole, OfficeConfig, OfficeRole, OfficeRoleTemplate } from '../../shared/officeTypes'
import type { QuestionHub } from './questionHub'

export const OFFICE_ROLE_HEADER = 'x-office-role'
export const OFFICE_SESSION_HEADER = 'x-office-session'

export type OfficeTaskStatus = 'planning' | 'assigned' | 'in-progress' | 'pending-question' | 'review' | 'done' | 'cancelled'

export interface OfficeTask {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly status: OfficeTaskStatus
  /** The developer session working on it (session id), once assigned. */
  readonly developerSession?: string
  /** Short log lines (what the Tech Lead or a developer reported), newest last, capped. */
  readonly notes: readonly string[]
  readonly createdAt: number
  readonly updatedAt: number
}

export interface OfficeTaskStore {
  list(): Promise<readonly OfficeTask[]>
  get(id: string): Promise<OfficeTask | undefined>
  create(input: { readonly title: string; readonly description: string }): Promise<OfficeTask>
  /** Changes status / developer session and/or appends a note. Throws a plain Error for an unknown id. */
  update(id: string, patch: { readonly status?: OfficeTaskStatus; readonly developerSession?: string; readonly note?: string }): Promise<OfficeTask>
}

/** Who is calling a tool: read from the request headers by the host. */
export interface OfficeCaller {
  readonly role: OfficeRole
  readonly sessionId: string
}

export interface OfficeDeveloperInfo {
  readonly sessionId: string
  readonly name: string
  /** 'working' | 'idle' | 'sleeping' | 'closed' ... free text from the runtime, for the Tech Lead to read. */
  readonly state: string
  readonly taskId?: string
}

/** What the Office tools need from the rest of the app (all injected, so tests use fakes). */
export interface OfficeToolDeps {
  readonly tasks: OfficeTaskStore
  readonly questions: Pick<QuestionHub, 'raise' | 'isTaskPending' | 'list'>
  readonly template: (role: OfficeRole) => OfficeRoleTemplate
  /** Types `question` into the main session of an adviser role and resolves with its answer text. Rejects (plain message) on timeout. */
  readonly askRole: (role: OfficeAdvisorRole, from: OfficeRole, question: string) => Promise<string>
  /** Creates a developer session (Claude, in Code mode when a worktree is given, else read-only review is still possible in Ops). */
  readonly createDeveloper: (input: { readonly name: string; readonly worktreeId?: string; readonly cwd?: string }) => Promise<{ readonly sessionId: string; readonly name: string }>
  readonly listDevelopers: () => readonly OfficeDeveloperInfo[]
  /** Types a prompt into a session without waiting for the answer. */
  readonly sendPrompt: (sessionId: string, text: string) => Promise<void>
  /** Resolves a developer by name or id (undefined when none or ambiguous). */
  readonly findDeveloper: (nameOrId: string) => OfficeDeveloperInfo | undefined
  /** The Tech Lead's main session id, if it exists (developers report there). */
  readonly techLeadSession: () => string | undefined
  readonly log: (tool: string, detail: string) => void
}

/** The shared Office MCP server and the per-session launch files (officeMcpHost.ts). */
export interface OfficeHost {
  /** Starts the shared MCP server. Call before any Office session can start. */
  start(): Promise<void>
  /** Trusted Claude arguments for an Office session (writes its prompt file and mcp config synchronously). Empty when not started. */
  launchArgsFor(session: { readonly id: string; readonly role: OfficeRole }): readonly string[]
  stop(): Promise<void>
}

export interface OfficeSessionInfo {
  readonly id: string
  readonly name: string
  /** 'closed' | 'sleeping' | 'running' ... */
  readonly state: string
}

/** What the Office service needs from the session controller / store (wired in index.ts later). */
export interface OfficeSessionsApi {
  /** The existing main session of an adviser role (open or closed), if any. */
  findAdvisor(role: OfficeAdvisorRole): OfficeSessionInfo | undefined
  /** Creates a Claude session for the role (the wiring tags it with the role and starts it). */
  createSession(input: { readonly role: OfficeRole; readonly name: string; readonly cwd: string; readonly worktreeId?: string }): OfficeSessionInfo
  /** Brings a closed or sleeping session back. */
  revive(id: string): void
  developers(): readonly OfficeDeveloperInfo[]
}

export interface OfficeServiceDeps {
  readonly getConfig: () => OfficeConfig
  readonly template: (role: OfficeRole) => OfficeRoleTemplate
  /** Creates the role's knowledge hub folder and returns its path. */
  readonly ensureHub: (role: OfficeRole) => Promise<string>
  readonly sessions: OfficeSessionsApi
  /** Folder advisers start in (they do not edit code): the app passes a per-office folder under userData. */
  readonly advisorCwd: () => string
  readonly onError: (message: string) => void
}

export interface OfficeService {
  /** Makes sure the adviser role has exactly ONE main session: reuses and revives the existing one, else creates it. */
  ensureAdvisor(role: OfficeAdvisorRole): Promise<OfficeSessionInfo>
  ensureAllAdvisors(): Promise<readonly OfficeSessionInfo[]>
  /** A new developer session (many allowed). */
  createDeveloper(input: { readonly name: string; readonly worktreeId?: string; readonly cwd?: string }): Promise<OfficeSessionInfo>
  /** Which advisers have a session now. */
  advisorSessions(): readonly { readonly role: OfficeAdvisorRole; readonly session: OfficeSessionInfo | undefined }[]
}
