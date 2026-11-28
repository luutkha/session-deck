// Office mode (D101): the snapshot the Office screen renders (advisers, developers, tasks, questions, settings). Pure:
// the wiring passes the live store, runtime lookups and template titles in, so the shapes can be tested without Electron.
import type {
  OfficeAdvisorRole,
  OfficeQuestion,
  OfficeSessionView,
  OfficeSettingsFile,
  OfficeSnapshot,
  OfficeTaskView
} from '../../shared/officeTypes'
import type { RuntimeState, Session } from '../../shared/types'
import type { OfficeTask, OfficeTaskStatus } from './officeContract'

/** The Office screen lists the Tech Lead first (developers report there), then the other advisers. */
const ADVISOR_VIEW_ORDER: readonly OfficeAdvisorRole[] = ['techlead', 'ba', 'sa', 'dba']

/** A task this status no longer needs a developer (nothing to show next to its session). */
const INACTIVE_TASK_STATUSES: readonly OfficeTaskStatus[] = ['done', 'cancelled']

export interface OfficeSnapshotInput {
  readonly sessions: readonly Session[]
  readonly runtimeOf: (id: string) => RuntimeState | undefined
  readonly tasks: readonly OfficeTask[]
  readonly questions: readonly OfficeQuestion[]
  readonly settings: OfficeSettingsFile
  readonly resolvedHubRoot: string
  readonly resolvedQuestionHubPath: string
  readonly templateTitle: (role: OfficeAdvisorRole) => string
}

/**
 * One state word for a session: closed wins (the card is in the Closed section), then asleep, then what the runtime
 * says while a process runs. 'idle' covers "running but the last turn finished" and a runtime with no hook yet.
 */
export function officeStateText(session: Session, runtime: RuntimeState | undefined): string {
  if (session.closedAt !== undefined) return 'closed'
  if (runtime?.sleeping === true) return 'sleeping'
  if (runtime?.run === 'running') {
    if (runtime.activity === 'working') return 'working'
    if (runtime.activity === 'needs-input') return 'needs input'
    return 'idle'
  }
  return 'stopped'
}

/** The first task still needing its developer, so the session card can show what it works on. */
export function activeTaskIdFor(tasks: readonly OfficeTask[], sessionId: string): string | undefined {
  return tasks.find((task) => task.developerSession === sessionId && !INACTIVE_TASK_STATUSES.includes(task.status))?.id
}

/** The adviser's one main session: an open one wins over a closed one when both exist (a stale duplicate). */
function advisorSession(sessions: readonly Session[], role: OfficeAdvisorRole): Session | undefined {
  const matches = sessions.filter((session) => session.officeRole === role)
  return matches.find((session) => session.closedAt === undefined) ?? matches[0]
}

function sessionView(session: Session, runtime: RuntimeState | undefined, taskId: string | undefined): OfficeSessionView {
  return {
    sessionId: session.id,
    name: session.name,
    state: officeStateText(session, runtime),
    ...(taskId !== undefined ? { taskId } : {})
  }
}

function taskView(task: OfficeTask): OfficeTaskView {
  return {
    id: task.id,
    title: task.title,
    description: task.description,
    status: task.status,
    ...(task.developerSession !== undefined ? { developerSession: task.developerSession } : {}),
    notes: task.notes,
    updatedAt: task.updatedAt
  }
}

/** Open questions first (they block the person's attention), then answered; newest first inside each group. */
function questionOrder(question: OfficeQuestion): number {
  return question.status === 'open' ? 0 : 1
}

export function buildOfficeSnapshot(input: OfficeSnapshotInput): OfficeSnapshot {
  const developers = input.sessions.filter((session) => session.officeRole === 'developer')

  return {
    advisors: ADVISOR_VIEW_ORDER.map((role) => {
      const session = advisorSession(input.sessions, role)
      return {
        role,
        title: input.templateTitle(role),
        ...(session !== undefined
          ? {
              session: sessionView(
                session,
                input.runtimeOf(session.id),
                activeTaskIdFor(input.tasks, session.id)
              )
            }
          : {})
      }
    }),
    developers: developers.map((session) =>
      sessionView(session, input.runtimeOf(session.id), activeTaskIdFor(input.tasks, session.id))
    ),
    tasks: [...input.tasks]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(taskView),
    questions: [...input.questions].sort(
      (a, b) => questionOrder(a) - questionOrder(b) || b.createdAt - a.createdAt
    ),
    settings: input.settings,
    resolvedHubRoot: input.resolvedHubRoot,
    resolvedQuestionHubPath: input.resolvedQuestionHubPath
  }
}
