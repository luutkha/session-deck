// Office mode (D106): the Office sessions — the adviser and developer sessions the app starts, the model
// and effort they launch with (D122) and the ticket-bound Tester (D118).

import type { OfficeWiringContext } from './context'
import { OFFICE_EFFORTS } from '../../../shared/officeTypes'
import type { OfficeAdvisorRole, OfficeDeveloperAgent, OfficeEffort, OfficeRole } from '../../../shared/officeTypes'
import type { Session } from '../../../shared/types'
import { isRecord } from '../../../shared/guards'
import type { OfficeSessionsApi, OfficeTask } from '../officeContract'
import type { OfficeRoleBrief } from '../officeLaunch'
import type { OfficeLaunchOptions } from '../officeMcpHost'
import { activeTaskIdFor, officeStateText } from '../officeSnapshot'
import { isBareOfficeTesterName, isTesterSessionForTask, officeTesterSessionName } from '../officeWiringLogic'
import { sessionOverrideFor } from './rules'
import type { OfficeSessionOverride } from './rules'
import type { PendingLaunchOverride } from './contextTypes'

export interface CreateSessionsDeps extends Pick<OfficeWiringContext, 'deps' | 'flowRouteFor' | 'getKnownTasks' | 'io' | 'officeAgentOf' | 'officeDir' | 'officeRepos' | 'readDeveloperConfigs' | 'readSettings' | 'template'> {}

export interface CreateSessionsCapability extends Pick<OfficeWiringContext, 'sessionOverrides' | 'sessionOverridesPath' | 'rememberSessionOverride' | 'getPendingLaunchOverride' | 'setPendingLaunchOverride' | 'launchOptionsFor' | 'templateFor' | 'pendingCreateTasks' | 'taskForNewSession' | 'overrideForNewSession' | 'sessionsApi' | 'sessionNameOf'> {}

