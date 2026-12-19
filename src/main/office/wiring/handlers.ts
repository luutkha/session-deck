// Office mode (D106): the IPC channels the window calls. Electron is imported lazily, so importing this
// module (tests, tooling) needs no Electron and the app never touches it before the window asks.

import type { OfficeWiringContext } from './context'
import { plainError } from '../officeWiringLogic'
import { registerScreenIpc } from './handlersScreen'
import { registerTaskIpc } from './handlersTasks'

export interface CreateHandlersDeps extends Pick<OfficeWiringContext, 'activity' | 'addRepo' | 'applyAnswers' | 'askJarvisToBuildKnowledge' | 'buildSnapshot' | 'cleanupDeveloper' | 'compileFlow' | 'continueRestartTasks' | 'createDeveloperWithSetup' | 'deleteTemplate' | 'deps' | 'freshAdvisor' | 'importIssues' | 'importJira' | 'io' | 'landAllForRepo' | 'markAsked' | 'maybeAutoStartBacklog' | 'officeRepos' | 'officeTasks' | 'openPrForTask' | 'openTaskLink' | 'questionHub' | 'readReport' | 'readSettings' | 'releaseNotes' | 'removeRepo' | 'reportError' | 'requestPlanChanges' | 'resetAdvisors' | 'saveSettings' | 'saveTemplate' | 'service' | 'sessionNameOf' | 'setDeveloperConfig' | 'setErrors' | 'setTaskPriority' | 'submitTask' | 'summarizeFreshAdvisor' | 'taskAction' | 'titleOf'> {}

export function createHandlers(ctx: CreateHandlersDeps): { readonly registerIpc: () => void } {

  const {
    deps
  } = ctx

  const handlers = {
    registerIpc(): void {

      // Loaded lazily so importing this module (tests, tooling) needs no Electron.
      void import('electron')
        .then((electron) => {
          const { ipcMain } = electron
          const fail = (error: unknown): never => {
            throw plainError(error)
          }
          // D106: the person's own Save/Open dialogs; tests pass deps.dialogs so Electron is never needed.
          const dialogs = deps.dialogs ?? {
            chooseSaveFile: async (defaultName: string): Promise<string | null> => {
              const result = await electron.dialog.showSaveDialog({
                defaultPath: defaultName,
                filters: [{ name: 'Office config', extensions: ['json'] }]
              })
              return result.canceled || result.filePath === '' ? null : result.filePath
            },
            chooseOpenFile: async (): Promise<string | null> => {
              const result = await electron.dialog.showOpenDialog({
                properties: ['openFile'],
                filters: [{ name: 'Office config', extensions: ['json'] }]
              })
              return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0] ?? null
            }
          }
          // D120: the real shell for the task links; tests pass deps.shell so Electron is never needed.
          const shell = deps.shell ?? electron.shell

          registerScreenIpc(ipcMain, ctx, fail)
          registerTaskIpc(ipcMain, ctx, fail, dialogs, shell)
        })
        .catch((error: unknown) => deps.onError('office IPC', error))
    }
  }

  return handlers

}
