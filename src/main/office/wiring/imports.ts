// Office mode (D105): the saved task templates, the release notes, the GitHub issues and the Jira tickets
// that become backlog tasks, and the office repos the person adds or removes (D102).

import type { OfficeWiringContext } from './context'
import type { OfficeReleaseNotes, OfficeTaskPriority, OfficeTaskTemplate } from '../../../shared/officeTypes'
import { officeFileId } from '../officeLaunch'
import { GH_ISSUE_LIST_ARGS, parseGhIssues, planIssueImport } from '../officeIssues'
import { buildReleaseNotes } from '../officeReleaseNotes'
import type { ReleaseNoteTask } from '../officeReleaseNotes'
import { TEMPLATES_MAX, asJiraTicketIds } from '../officeWiringLogic'
import { OFFICE_REPOS_MAX, localDate } from './rules'

export interface CreateImportsDeps extends Pick<OfficeWiringContext, 'deps' | 'flowRouteForNewTask' | 'flowVersionForNewTask' | 'io' | 'jiraEnabled' | 'officeRepos' | 'officeTasks' | 'readSettings' | 'readTemplates' | 'releaseNotesDir' | 'reportsDir' | 'requireOfficeRepo' | 'settingsStore' | 'writeTemplates'> {}

export interface CreateImportsCapability extends Pick<OfficeWiringContext, 'saveTemplate' | 'deleteTemplate' | 'releaseNotes' | 'importIssues' | 'setTaskPriority' | 'importJira' | 'addRepo' | 'removeRepo'> {}

