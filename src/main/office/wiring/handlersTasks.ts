// Office mode (D106): the IPC channels of the work itself — the activity log, the land and the PR, the
// links, the templates, the notes, the questions and the config export/import (D105, D120).

import type { OfficeWiringContext } from './context'
import { isAdvisorRole } from '../../../shared/officeTypes'
import type { OfficeActivityEntry, OfficeConfigImportPreview, OfficeFlowPlan, OfficeReleaseNotes, OfficeSnapshot } from '../../../shared/officeTypes'
import { IPC } from '../../../shared/ipc'
import { MAX_PATH_LENGTH, assertNonEmptyString } from '../../app/ipcValidation'
import { buildConfigExport, describeConfigChanges, parseConfigImport } from '../officeConfigTransfer'
import { KNOWLEDGE_FOLDER_MAX } from '../officeKnowledge'
import { withTurns } from '../officeActivity'
import { taskSpend } from '../officeBudget'
import { computeMetrics } from '../officeMetrics'
import { asReleaseDays, asTaskPriority, validateDeveloperConfig } from '../officeWiringLogic'
import type { OfficeIpcMain } from './contextTypes'
import type { OfficeWiringDeps } from './types'

export interface RegisterTaskIpcDeps extends Pick<OfficeWiringContext, 'activity' | 'addRepo' | 'askJarvisToBuildKnowledge' | 'buildSnapshot' | 'cleanupDeveloper' | 'compileFlow' | 'continueRestartTasks' | 'deleteTemplate' | 'deps' | 'freshAdvisor' | 'importIssues' | 'importJira' | 'io' | 'landAllForRepo' | 'markAsked' | 'officeTasks' | 'openPrForTask' | 'openTaskLink' | 'questionHub' | 'readSettings' | 'releaseNotes' | 'removeRepo' | 'reportError' | 'resetAdvisors' | 'saveTemplate' | 'sessionNameOf' | 'setDeveloperConfig' | 'setTaskPriority' | 'summarizeFreshAdvisor' | 'titleOf'> {}

