// Office mode (D106): the IPC channels of the Office screen — the state, the team, a new developer, the
// answers, a submitted task, the settings, a task action and the report (D109: one path for the window).

import type { OfficeWiringContext } from './context'
import type { OfficeSnapshot } from '../../../shared/officeTypes'
import { nextPlanVersion } from '../../../shared/officeFlowPlan'
import { IPC } from '../../../shared/ipc'
import { assertNonEmptyString } from '../../app/ipcValidation'
import { validateOfficeSettings } from '../officeConfigFile'
import { asAnswerInputs, asDeveloperAgent, asSubmitOptions, asTaskAction } from '../officeWiringLogic'
import type { OfficeIpcMain } from './contextTypes'

export interface RegisterScreenIpcDeps extends Pick<OfficeWiringContext, 'applyAnswers' | 'buildSnapshot' | 'createDeveloperWithSetup' | 'markAsked' | 'maybeAutoStartBacklog' | 'officeRepos' | 'readReport' | 'readSettings' | 'requestPlanChanges' | 'saveSettings' | 'service' | 'setErrors' | 'submitTask' | 'taskAction'> {}

export function registerScreenIpc(
  ipcMain: OfficeIpcMain,
  ctx: RegisterScreenIpcDeps,
  fail: (error: unknown) => never
): void {

  const {
    applyAnswers,
    buildSnapshot,
    createDeveloperWithSetup,
    markAsked,
    maybeAutoStartBacklog,
    officeRepos,
    readReport,
    readSettings,
    requestPlanChanges,
    saveSettings,
    service,
    setErrors,
    submitTask,
    taskAction
  } = ctx

  ipcMain.handle(IPC.officeState, async (): Promise<OfficeSnapshot> => {
    markAsked()
    try {
      return await buildSnapshot()
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle(IPC.officeStartAdvisors, async (): Promise<OfficeSnapshot> => {
    markAsked()
    try {
      await service.ensureAllAdvisors()
      // D145: Start team also drains the backlog when Auto-start is on and the board is clear.
      await maybeAutoStartBacklog()
      return await buildSnapshot()
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle(
    IPC.officeCreateDeveloper,
    async (
      _event,
      rawName: unknown,
      rawWorktreeId: unknown,
      rawRepoId: unknown,
      rawAgent: unknown
    ): Promise<OfficeSnapshot> => {
      markAsked()
      try {
        const name = assertNonEmptyString(rawName, 'developer name', 60)
        const worktreeId =
          rawWorktreeId === null || rawWorktreeId === undefined
            ? undefined
            : assertNonEmptyString(rawWorktreeId, 'worktree id')
        const repoId =
          rawRepoId === null || rawRepoId === undefined ? undefined : assertNonEmptyString(rawRepoId, 'repo id')
        // D106: the agent the person picked (absent = the Developer settings' agent, applied by createSession).
        const agent = asDeveloperAgent(rawAgent)
        if (repoId !== undefined && !officeRepos().some((repo) => repo.id === repoId)) {
          throw new Error('That repository is not one of the office repos.')
        }
        await createDeveloperWithSetup({
          name,
          ...(worktreeId !== undefined ? { worktreeId } : {}),
          ...(repoId !== undefined ? { repoId } : {}),
          ...(agent !== undefined ? { agent } : {})
        })
        return await buildSnapshot()
      } catch (error) {
        return fail(error)
      }
    }
  )
  ipcMain.handle(
    IPC.officeAnswerQuestion,
    async (_event, rawId: unknown, rawAnswer: unknown): Promise<OfficeSnapshot> => {
      markAsked()
      try {
        const questionId = assertNonEmptyString(rawId, 'question id')
        const text = assertNonEmptyString(rawAnswer, 'answer', 4000)
        // The old one-answer channel is the same path as one structured answer: it releases a hold the same way.
        await applyAnswers([{ questionId, selected: [], text }])
        return await buildSnapshot()
      } catch (error) {
        return fail(error)
      }
    }
  )
  ipcMain.handle(IPC.officeAnswerQuestions, async (_event, raw: unknown): Promise<OfficeSnapshot> => {
    markAsked()
    try {
      await applyAnswers(asAnswerInputs(raw))
      return await buildSnapshot()
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle(
    IPC.officeSubmitTask,
    async (
      _event,
      rawTitle: unknown,
      rawDescription: unknown,
      rawRepoId: unknown,
      rawOptions: unknown
    ): Promise<OfficeSnapshot> => {
      markAsked()
      try {
        const title = assertNonEmptyString(rawTitle, 'task title', 120)
        const description = assertNonEmptyString(rawDescription, 'task description', 8000)
        const repoId =
          rawRepoId === null || rawRepoId === undefined ? undefined : assertNonEmptyString(rawRepoId, 'repo id')
        // D105: the New task form's extras (backlog + priority), validated before the task exists.
        const options = asSubmitOptions(rawOptions)
        return await submitTask({
          title,
          description,
          ...(repoId !== undefined ? { repoId } : {}),
          ...(Object.keys(options).length > 0 ? { options } : {})
        })
      } catch (error) {
        return fail(error)
      }
    }
  )
  ipcMain.handle(IPC.officeSetSettings, async (_event, raw: unknown): Promise<OfficeSnapshot> => {
    markAsked()
    try {
      // D122: the window sends its plan without a version (or with the old one); a changed save bumps it so a
      // task's copied route can be told apart, while an identical save keeps the number.
      const next = validateOfficeSettings(raw)
      const previous = readSettings().flowPlan
      if (next.flowPlan !== undefined) {
        const version = nextPlanVersion(previous, next.flowPlan)
        await saveSettings({ ...next, flowPlan: { ...next.flowPlan, version } })
      } else {
        await saveSettings(next)
      }
      return await buildSnapshot()
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle(
    IPC.officeTaskAction,
    async (_event, rawTaskId: unknown, rawAction: unknown): Promise<OfficeSnapshot> => {
      markAsked()
      try {
        const taskId = assertNonEmptyString(rawTaskId, 'task id')
        await taskAction(taskId, asTaskAction(rawAction))
        return await buildSnapshot()
      } catch (error) {
        return fail(error)
      }
    }
  )
  ipcMain.handle(
    IPC.officePlanFeedback,
    async (_event, rawTaskId: unknown, rawText: unknown): Promise<OfficeSnapshot> => {
      markAsked()
      try {
        const taskId = assertNonEmptyString(rawTaskId, 'task id')
        // Trimmed before the rule, so a field of spaces is refused as empty instead of sent as a feedback.
        const text = assertNonEmptyString(
          typeof rawText === 'string' ? rawText.trim() : rawText,
          'plan feedback',
          4000
        )
        await requestPlanChanges(taskId, text)
        return await buildSnapshot()
      } catch (error) {
        return fail(error)
      }
    }
  )
  ipcMain.handle(IPC.officeDismissErrors, async (): Promise<OfficeSnapshot> => {
    markAsked()
    try {
      setErrors([])
      return await buildSnapshot()
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle(IPC.officeReadReport, async (_event, rawTaskId: unknown): Promise<string> => {
    markAsked()
    try {
      return await readReport(assertNonEmptyString(rawTaskId, 'task id'))
    } catch (error) {
      return fail(error)
    }
  })

}