export function createImports(ctx: CreateImportsDeps): CreateImportsCapability {

  const {
    deps,
    flowRouteForNewTask,
    flowVersionForNewTask,
    io,
    jiraEnabled,
    officeRepos,
    officeTasks,
    readSettings,
    readTemplates,
    releaseNotesDir,
    reportsDir,
    requireOfficeRepo,
    settingsStore,
    writeTemplates
  } = ctx

  // ---- D105: saved templates, release notes, GitHub issues ----------------------------------------------------------
  const saveTemplate = async (taskId: string): Promise<void> => {
    const task = await officeTasks.get(taskId)
    if (task === undefined) throw new Error(`No task with id ${taskId}.`)
    const template: OfficeTaskTemplate = {
      id: io.newId(),
      title: task.title,
      description: task.description,
      ...(task.repoId !== undefined ? { repoId: task.repoId } : {}),
      ...(task.priority !== undefined ? { priority: task.priority } : {})
    }
    // The newest 50 win: templates are a shortcut list, not a history.
    await writeTemplates([...readTemplates(), template].slice(-TEMPLATES_MAX))
  }

  const deleteTemplate = async (templateId: string): Promise<void> => {
    const templates = readTemplates()
    if (!templates.some((template) => template.id === templateId)) return
    await writeTemplates(templates.filter((template) => template.id !== templateId))
  }

  /** D105: release notes from the reports of the tasks finished in the last `days`, saved under office/release-notes. */
  const releaseNotes = async (days: number): Promise<OfficeReleaseNotes> => {
    const now = io.now()
    const from = now - days * 24 * 60 * 60 * 1000
    const tasks = await officeTasks.list()
    const repos = officeRepos()
    const noted: ReleaseNoteTask[] = []
    for (const task of tasks) {
      if (task.status !== 'done' || task.report === undefined) continue
      if (task.updatedAt < from || task.updatedAt > now) continue
      // Read the file directly: building notes must not mark the person's inbox as read.
      const text = await io.readFile(io.join(reportsDir, `${officeFileId(task.id)}.md`))
      const repoName = task.repoId === undefined ? undefined : repos.find((repo) => repo.id === task.repoId)?.name
      noted.push({
        id: task.id,
        title: task.title,
        ...(repoName !== undefined ? { repoName } : {}),
        doneAt: task.updatedAt,
        report: text ?? task.report.summary
      })
    }
    const markdown = buildReleaseNotes({ tasks: noted, from, to: now })
    const path = io.join(releaseNotesDir, `${localDate(now)}-${days}d.md`)
    await io.mkdir(releaseNotesDir)
    await io.writeFile(path, markdown)
    return { markdown, path, taskCount: noted.length }
  }

  /**
   * D105: the open GitHub issues of an office repo become backlog tasks; a re-import updates the tasks still in the
   * backlog and never duplicates one. gh's own failure is one plain sentence for the person.
   */
  const importIssues = async (repoId: string): Promise<void> => {
    const repo = officeRepos().find((candidate) => candidate.id === repoId)
    if (repo === undefined) throw new Error('That repository is not one of the office repos.')
    let stdout: string
    try {
      stdout = await deps.runGh(repo.path, GH_ISSUE_LIST_ARGS)
    } catch {
      throw new Error('GitHub CLI is not set up')
    }
    const plan = planIssueImport(await officeTasks.list(), parseGhIssues(stdout), repoId)
    for (const issue of plan.create) {
      // D121/D122: an imported issue follows the person's flow when a route matches it, copied onto the task.
      const flowRoute = flowRouteForNewTask({ title: issue.title, description: issue.description })
      const flowVersion = flowRoute === undefined ? undefined : flowVersionForNewTask()
      await officeTasks.create({
        title: issue.title,
        description: issue.description,
        origin: 'user',
        backlog: true,
        repoId,
        ...(flowRoute !== undefined ? { flowRouteId: flowRoute.id, flowRoute } : {}),
        ...(flowVersion !== undefined ? { flowVersion } : {}),
        issue: issue.issue
      })
    }
    for (const change of plan.update) {
      await officeTasks.update(change.taskId, { title: change.title, description: change.description })
    }
  }

  /** D105: sets one task's priority (0..3); the store keeps the task and adds no note (a sort key, not an event). */
  const setTaskPriority = async (taskId: string, priority: OfficeTaskPriority): Promise<void> => {
    await officeTasks.update(taskId, { priority })
  }

  /**
   * D120: Jira tickets become backlog tasks, one per ticket id that has no task yet (a re-import never duplicates).
   * Jira is off until the person writes a guide, because Office cannot read or comment without one.
   */
  const importJira = async (rawTicketIds: unknown, repoId: string | null | undefined): Promise<void> => {
    if (!jiraEnabled()) throw new Error('Write a Jira guide in Office setup first.')
    const ticketIds = asJiraTicketIds(rawTicketIds)
    const repo = repoId === null || repoId === undefined ? undefined : requireOfficeRepo(repoId)
    const existing = new Set(
      (await officeTasks.list())
        .flatMap((task) => (task.ticketId === undefined ? [] : [task.ticketId.trim()]))
        .filter((id) => id.length > 0)
    )
    for (const ticketId of ticketIds) {
      // A task that already names this ticket is the ticket's task, whatever its status.
      if (existing.has(ticketId)) continue
      const description = `Jira ticket ${ticketId}. Read it with the Jira guide in your brief before planning.`
      // D121/D122: an imported ticket follows the person's flow when a route matches it, copied onto the task.
      const flowRoute = flowRouteForNewTask({ title: ticketId, description })
      const flowVersion = flowRoute === undefined ? undefined : flowVersionForNewTask()
      await officeTasks.create({
        title: ticketId,
        description,
        origin: 'user',
        backlog: true,
        ticketId,
        ...(flowRoute !== undefined ? { flowRouteId: flowRoute.id, flowRoute } : {}),
        ...(flowVersion !== undefined ? { flowVersion } : {}),
        ...(repo !== undefined ? { repoId: repo.id } : {})
      })
      existing.add(ticketId)
    }
  }

  /** D102: adds the repo to SessionDeck's list (Code mode sees it too) and then to the office repos. */
  const addRepo = async (folder: string): Promise<void> => {
    const repo = await deps.addRepo(folder)
    const settings = readSettings()
    if (settings.repoIds.includes(repo.id)) return
    const repoIds = [...settings.repoIds, repo.id].slice(-OFFICE_REPOS_MAX)
    await settingsStore.write({ ...settings, repoIds })
  }

  /** D102: removes it from the office list only; its worktrees, sessions and files stay in Code mode. */
  const removeRepo = async (repoId: string): Promise<void> => {
    const settings = readSettings()
    if (!settings.repoIds.includes(repoId)) return
    await settingsStore.write({ ...settings, repoIds: settings.repoIds.filter((id) => id !== repoId) })
  }

  return {
    saveTemplate,
    deleteTemplate,
    releaseNotes,
    importIssues,
    setTaskPriority,
    importJira,
    addRepo,
    removeRepo
  }

}