export function createSessions(ctx: CreateSessionsDeps): CreateSessionsCapability {

  const {
    deps,
    flowRouteFor,
    getKnownTasks,
    io,
    officeAgentOf,
    officeDir,
    officeRepos,
    readDeveloperConfigs,
    readSettings,
    template
  } = ctx

  /**
   * D122: the model/effort chosen when a developer or Tester was created; an existing session keeps its own. Kept in
   * session-overrides.json so a session resumed after an app restart starts on the same model.
   */
  const sessionOverridesPath = io.join(officeDir, 'session-overrides.json')
  const sessionOverrides = ((): Map<string, OfficeSessionOverride> => {
    const loaded = new Map<string, OfficeSessionOverride>()
    try {
      const text = io.readFileSync(sessionOverridesPath)
      const parsed: unknown = text === null ? null : JSON.parse(text)
      if (!isRecord(parsed)) return loaded
      for (const [id, value] of Object.entries(parsed)) {
        if (!isRecord(value)) continue
        const model = typeof value.model === 'string' && value.model.trim().length > 0 ? value.model.trim() : undefined
        const effort =
          value.effort !== '' && (OFFICE_EFFORTS as readonly unknown[]).includes(value.effort)
            ? (value.effort as OfficeEffort)
            : undefined
        if (model === undefined && effort === undefined) continue
        loaded.set(id, { ...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}) })
      }
    } catch {
      // A broken file only loses the remembered choices: those sessions start on their usual model.
    }
    return loaded
  })()
  const rememberSessionOverride = (sessionId: string, override: OfficeSessionOverride): void => {
    sessionOverrides.set(sessionId, override)
    try {
      io.mkdirSync(officeDir)
      io.writeFileSync(sessionOverridesPath, `${JSON.stringify(Object.fromEntries(sessionOverrides), null, 2)}\n`)
    } catch (error) {
      deps.onError('office session overrides', error)
    }
  }
  /** D122: the override of the session being created now (its id does not exist until createSession returns). */
  let pendingLaunchOverride: { readonly name: string; readonly override: OfficeSessionOverride } | undefined

  /**
   * D102: how one session starts. A developer gets its own model and extra instructions (its own override, then the
   * Developer settings, then the Office model); an adviser gets its template's model (D108) and may read the office
   * repos. D120: an adviser's template effort rides along too (only Claude takes it). D122: a developer or Tester
   * created for a task may get its route's or its size's model/effort instead.
   */
  const launchOptionsFor = (
    session: { readonly id: string; readonly role: OfficeRole }
  ): OfficeLaunchOptions & { readonly effort: OfficeEffort } => {
    const settings = readSettings()
    const stored = deps.store.get().sessions.find((candidate) => candidate.id === session.id)
    const agent = stored === undefined ? 'claude' : officeAgentOf(stored)
    // D122: the choice made when this session was created; a session that already existed keeps its launch options.
    const creating =
      pendingLaunchOverride !== undefined && stored?.name === pendingLaunchOverride.name
        ? pendingLaunchOverride.override
        : undefined
    const override = creating ?? sessionOverrides.get(session.id)
    if (session.role === 'developer') {
      const own = readDeveloperConfigs().get(session.id)
      // D107: a model name belongs to one agent. The Developer settings' model applies only to developers on that
      // settings' agent, and the Office (Claude) model only to Claude developers; others use their agent's default.
      const defaultAgent = settings.developer.agent ?? 'claude'
      const sharedModel = agent === defaultAgent ? settings.developer.model : ''
      const usual = own?.model || sharedModel || (agent === 'claude' ? settings.model : '')
      return {
        model: override?.model ?? usual,
        extraInstructions: own?.extraInstructions || settings.developer.extraInstructions,
        addDirs: [],
        effort: override?.effort ?? ''
      }
    }
    // D108: the adviser's own model wins; '' means the Office model on Claude and its agent's own default otherwise.
    return {
      model: override?.model ?? (template(session.role).model || (agent === 'claude' ? settings.model : '')),
      extraInstructions: '',
      addDirs: officeRepos().map((repo) => repo.path),
      effort: override?.effort ?? template(session.role).effort ?? ''
    }
  }

  /** The template fields the host's tool guide needs; the role's title and summary are the user's own words. */
  const templateFor = (role: OfficeRole): OfficeRoleBrief => {
    const roleTemplate = template(role)
    return { title: roleTemplate.title, summary: roleTemplate.summary }
  }

  /** D122: a developer created from the queue has no task id in its name; keep its task until its session starts. */
  const pendingCreateTasks = new Map<string, OfficeTask>()

  /** D122: the task a new developer or Tester session is created for (its name carries the task or the queue recorded it). */
  const taskForNewSession = (role: OfficeRole, name: string): OfficeTask | undefined => {
    const key = name.trim()
    const queued = pendingCreateTasks.get(key)
    if (queued !== undefined) {
      pendingCreateTasks.delete(key)
      return queued
    }
    if (role === 'tester') return getKnownTasks().find((task) => isTesterSessionForTask(name, task))
    if (role !== 'developer') return undefined
    return getKnownTasks().find((task) => key.endsWith(`· ${task.id}`))
  }

  /** D122: the model/effort a new session for this task should start with (undefined when its usual ones apply). */
  const overrideForNewSession = (
    role: OfficeRole,
    name: string,
    agent: OfficeDeveloperAgent
  ): OfficeSessionOverride | undefined => {
    if (role !== 'developer' && role !== 'tester') return undefined
    const task = taskForNewSession(role, name)
    if (task === undefined) return undefined
    const parent = task.parentId === undefined ? undefined : getKnownTasks().find((candidate) => candidate.id === task.parentId)
    return sessionOverrideFor(task, parent, flowRouteFor(task, getKnownTasks()), readSettings().workflow, role, agent)
  }

  const sessionsApi: OfficeSessionsApi = {
    findAdvisor(role: OfficeAdvisorRole) {
      const matches = deps.store.get().sessions.filter((session) => session.officeRole === role)
      const found = matches.find((session) => session.closedAt === undefined) ?? matches[0]
      return found === undefined
        ? undefined
        : {
            id: found.id,
            name: found.name,
            state: officeStateText(found, deps.getRuntime(found.id)),
            agent: officeAgentOf(found)
          }
    },
    createSession(input) {
      // D118: never launch a bare "Tester" — only "Tester · <ticket|taskId>".
      if (input.role === 'tester' && isBareOfficeTesterName(input.name)) {
        throw new Error(
          `Office refuses a bare Tester session name "${input.name}"; use ${officeTesterSessionName('<ticket>')}.`
        )
      }
      // D107: the small-task model is a Claude model name, so only a Claude session takes it.
      const newAgent =
        input.agent ?? (input.role === 'developer' ? readSettings().developer.agent ?? 'claude' : template(input.role).agent)
      const newOverride = overrideForNewSession(input.role, input.name, newAgent ?? 'claude')
      const previousLaunchOverride = pendingLaunchOverride
      pendingLaunchOverride =
        newOverride === undefined ? undefined : { name: input.name, override: newOverride }
      let created: Session
      try {
        created = deps.controller.createSession({
          cwd: input.cwd,
          name: input.name,
          // D106: a developer runs on the agent it was asked for, else the Developer settings' agent; D108: an adviser
          // runs on the agent its template asks for.
          agent:
            input.agent ??
            (input.role === 'developer' ? readSettings().developer.agent ?? 'claude' : template(input.role).agent),
          officeRole: input.role,
          ...(input.worktreeId !== undefined ? { worktreeId: input.worktreeId } : {})
        })
      } finally {
        pendingLaunchOverride = previousLaunchOverride
      }
      // D122: remember the choice for this session (a later wake/resume keeps the model it was created with).
      if (newOverride !== undefined) rememberSessionOverride(created.id, newOverride)
      return {
        id: created.id,
        name: created.name,
        state: officeStateText(created, deps.getRuntime(created.id)),
        agent: officeAgentOf(created)
      }
    },
    revive(id) {
      const session = deps.store.get().sessions.find((candidate) => candidate.id === id)
      if (session === undefined) return
      const runtime = deps.getRuntime(id)
      if (session.closedAt !== undefined) deps.controller.reopenSession(id)
      else if (runtime?.sleeping === true) deps.controller.wakeSession(id)
      else if (runtime === undefined || runtime.run !== 'running') deps.controller.resumeInBackground(id)
    },
    remove(id) {
      deps.removeSession(id)
    },
    developers() {
      return deps.store
        .get()
        .sessions.filter((session) => session.officeRole === 'developer' && session.closedAt === undefined)
        .map((session) => {
          const taskId = activeTaskIdFor(getKnownTasks(), session.id)
          return {
            sessionId: session.id,
            name: session.name,
            state: officeStateText(session, deps.getRuntime(session.id)),
            ...(taskId !== undefined ? { taskId } : {})
          }
        })
    }
  }

  /** send_prompt's refusal names the session itself; an id the store no longer knows must still read sensibly. */
  const sessionNameOf = (sessionId: string): string =>
    deps.store.get().sessions.find((session) => session.id === sessionId)?.name ?? sessionId

  const getPendingLaunchOverride = (): PendingLaunchOverride | undefined => pendingLaunchOverride

  const setPendingLaunchOverride = (value: PendingLaunchOverride | undefined): void => {
    pendingLaunchOverride = value
  }

  return {
    sessionOverrides,
    sessionOverridesPath,
    rememberSessionOverride,
    getPendingLaunchOverride,
    setPendingLaunchOverride,
    launchOptionsFor,
    templateFor,
    pendingCreateTasks,
    taskForNewSession,
    overrideForNewSession,
    sessionsApi,
    sessionNameOf
  }

}
