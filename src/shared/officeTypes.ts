// Office mode (D101): shared shapes. A software company of AI roles: BA, Solution Architect, Tech Lead, DBA (advisers, ONE
// main session each) and Developers (many, they do the tasks). Only types and constants live here: no Node, no DOM.

export const OFFICE_ROLES = ['ba', 'sa', 'techlead', 'dba', 'developer'] as const
export type OfficeRole = (typeof OFFICE_ROLES)[number]

/** Roles that advise: exactly one main session each, never more. */
export const ADVISOR_ROLES = ['ba', 'sa', 'techlead', 'dba'] as const
export type OfficeAdvisorRole = (typeof ADVISOR_ROLES)[number]

export function isOfficeRole(value: unknown): value is OfficeRole {
  return typeof value === 'string' && (OFFICE_ROLES as readonly string[]).includes(value)
}

/** A role's pre-defined template: who it is, what it does, who it may ask. The user can edit these (Settings). */
export interface OfficeRoleTemplate {
  readonly role: OfficeRole
  /** Display name, e.g. "Solution Architect". */
  readonly title: string
  /** One line: what this role is responsible for. */
  readonly summary: string
  /** true: exactly one main session (advisers). false: many sessions (developers). */
  readonly singleton: boolean
  /** The system prompt the role's session starts with (written like a job description). */
  readonly systemPrompt: string
  /** Sub-folder name of this role's knowledge hub under the hub root. */
  readonly hubFolder: string
  /** Roles this role may ask when it has a question (developer asks techlead; techlead asks sa/dba/ba). */
  readonly mayAsk: readonly OfficeRole[]
}

/** The editable office configuration, stored in settings. Every field has a default. */
export interface OfficeConfig {
  /** Folder under which every role keeps its knowledge hub (`<hubRoot>/<hubFolder>/`). Empty = the default under userData. */
  readonly hubRoot: string
  /** The file the Question hub (questions for the real person) is kept in. Empty = the default under userData. */
  readonly questionHubPath: string
  /** Per-role template overrides (partial). */
  readonly templates: Readonly<Partial<Record<OfficeRole, Partial<Omit<OfficeRoleTemplate, 'role' | 'singleton'>>>>>
}

export type OfficeQuestionStatus = 'open' | 'answered'

/** A question no role could answer: the related task is pending until the real person answers it. */
export interface OfficeQuestion {
  readonly id: string
  /** The office task this blocks (free text id or title); the task stays pending while the question is open. */
  readonly task: string
  /** Which role raised it. */
  readonly askedBy: OfficeRole
  readonly text: string
  /** What was already tried: which roles were asked and why they could not answer. */
  readonly context: string
  readonly status: OfficeQuestionStatus
  readonly answer?: string
  readonly createdAt: number
  readonly answeredAt?: number
}

export type OfficeTaskStatus = 'planning' | 'assigned' | 'in-progress' | 'pending-question' | 'review' | 'done' | 'cancelled'

/** What the window shows of a task. */
export interface OfficeTaskView {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly status: OfficeTaskStatus
  readonly developerSession?: string
  readonly notes: readonly string[]
  readonly updatedAt: number
}

export interface OfficeSessionView {
  readonly sessionId: string
  readonly name: string
  readonly state: string
  readonly taskId?: string
}

/** The user-editable Office settings, kept in <userData>/office/config.json ('' = the default). */
export interface OfficeSettingsFile {
  readonly hubRoot: string
  readonly questionHubPath: string
  /** Claude model for Office sessions ('' = Claude's default). */
  readonly model: string
}

/** Everything the Office screen shows (main builds it, pushes it on every change). */
export interface OfficeSnapshot {
  readonly advisors: readonly { readonly role: OfficeAdvisorRole; readonly title: string; readonly session?: OfficeSessionView }[]
  readonly developers: readonly OfficeSessionView[]
  readonly tasks: readonly OfficeTaskView[]
  readonly questions: readonly OfficeQuestion[]
  readonly settings: OfficeSettingsFile
  readonly resolvedHubRoot: string
  readonly resolvedQuestionHubPath: string
}
