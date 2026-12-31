// Office mode (D102): the service that starts the advisers, the completion reports (D145) and the project
// memory — the lessons of the finished tasks (D104).

import type { OfficeWiringContext } from './context'
import { dirname } from 'node:path'
import { createOfficeService } from '../officeService'
import { LESSONS_FILE, LESSONS_MAX, appendLessons, expectsJiraConfirm, parseLessons } from '../officeWiringLogic'
import { readTaskReport, saveTaskReport } from './briefs'
import type { OfficeReportDeps } from './briefs'

export interface CreateServiceDeps extends Pick<OfficeWiringContext, 'advisorRoles' | 'availableRepos' | 'deps' | 'io' | 'knowledgeHub' | 'officeAdvisorCwd' | 'officeTasks' | 'readSettings' | 'reportError' | 'reportsDir' | 'sessionsApi' | 'template'> {}

export interface CreateServiceCapability extends Pick<OfficeWiringContext, 'service' | 'reportDeps' | 'saveReport' | 'readReport' | 'lessonsPath' | 'readLessons' | 'saveLessons'> {}

export function createService(ctx: CreateServiceDeps): CreateServiceCapability {

  const {
    advisorRoles,
    availableRepos,
    deps,
    io,
    knowledgeHub,
    officeAdvisorCwd,
    officeTasks,
    readSettings,
    reportError,
    reportsDir,
    sessionsApi,
    template
  } = ctx

  const service = createOfficeService({
    getConfig: () => {
      const settings = readSettings()
      return {
        hubRoot: settings.hubRoot,
        questionHubPath: settings.questionHubPath,
        templates: settings.templates,
        customRoles: settings.customRoles
      }
    },
    template,
    ensureHub: (role) => knowledgeHub.ensure(template(role).hubFolder),
    sessions: sessionsApi,
    // D108: a non-Claude adviser (Cursor's .cursor/mcp.json, OpenCode's instructions) keeps its files in its own folder
    // under the workspace, so that folder must exist before its session starts. Developers without a repo keep the root.
    advisorCwd: officeAdvisorCwd,
    advisorRoles,
    createWorktree: deps.createWorktree,
    // D102: the folder of the worktree a developer was started in (Code mode's own record).
    worktreePath: (worktreeId) => deps.store.get().worktrees?.find((worktree) => worktree.id === worktreeId)?.path,
    onError: (message) => reportError('Start team', message)
  })

  // ---- D102: completion reports -----------------------------------------------------------------------------------
  const reportDeps: OfficeReportDeps = {
    reportsDir,
    join: io.join,
    readFile: io.readFile,
    writeFile: io.writeFile,
    mkdir: io.mkdir,
    tasks: officeTasks,
    now: io.now,
    notify: deps.notify,
    reportSound: () => readSettings().reportSound,
    playSound: deps.playSound,
    // D119: a test-only PASS with a ticket is followed by the Jira confirm; the person gets that one notice instead.
    expectsJiraConfirm: (task) => expectsJiraConfirm(task)
  }

  const saveReport = (taskId: string, markdown: string): Promise<void> => saveTaskReport(reportDeps, taskId, markdown)

  const readReport = (taskId: string): Promise<string> => readTaskReport(reportDeps, taskId)

  // ---- D104: the project memory (lessons of finished tasks) --------------------------------------------------------
  /** The memory file sits in the Tech Lead's hub; the hub folder is created when the first lesson is written. */
  const lessonsPath = async (): Promise<string> =>
    io.join(await knowledgeHub.ensure(template('techlead').hubFolder), LESSONS_FILE)

  /** A sync read: the brief and the snapshot both need it whole, and the file stays small (newest 200 lines). */
  const readLessons = (): readonly string[] => {
    try {
      return parseLessons(
        io.readFileSync(io.join(knowledgeHub.hubPath(template('techlead').hubFolder), LESSONS_FILE))
      )
    } catch (error) {
      deps.onError('office project memory', error)
      return []
    }
  }

  /** Writes are chained, so two tasks closed at once cannot lose each other's lessons. */
  let lessonWrites: Promise<void> = Promise.resolve()

  const saveLessons = (taskId: string, lessons: readonly string[]): Promise<void> => {
    const run = lessonWrites.then(async () => {
      const task = await officeTasks.get(taskId)
      // The tag names the repo the task worked on, so a lesson reads as "about this project" or "general".
      const repoName =
        task?.repoId === undefined ? undefined : availableRepos().find((repo) => repo.id === task.repoId)?.name
      const date = new Date(io.now()).toISOString().slice(0, 10)
      const lines = lessons.map((lesson) => `${date} [${repoName ?? 'general'}] ${lesson}`)
      const path = await lessonsPath()
      const text = appendLessons(await io.readFile(path), lines, LESSONS_MAX)
      await io.mkdir(dirname(path))
      await io.writeFile(path, text)
    })
    lessonWrites = run.then(() => undefined, () => undefined)
    return run
  }

  return {
    service,
    reportDeps,
    saveReport,
    readReport,
    lessonsPath,
    readLessons,
    saveLessons
  }

}