export function registerTaskIpc(
  ipcMain: OfficeIpcMain,
  ctx: RegisterTaskIpcDeps,
  fail: (error: unknown) => never,
  dialogs: NonNullable<OfficeWiringDeps['dialogs']>,
  shell: NonNullable<OfficeWiringDeps['shell']>
): void {

  const {
    activity,
    addRepo,
    askJarvisToBuildKnowledge,
    buildSnapshot,
    cleanupDeveloper,
    compileFlow,
    continueRestartTasks,
    deleteTemplate,
    deps,
    freshAdvisor,
    importIssues,
    importJira,
    io,
    landAllForRepo,
    markAsked,
    officeTasks,
    openPrForTask,
    openTaskLink,
    questionHub,
    readSettings,
    releaseNotes,
    removeRepo,
    reportError,
    resetAdvisors,
    saveTemplate,
    sessionNameOf,
    setDeveloperConfig,
    setTaskPriority,
    summarizeFreshAdvisor,
    titleOf
  } = ctx

  // D120: the drawer's activity log: the task's own lines plus the turns of its developer and Tester.
  ipcMain.handle(
    IPC.officeTaskActivity,
    async (_event, rawTaskId: unknown): Promise<readonly OfficeActivityEntry[]> => {
      markAsked()
      try {
        const taskId = assertNonEmptyString(rawTaskId, 'task id')
        const task = await officeTasks.get(taskId)
        if (task === undefined) throw new Error(`No task with id ${taskId}.`)
        const entries = await activity.list(taskId)
        const now = io.now()
        const turns: { at: number; costUsd: number; actor: string; taskId: string }[] = []
        for (const sessionId of [task.developerSession, task.testerSession]) {
          if (sessionId === undefined) continue
          const actor = sessionNameOf(sessionId)
          for (const turn of deps.turnsOf(sessionId)) {
            if (turn.costUsd === null || !Number.isFinite(turn.costUsd)) continue
            if (turn.startedAt < task.createdAt || turn.startedAt > now) continue
            turns.push({ at: turn.startedAt, costUsd: turn.costUsd, actor, taskId })
          }
        }
        return withTurns(entries, turns)
      } catch (error) {
        return fail(error)
      }
    }
  )
  // D120: Land all (by land mode) and Open PR (whatever the mode); a task's brief/PR link opens in main.
  ipcMain.handle(IPC.officeLandAll, async (_event, rawRepoId: unknown): Promise<OfficeSnapshot> => {
    markAsked()
    try {
      await landAllForRepo(assertNonEmptyString(rawRepoId, 'repo id'))
      return await buildSnapshot()
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle(IPC.officeOpenPr, async (_event, rawTaskId: unknown): Promise<OfficeSnapshot> => {
    markAsked()
    try {
      const taskId = assertNonEmptyString(rawTaskId, 'task id')
      const task = await officeTasks.get(taskId)
      if (task === undefined) throw new Error(`No task with id ${taskId}.`)
      await openPrForTask(task)
      return await buildSnapshot()
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle(
    IPC.officeOpenTaskLink,
    async (_event, rawTaskId: unknown, rawKind: unknown): Promise<void> => {
      markAsked()
      try {
        const kind = rawKind === 'pr' ? 'pr' : rawKind === 'brief' ? 'brief' : undefined
        if (kind === undefined) throw new Error('The link kind must be "brief" or "pr".')
        await openTaskLink(shell, assertNonEmptyString(rawTaskId, 'task id'), kind)
      } catch (error) {
        return fail(error)
      }
    }
  )
  // D120: Continue all resumes every task an app restart paused, in priority order.
  ipcMain.handle(IPC.officeContinueAll, async (): Promise<OfficeSnapshot> => {
    markAsked()
    try {
      await continueRestartTasks()
      return await buildSnapshot()
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle(
    IPC.officeSetDeveloperConfig,
    async (_event, rawSessionId: unknown, rawConfig: unknown): Promise<OfficeSnapshot> => {
      markAsked()
      try {
        const sessionId = assertNonEmptyString(rawSessionId, 'session id')
        const config = rawConfig === null ? null : validateDeveloperConfig(rawConfig)
        await setDeveloperConfig(sessionId, config)
        return await buildSnapshot()
      } catch (error) {
        return fail(error)
      }
    }
  )
  ipcMain.handle(IPC.officeAddRepo, async (_event, rawFolder: unknown): Promise<OfficeSnapshot> => {
    markAsked()
    try {
      await addRepo(assertNonEmptyString(rawFolder, 'folder', MAX_PATH_LENGTH))
      return await buildSnapshot()
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle(IPC.officeRemoveRepo, async (_event, rawRepoId: unknown): Promise<OfficeSnapshot> => {
    markAsked()
    try {
      await removeRepo(assertNonEmptyString(rawRepoId, 'repo id'))
      return await buildSnapshot()
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle(IPC.officeBuildKnowledge, async (_event, rawFolder: unknown): Promise<OfficeSnapshot> => {
    markAsked()
    try {
      // Trim before the rule so a field of spaces is refused as empty rather than sent as a folder name.
      const folder = assertNonEmptyString(
        typeof rawFolder === 'string' ? rawFolder.trim() : rawFolder,
        'folder',
        KNOWLEDGE_FOLDER_MAX
      )
      await askJarvisToBuildKnowledge(folder)
      return await buildSnapshot()
    } catch (error) {
      return fail(error)
    }
  })
  // D105: the feature channels of v5 (backlog priority, templates, notes, issues, fresh adviser, cleanup).
  ipcMain.handle(
    IPC.officeSetTaskPriority,
    async (_event, rawTaskId: unknown, rawPriority: unknown): Promise<OfficeSnapshot> => {
      markAsked()
      try {
        const taskId = assertNonEmptyString(rawTaskId, 'task id')
        await setTaskPriority(taskId, asTaskPriority(rawPriority))
        return await buildSnapshot()
      } catch (error) {
        return fail(error)
      }
    }
  )
  ipcMain.handle(IPC.officeSaveTemplate, async (_event, rawTaskId: unknown): Promise<OfficeSnapshot> => {
    markAsked()
    try {
      await saveTemplate(assertNonEmptyString(rawTaskId, 'task id'))
      return await buildSnapshot()
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle(IPC.officeDeleteTemplate, async (_event, rawTemplateId: unknown): Promise<OfficeSnapshot> => {
    markAsked()
    try {
      await deleteTemplate(assertNonEmptyString(rawTemplateId, 'template id'))
      return await buildSnapshot()
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle(IPC.officeReleaseNotes, async (_event, rawDays: unknown): Promise<OfficeReleaseNotes> => {
    markAsked()
    try {
      return await releaseNotes(asReleaseDays(rawDays))
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle(IPC.officeImportIssues, async (_event, rawRepoId: unknown): Promise<OfficeSnapshot> => {
    markAsked()
    try {
      await importIssues(assertNonEmptyString(rawRepoId, 'repo id'))
      return await buildSnapshot()
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle(IPC.officeFreshAdvisor, async (_event, rawRole: unknown): Promise<OfficeSnapshot> => {
    markAsked()
    try {
      const role = typeof rawRole === 'string' ? rawRole.trim() : rawRole
      if (!isAdvisorRole(role)) throw new Error('That role is not an active adviser.')
      await freshAdvisor(role)
      return await buildSnapshot()
    } catch (error) {
      // A fresh conversation that could not start is the person's business: the banner keeps it after the toast.
      reportError('Fresh adviser', error)
      return fail(error)
    }
  })
  // D120: Jira tickets become backlog tasks (refused while the Jira guide is empty).
  ipcMain.handle(
    IPC.officeImportJira,
    async (_event, rawTicketIds: unknown, rawRepoId: unknown): Promise<OfficeSnapshot> => {
      markAsked()
      try {
        const repoId = typeof rawRepoId === 'string' && rawRepoId.trim().length > 0 ? rawRepoId.trim() : null
        await importJira(rawTicketIds, repoId)
        return await buildSnapshot()
      } catch (error) {
        return fail(error)
      }
    }
  )
  // D121: the PM turns the person's plain-words flow into routes of steps; nothing is saved here.
  ipcMain.handle(IPC.officeCompileFlow, async (_event, rawPrompt: unknown): Promise<OfficeFlowPlan> => {
    markAsked()
    try {
      return await compileFlow(rawPrompt)
    } catch (error) {
      reportError('Compile flow', error)
      return fail(error)
    }
  })
  // D122: Office's own numbers over the finished tasks of the last `days` days.
  ipcMain.handle(IPC.officeMetrics, async (_event, rawDays: unknown) => {
    markAsked()
    try {
      const days = Number(rawDays)
      if (!Number.isInteger(days)) throw new Error('days must be a whole number from 1 to 365.')
      const tasks = await officeTasks.list()
      const questions = await questionHub.list()
      const entries = (await Promise.all(tasks.map((task) => activity.list(task.id)))).flat()
      const now = io.now()
      const costByTask = new Map<string, number>()
      for (const task of tasks) {
        // D122: the same developer/Tester spend the task card shows; the adviser cost is added by computeMetrics.
        const spent = taskSpend(task, tasks, deps.turnsOf, now)
        if (spent !== undefined) costByTask.set(task.id, spent)
      }
      return computeMetrics({ tasks, questions, activity: entries, costByTask, days, now })
    } catch (error) {
      return fail(error)
    }
  })
  // D120: summarize first, then fresh; a failed summary leaves the conversation untouched.
  ipcMain.handle(IPC.officeSummarizeFreshAdvisor, async (_event, rawRole: unknown): Promise<OfficeSnapshot> => {
    markAsked()
    try {
      const role = typeof rawRole === 'string' ? rawRole.trim() : rawRole
      if (!isAdvisorRole(role)) throw new Error('That role is not an active adviser.')
      await summarizeFreshAdvisor(role)
      return await buildSnapshot()
    } catch (error) {
      reportError('Summarize adviser', error)
      return fail(error)
    }
  })
  ipcMain.handle(IPC.officeResetAdvisors, async (): Promise<OfficeSnapshot> => {
    markAsked()
    try {
      await resetAdvisors()
      return await buildSnapshot()
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle(IPC.officeCleanupDeveloper, async (_event, rawSessionId: unknown): Promise<OfficeSnapshot> => {
    markAsked()
    try {
      await cleanupDeveloper(assertNonEmptyString(rawSessionId, 'session id'))
      return await buildSnapshot()
    } catch (error) {
      return fail(error)
    }
  })
  // D106: Export writes the templates, the flow and the Developer settings to one .json file the person picked.
  ipcMain.handle(IPC.officeExportConfig, async (): Promise<string | null> => {
    markAsked()
    try {
      const path = await dialogs.chooseSaveFile('sessiondeck-office-config.json')
      if (path === null) return null
      await io.writeFile(path, `${JSON.stringify(buildConfigExport(readSettings(), io.now()), null, 2)}\n`)
      return path
    } catch (error) {
      return fail(error)
    }
  })
  // D106: Import reads and checks the file and says what would change; nothing is saved here (officeSetSettings applies it).
  ipcMain.handle(IPC.officeReadConfigFile, async (): Promise<OfficeConfigImportPreview | null> => {
    markAsked()
    try {
      const path = await dialogs.chooseOpenFile()
      if (path === null) return null
      const text = await io.readFile(path)
      if (text === null) throw new Error(`The file ${path} could not be read.`)
      const config = parseConfigImport(JSON.parse(text) as unknown)
      const changes = describeConfigChanges(readSettings(), config, titleOf)
      return { path, config, changes }
    } catch (error) {
      return fail(error)
    }
  })

}
