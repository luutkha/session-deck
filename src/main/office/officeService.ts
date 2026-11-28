// Office mode (D101): the Office service. It guarantees ONE main session per adviser role (found, revived or created)
// and creates the many developer sessions. Every dependency (knowledge hub, session API, error sink) is injected, so
// tests run on fakes and the wiring decides what "a session" really is.
import type { OfficeAdvisorRole, OfficeRole } from '../../shared/officeTypes'
import { ADVISOR_ROLES } from '../../shared/officeTypes'
import { errorMessage } from '../../shared/guards'
import type { OfficeService, OfficeServiceDeps, OfficeSessionInfo } from './officeContract'

/** Advisers start in this order: the Tech Lead first, so developers have someone to report to as soon as it exists. */
const ADVISOR_START_ORDER: readonly OfficeAdvisorRole[] = ['techlead', 'ba', 'sa', 'dba']

/** A developer name is a label in lists and logs, not a path; 60 keeps it readable next to a task title. */
const MAX_DEVELOPER_NAME_CHARS = 60

export function createOfficeService(deps: OfficeServiceDeps): OfficeService {
  /** The in-flight ensureAdvisor per role: a concurrent call joins it instead of starting a second session. */
  const pending = new Map<OfficeAdvisorRole, Promise<OfficeSessionInfo>>()

  /** A failed hub is reported but never blocks the role's session: the hub is context, not a launch prerequisite. */
  const ensureHub = async (role: OfficeRole): Promise<void> => {
    try {
      await deps.ensureHub(role)
    } catch (error) {
      deps.onError(`Office ${role} knowledge hub could not be created: ${errorMessage(error)}`)
    }
  }

  const ensureAdvisor = (role: OfficeAdvisorRole): Promise<OfficeSessionInfo> => {
    const running = pending.get(role)
    if (running !== undefined) return running

    const run = (async (): Promise<OfficeSessionInfo> => {
      const existing = deps.sessions.findAdvisor(role)
      if (existing !== undefined) {
        // A closed or sleeping main session is the role's session; waking it is cheaper than launching a second one.
        if (existing.state === 'closed' || existing.state === 'sleeping') deps.sessions.revive(existing.id)
        return existing
      }
      await ensureHub(role)
      return deps.sessions.createSession({ role, name: deps.template(role).title, cwd: deps.advisorCwd() })
    })()

    pending.set(role, run)
    // Clear only our own entry: the map must not keep a settled promise, and a retry after a failure must work.
    const clear = (): void => {
      if (pending.get(role) === run) pending.delete(role)
    }
    run.then(clear, clear)
    return run
  }

  const ensureAllAdvisors = async (): Promise<readonly OfficeSessionInfo[]> => {
    const sessions: OfficeSessionInfo[] = []
    // Sequential on purpose: four Claude launches at once would flood the machine and the hub writes.
    for (const role of ADVISOR_START_ORDER) {
      try {
        sessions.push(await ensureAdvisor(role))
      } catch (error) {
        deps.onError(`Office adviser '${role}' could not be started: ${errorMessage(error)}`)
      }
    }
    return sessions
  }

  const createDeveloper = async (input: {
    readonly name: string
    readonly worktreeId?: string
    readonly cwd?: string
  }): Promise<OfficeSessionInfo> => {
    const name = input.name.trim()
    if (name === '') throw new Error('A developer name is required.')
    if (name.length > MAX_DEVELOPER_NAME_CHARS) {
      throw new Error(`A developer name must be at most ${MAX_DEVELOPER_NAME_CHARS} characters.`)
    }
    // Case-insensitive: two sessions called "Ada" and "ada" would be indistinguishable to the Tech Lead.
    const key = name.toLowerCase()
    const duplicate = deps.sessions.developers().some((developer) => developer.name.trim().toLowerCase() === key)
    if (duplicate) throw new Error(`A developer named '${name}' already exists.`)

    await ensureHub('developer')
    return deps.sessions.createSession({
      role: 'developer',
      name,
      cwd: input.cwd ?? deps.advisorCwd(),
      worktreeId: input.worktreeId
    })
  }

  return {
    ensureAdvisor,
    ensureAllAdvisors,
    createDeveloper,
    advisorSessions: (): readonly { readonly role: OfficeAdvisorRole; readonly session: OfficeSessionInfo | undefined }[] =>
      ADVISOR_ROLES.map((role) => ({ role, session: deps.sessions.findAdvisor(role) }))
  }
}
