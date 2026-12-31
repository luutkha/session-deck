// Office mode (D118): the ticket-bound Tester — one Tester per task, named for its ticket, working in the
// developer's own worktree so it tests the code that actually changed (D119).

import type { OfficeWiringContext } from './context'
import type { OfficeSessionInfo, OfficeTask } from '../officeContract'
import { isBareOfficeTesterName, isTesterSessionForTask, officeTesterTaskSessionName } from '../officeWiringLogic'

export interface CreateTesterDeps extends Pick<OfficeWiringContext, 'advisorRoles' | 'deps' | 'officeAdvisorCwd' | 'officeTasks' | 'pendingCreateTasks' | 'runWorktreeSetup' | 'sessionsApi' | 'template'> {}

export interface CreateTesterCapability extends Pick<OfficeWiringContext, 'taskSessionSuffix' | 'ensureTesterForTask' | 'developerWorktreeCwd'> {}

export function createTester(ctx: CreateTesterDeps): CreateTesterCapability {

  const {
    advisorRoles,
    deps,
    officeAdvisorCwd,
    officeTasks,
    pendingCreateTasks,
    runWorktreeSetup,
    sessionsApi,
    template
  } = ctx

  /** Stable suffix for task-bound session names: ticket id when present, else the internal task id. */
  const taskSessionSuffix = (task: OfficeTask): string => (task.ticketId?.trim().length ? task.ticketId.trim() : task.id)

  /**
   * D110/D112/D118: ticket-bound Tester session only (`Tester · <ticket|taskId>`). When the task names a repo, the
   * Tester gets its own worktree so it can run tests without a separate developer. Done/cancelled work only sleeps.
   */
  const ensureTesterForTask = async (
    task: OfficeTask
  ): Promise<{ readonly sessionId: string; readonly name: string; readonly created: boolean }> => {
    if (!advisorRoles().includes('tester')) {
      throw new Error('The tester adviser is switched off in the workflow.')
    }
    const suffix = taskSessionSuffix(task)
    const expectedName = officeTesterTaskSessionName(task)
    const byId = task.testerSession
      ? deps.store.get().sessions.find((session) => session.id === task.testerSession && session.officeRole === 'tester')
      : undefined
    // D119: one Tester per task — the ticket in the name keeps an older `Tester · <ticket>` session reclaimable.
    const matching = deps.store
      .get()
      .sessions.filter(
        (session) => session.officeRole === 'tester' && isTesterSessionForTask(session.name, task)
      )
    // A bare "Tester" bind from older builds must not be reused — create/find the suffixed session instead.
    const wanted =
      byId !== undefined && !isBareOfficeTesterName(byId.name)
        ? byId
        : matching.find((session) => session.closedAt === undefined) ?? matching[0]
    if (wanted !== undefined) {
      sessionsApi.revive(wanted.id)
      if (task.testerSession !== wanted.id) {
        await officeTasks.update(task.id, { testerSession: wanted.id })
      }
      return { sessionId: wanted.id, name: wanted.name, created: false }
    }
    const name = expectedName
    let cwd = officeAdvisorCwd('tester')
    // D119: the Tester of a build task tests the developer's own worktree; it gets no second worktree of the repo.
    const developerCwd = await developerWorktreeCwd(task)
    let worktreeId: string | undefined
    if (developerCwd !== undefined) {
      cwd = developerCwd
    } else if (task.repoId !== undefined && task.intent === 'test') {
      // Only a test-only task with a repo and no developer gets a worktree of its own.
      try {
        const slug = suffix
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 40)
        const createdWt = await deps.createWorktree(task.repoId, `office-tester-${slug.length > 0 ? slug : task.id}`)
        cwd = createdWt.path
        worktreeId = createdWt.worktreeId
      } catch (error) {
        deps.onError('office tester worktree', error)
        // Fall back to the shared tester workspace rather than failing the handoff.
      }
    }
    // D120: a Tester's own new worktree gets the repo's setup before its first brief (a developer's worktree already did).
    if (worktreeId !== undefined) await runWorktreeSetup(task.repoId, cwd, undefined, task.id)
    // D122: the new Tester's size or test-step model/effort is chosen for this task.
    pendingCreateTasks.set(name.trim(), task)
    let created: OfficeSessionInfo
    try {
      created = sessionsApi.createSession({
        role: 'tester',
        name,
        cwd,
        ...(worktreeId !== undefined ? { worktreeId } : {}),
        agent: template('tester').agent
      })
    } finally {
      pendingCreateTasks.delete(name.trim())
    }
    await officeTasks.update(task.id, { testerSession: created.id })
    return { sessionId: created.id, name: created.name, created: true }
  }

  /**
   * D119: the folder a developer works in for this task (its own, or a sub-task's), when that folder is a worktree.
   * The Tester runs there so it tests the code the developer actually changed.
   */
  const developerWorktreeCwd = async (task: OfficeTask): Promise<string | undefined> => {
    const children = (await officeTasks.list()).filter((child) => child.parentId === task.id)
    const sessions = deps.store.get().sessions
    for (const candidate of [task, ...children]) {
      if (candidate.developerSession === undefined) continue
      const session = sessions.find((entry) => entry.id === candidate.developerSession)
      if (session?.worktreeId !== undefined) return session.cwd
    }
    return undefined
  }

  return {
    taskSessionSuffix,
    ensureTesterForTask,
    developerWorktreeCwd
  }

}
