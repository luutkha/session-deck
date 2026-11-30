// Office mode (D101, D102): the Office service. It guarantees ONE main session per adviser role (found, revived or
// created, only for the advisers the workflow keeps) and creates the many developer sessions, each in its own
// worktree when the task names a repo. Every dependency (knowledge hub, worktrees, session API, error sink) is
// injected, so tests run on fakes and the wiring decides what "a session" really is.
import type { OfficeAdvisorRole, OfficeRole } from '../../shared/officeTypes'
import { errorMessage } from '../../shared/guards'
import type { OfficeCreateDeveloperInput, OfficeService, OfficeServiceDeps, OfficeSessionInfo } from './officeContract'

/** A developer name is a label in lists and logs, not a path; 60 keeps it readable next to a task title. */
const MAX_DEVELOPER_NAME_CHARS = 60

/** Branch prefix of a developer's own worktree: the name says who the folder belongs to in Code mode's lists. */
const WORKTREE_PREFIX = 'office-'

/** The longest slug a branch name should carry; a long developer name would otherwise make an unwieldy branch. */
const WORKTREE_SLUG_MAX = 40

/** A slug used in a branch name: lowercase letters, digits and single dashes, as git wants it. */
function developerSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, WORKTREE_SLUG_MAX)
    .replace(/-+$/, '')
  // A name made only of symbols is still a valid developer name; the branch still needs a readable part.
  return slug.length > 0 ? slug : 'developer'
}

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
    // D102: the workflow decides which advisers exist. A stale button or a disabled role must not launch a session.
    if (!deps.advisorRoles().includes(role)) {
      return Promise.reject(new Error(`The ${role} adviser is switched off in the workflow.`))
    }
    // D118: Tester is never a singleton "Tester" tab — only ticket/task-bound sessions via ensureTesterForTask.
    if (role === 'tester') {
      return Promise.reject(
        new Error(
          'Tester sessions are per ticket (named "Tester · <ticket>"); Start team does not create a bare Tester. Hand off or submit a test task instead.'
        )
      )
    }

    const run = (async (): Promise<OfficeSessionInfo> => {
      const wantedAgent = deps.template(role).agent
      const existing = deps.sessions.findAdvisor(role)
      if (existing !== undefined) {
        // D108: an adviser whose template changed agent starts again on the new one; its knowledge hub stays.
        if ((existing.agent ?? 'claude') !== wantedAgent) deps.sessions.remove(existing.id)
        else {
          // A closed or sleeping main session is the role's session; waking it is cheaper than launching a second one.
          if (existing.state === 'closed' || existing.state === 'sleeping') deps.sessions.revive(existing.id)
          return existing
        }
      }
      await ensureHub(role)
      return deps.sessions.createSession({
        role,
        name: deps.template(role).title,
        cwd: deps.advisorCwd(role),
        agent: wantedAgent
      })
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
    // D102: the order is the workflow's, so the Tech Lead (first there) exists before developers can report.
    // D118: skip tester — it has no singleton session; ticket Testers are created on handoff/submit.
    for (const role of deps.advisorRoles()) {
      if (role === 'tester') continue
      try {
        sessions.push(await ensureAdvisor(role))
      } catch (error) {
        deps.onError(`Office adviser '${role}' could not be started: ${errorMessage(error)}`)
      }
    }
    return sessions
  }

  const createDeveloper = async (input: OfficeCreateDeveloperInput): Promise<OfficeSessionInfo> => {
    const name = input.name.trim()
    if (name === '') throw new Error('A developer name is required.')
    if (name.length > MAX_DEVELOPER_NAME_CHARS) {
      throw new Error(`A developer name must be at most ${MAX_DEVELOPER_NAME_CHARS} characters.`)
    }
    // Case-insensitive: two sessions called "Ada" and "ada" would be indistinguishable to the Tech Lead.
    const key = name.toLowerCase()
    const duplicate = deps.sessions.developers().some((developer) => developer.name.trim().toLowerCase() === key)
    if (duplicate) throw new Error(`A developer named '${name}' already exists.`)

    // D102: every developer that works on a repo gets its OWN worktree, never a shared folder or the same branch.
    let cwd: string
    let worktreeId: string | undefined
    if (input.worktreeId !== undefined) {
      const path = deps.worktreePath(input.worktreeId)
      if (path === undefined) throw new Error(`Unknown worktree '${input.worktreeId}'.`)
      cwd = path
      worktreeId = input.worktreeId
    } else if (input.repoId !== undefined) {
      let created: { readonly worktreeId: string; readonly path: string }
      try {
        created = await deps.createWorktree(input.repoId, `${WORKTREE_PREFIX}${developerSlug(name)}`)
      } catch (error) {
        throw new Error(`Could not create a worktree for ${name}: ${errorMessage(error)}`)
      }
      cwd = created.path
      worktreeId = created.worktreeId
    } else {
      cwd = input.cwd ?? deps.advisorCwd()
    }

    await ensureHub('developer')
    return deps.sessions.createSession({
      role: 'developer',
      name,
      cwd,
      ...(worktreeId !== undefined ? { worktreeId } : {}),
      // D106: absent = the wiring's default agent; a developer keeps the agent it was created with.
      ...(input.agent !== undefined ? { agent: input.agent } : {})
    })
  }

  return {
    ensureAdvisor,
    ensureAllAdvisors,
    createDeveloper,
    advisorSessions: (): readonly { readonly role: OfficeAdvisorRole; readonly session: OfficeSessionInfo | undefined }[] =>
      deps.advisorRoles().map((role) => ({ role, session: deps.sessions.findAdvisor(role) }))
  }
}
