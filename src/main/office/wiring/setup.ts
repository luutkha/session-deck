// Office mode (D120): the Jira guide a ticket task carries and the worktree setup a new developer runs
// before its first prompt (the setup note waits for the task it belongs to).

import type { OfficeWiringContext } from './context'
import { dirname } from 'node:path'
import { errorMessage } from '../../../shared/guards'
import type { OfficeCreateDeveloperInput, OfficeSessionInfo, OfficeTask } from '../officeContract'
import { prepareWorktree, setupNote } from '../officeRepoSetup'
import type { RepoSetupIo } from '../officeRepoSetup'

export interface CreateSetupDeps extends Pick<OfficeWiringContext, 'addActivity' | 'availableRepos' | 'deps' | 'io' | 'officeTasks' | 'pendingCreateTasks' | 'pendingSetupNotes' | 'readSettings' | 'service'> {}

export interface CreateSetupCapability extends Pick<OfficeWiringContext, 'jiraGuide' | 'jiraEnabled' | 'jiraSectionFor' | 'withJiraGuide' | 'runWorktreeSetup' | 'createDeveloperWithSetup'> {}

export function createSetup(ctx: CreateSetupDeps): CreateSetupCapability {

  const {
    addActivity,
    availableRepos,
    deps,
    io,
    officeTasks,
    pendingCreateTasks,
    pendingSetupNotes,
    readSettings,
    service
  } = ctx

  // ---- D120: Jira, worktree setup and the long-brief records ------------------------------------------
  /** D120: Jira features are on only when the person wrote a guide (trimmed). */
  const jiraGuide = (): string => (readSettings().jiraGuide ?? '').trim()
  const jiraEnabled = (): boolean => jiraGuide().length > 0

  /** D120: the guide is shown in every PM / Tester / Tech Lead brief of a ticket task while Jira is on. */
  const jiraSectionFor = (task: { readonly ticketId?: string }): string => {
    const guide = jiraGuide()
    const ticket = task.ticketId?.trim() ?? ''
    if (guide.length === 0 || ticket.length === 0) return ''
    return `Jira guide from the person:\n${guide}`
  }

  const withJiraGuide = <T extends string>(text: T, task: { readonly ticketId?: string }): string => {
    const section = jiraSectionFor(task)
    return section.length === 0 ? text : `${text}\n\n${section}`
  }

  /** D120: the real worktree setup surface, built from the wiring's injected io so tests never run a command. */
  const repoSetupIo: RepoSetupIo = {
    // D120: io.exists answers for folders only; the files to copy need a file check.
    exists: (path) => io.fileExists(path),
    copyFile: (from, to) => io.copyFile(from, to),
    mkdir: (path) => io.mkdir(path),
    join: io.join,
    dirname,
    run: (command, cwd, timeoutMs) => io.runCommand(command, cwd, timeoutMs)
  }

  /**
   * D120: copies the repo's untracked files and runs its setup command in a freshly created worktree. A failure is a
   * note on the task (or the session's next brief), never a stopped assignment.
   */
  const runWorktreeSetup = async (
    repoId: string | undefined,
    worktreePath: string | undefined,
    sessionId: string | undefined,
    taskId?: string
  ): Promise<void> => {
    if (repoId === undefined || worktreePath === undefined) return
    const commands = readSettings().repoCommands?.[repoId]
    if (commands === undefined) return
    if (commands.setup.trim().length === 0 && commands.copyFiles.length === 0) return
    const repoPath = availableRepos().find((repo) => repo.id === repoId)?.path
    if (repoPath === undefined) return
    let note: string
    try {
      const result = await prepareWorktree({ repoPath, worktreePath, commands }, repoSetupIo)
      note = setupNote(result)
      // A non-zero exit is still a note: the work goes on, the person sees what setup did.
      if (note.length > 0 && result.setup !== undefined && result.setup.code !== 0) {
        note = `${note} (setup failed; the work continues)`
      }
    } catch (error) {
      note = `Worktree setup failed: ${errorMessage(error)} (the work continues)`
    }
    if (note.length === 0) return
    if (taskId !== undefined) {
      try {
        await officeTasks.update(taskId, { note })
      } catch (error) {
        deps.onError('office worktree setup note', error)
      }
      addActivity({ at: io.now(), taskId, actor: 'Office', kind: 'flow', text: note })
      return
    }
    if (sessionId !== undefined) pendingSetupNotes.set(sessionId, note)
  }

  /**
   * D120: creates a developer and, when Office made a new worktree for it, runs the repo's setup before any prompt is
   * sent. The note waits for the task (assign_developer creates the developer before it knows the task).
   * D122: `task` is the work the developer is being created for, so its size or route can pick the model and effort.
   */
  const createDeveloperWithSetup = async (
    input: OfficeCreateDeveloperInput,
    task?: OfficeTask
  ): Promise<OfficeSessionInfo> => {
    const key = input.name.trim()
    if (task !== undefined) pendingCreateTasks.set(key, task)
    try {
      const created = await service.createDeveloper(input)
      if (input.repoId !== undefined) {
        const session = deps.store.get().sessions.find((candidate) => candidate.id === created.id)
        await runWorktreeSetup(input.repoId, session?.cwd, created.id)
      }
      return created
    } finally {
      pendingCreateTasks.delete(key)
    }
  }

  return {
    jiraGuide,
    jiraEnabled,
    jiraSectionFor,
    withJiraGuide,
    runWorktreeSetup,
    createDeveloperWithSetup
  }

}
