// Office mode (D102): the developers and the advisers — one developer's own settings, the Clean up button
// (D105) and the fresh conversation of an adviser (D120: summarize first, then start fresh).

import type { OfficeWiringContext } from './context'
import type { OfficeAdvisorRole, OfficeDeveloperConfig } from '../../../shared/officeTypes'
import { cleanableDevelopers } from '../officeRecovery'
import { localDate } from './rules'

export interface CreateTeamDeps extends Pick<OfficeWiringContext, 'advisorRoles' | 'askRole' | 'deps' | 'developerSessions' | 'drainDeveloperQueue' | 'io' | 'officeTasks' | 'readDeveloperConfigs' | 'service' | 'sessionsApi' | 'writeDeveloperConfigs'> {}

export interface CreateTeamCapability extends Pick<OfficeWiringContext, 'setDeveloperConfig' | 'forgetDeveloperOverride' | 'removeSessionForGood' | 'cleanupDeveloperNow' | 'cleanupDeveloper' | 'freshAdvisor' | 'summarizeFreshAdvisor' | 'resetAdvisors'> {}

export function createTeam(ctx: CreateTeamDeps): CreateTeamCapability {

  const {
    advisorRoles,
    askRole,
    deps,
    developerSessions,
    drainDeveloperQueue,
    io,
    officeTasks,
    readDeveloperConfigs,
    service,
    sessionsApi,
    writeDeveloperConfigs
  } = ctx

  /** D102: one developer's model and instructions; null (or an empty config) removes the override. */
  const setDeveloperConfig = async (sessionId: string, config: OfficeDeveloperConfig | null): Promise<void> => {
    const session = deps.store.get().sessions.find((candidate) => candidate.id === sessionId)
    if (session === undefined || session.officeRole !== 'developer') {
      throw new Error('Only an Office developer has settings of its own.')
    }
    const developers = new Map(readDeveloperConfigs())
    if (config === null || (config.model.trim() === '' && config.extraInstructions.trim() === '')) {
      developers.delete(sessionId)
    } else {
      developers.set(sessionId, {
        model: config.model.trim(),
        extraInstructions: config.extraInstructions.trim()
      })
    }
    await writeDeveloperConfigs(developers)
    // A running session was launched with the old prompt and model: restart it so the change applies now. The config
    // stays saved when the restart fails; the next start uses it.
    if (deps.getRuntime(sessionId)?.run === 'running') {
      try {
        await deps.controller.restartSession(sessionId)
      } catch (error) {
        deps.onError('office developer restart', error)
      }
    }
  }

  /** D105: a cleaned developer leaves no per-developer override behind (its next session starts from the settings). */
  const forgetDeveloperOverride = async (sessionId: string): Promise<void> => {
    const developers = new Map(readDeveloperConfigs())
    if (!developers.has(sessionId)) return
    developers.delete(sessionId)
    await writeDeveloperConfigs(developers)
  }

  /**
   * D119: forgets a session for good. A worktree's sessions are removed through Code mode, so the folder and branch stay
   * but Code mode forgets the worktree (a Tester's own worktree goes the same way as a developer's).
   */
  const removeSessionForGood = (sessionId: string): void => {
    const session = deps.store.get().sessions.find((candidate) => candidate.id === sessionId)
    if (session?.worktreeId !== undefined) deps.removeWorktree(session.worktreeId)
    else deps.removeSession(sessionId)
  }

  /** Closes a clean developer: its worktree's sessions go (folder and branch stay), or just the session. */
  const cleanupDeveloperNow = async (sessionId: string): Promise<void> => {
    await forgetDeveloperOverride(sessionId)
    // Removing (not closing) the session takes the card away; the files it wrote in its folder stay on disk.
    removeSessionForGood(sessionId)
    // D120: a cleaned developer frees a slot like a finished task does.
    await drainDeveloperQueue()
  }

  /** D105: the Clean up button; only a developer the cleanup rule lists may go, so active work is never closed. */
  const cleanupDeveloper = async (sessionId: string): Promise<void> => {
    const tasks = await officeTasks.list()
    if (!cleanableDevelopers(tasks, developerSessions()).includes(sessionId)) {
      throw new Error(
        'This developer still has work: finish or cancel its tasks, and merge its done work first.'
      )
    }
    await cleanupDeveloperNow(sessionId)
  }

  /**
   * D105: starts the adviser's conversation over: its session is forgotten and a new one is created from the same
   * knowledge hub (and the project memory, which lives in the Tech Lead's hub). No task is touched.
   * D118: Tester has no singleton — Fresh is refused (ticket Testers stay until Stop team / task cleanup).
   */
  const freshAdvisor = async (role: OfficeAdvisorRole): Promise<void> => {
    if (!advisorRoles().includes(role)) throw new Error('That role is not an active adviser.')
    if (role === 'tester') {
      throw new Error(
        'Tester has no shared session to refresh. Ticket Testers are named "Tester · <ticket>" and start when a test task is handed off.'
      )
    }
    const current = sessionsApi.findAdvisor(role)?.id
    if (current !== undefined) deps.removeSession(current)
    await service.ensureAdvisor(role)
  }

  /**
   * D120: "Summarize and start fresh": first the adviser writes what future-it needs into its hub, then only a
   * successful summary starts a fresh conversation. A failed ask keeps the session exactly as it was.
   */
  const summarizeFreshAdvisor = async (role: OfficeAdvisorRole): Promise<void> => {
    if (role === 'tester') {
      throw new Error(
        'Tester has no shared session to summarize. Ticket Testers are named "Tester · <ticket>" and start when a test task is handed off.'
      )
    }
    if (!advisorRoles().includes(role)) throw new Error('That role is not an active adviser.')
    const file = `conversation-${localDate(io.now())}.md`
    const answer = await askRole(
      role,
      'pm',
      `Write a summary of what you know from this conversation that future you needs (decisions, conventions, open threads) into your knowledge hub's manual/ folder as ${file}, then answer DONE.`
    )
    // D119: a queued or unreadable answer is an askRole failure, so reaching here means the file was written.
    if (answer.trim().length === 0) throw new Error('The adviser gave no summary answer.')
    await freshAdvisor(role)
  }

  /** D111: destroys adviser sessions only; developers are untouched. D118: removes every Tester session, not one. */
  const resetAdvisors = async (): Promise<void> => {
    for (const role of advisorRoles()) {
      if (role === 'tester') {
        // D119: a Tester's own worktree is forgotten through Code mode, so its folder and branch stay.
        for (const session of deps.store.get().sessions.filter((candidate) => candidate.officeRole === 'tester')) {
          removeSessionForGood(session.id)
        }
        continue
      }
      const sessionId = sessionsApi.findAdvisor(role)?.id
      if (sessionId !== undefined) deps.removeSession(sessionId)
    }
  }

  return {
    setDeveloperConfig,
    forgetDeveloperOverride,
    removeSessionForGood,
    cleanupDeveloperNow,
    cleanupDeveloper,
    freshAdvisor,
    summarizeFreshAdvisor,
    resetAdvisors
  }

}
