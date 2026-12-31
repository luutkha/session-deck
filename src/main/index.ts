// SessionDeck's Electron main entry (D31): the uncaught-error handlers, the single-instance lock,
// the pre-ready GPU decision and the call into the startup (src/main/app/startup/start.ts).
import { app } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { showMainWindow } from './app/window'
import { logMainError } from './app/errorLog'
import { classifyGpu } from './app/gpuInfo'
import { createGpuModeStore, decideAcceleration, gpuModeFilePath } from './app/gpuMode'
import { currentMainWindow, userDataDir } from './app/startup/context'
import { gpuState } from './app/startup/gpu'
import { startApp } from './app/startup/start'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

/** The preload script of the renderer, resolved next to the built main entry. */
const preloadPath = path.join(__dirname, '../preload/index.mjs')

// Installed before any window exists. Without these, an uncaught exception or unhandled rejection in the main
// process shows Electron's blocking error dialog and leaves the app wedged. They are logged instead.
process.on('uncaughtException', (error: Error) => {
  logMainError(userDataDir(), 'uncaughtException', error)
})

process.on('unhandledRejection', (reason: unknown) => {
  logMainError(userDataDir(), 'unhandledRejection', reason)
})

const gotTheLock = app.requestSingleInstanceLock()

if (!gotTheLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    showMainWindow(currentMainWindow())
  })

  // No-GPU support: hardware acceleration must be decided BEFORE ready. A PC whose last run rendered in software
  // starts with acceleration off (no more WebGL-on-SwiftShader burning the CPU); every 10th launch keeps it on to
  // re-check. SESSIONDECK_GPU=on|off overrides the file. Never fatal: a broken file only means the default.
  try {
    const userDataForGpu = userDataDir()
    const store = createGpuModeStore({
      filePath: gpuModeFilePath(userDataForGpu),
      readFileSync: (filePath) => readFileSync(filePath, 'utf-8'),
      writeFileSync: (filePath, text) => writeFileSync(filePath, text, 'utf-8'),
      mkdirSync: (dirPath) => {
        mkdirSync(dirPath, { recursive: true })
      },
      onError: (where, error) => logMainError(userDataForGpu, where, error)
    })
    gpuState.modeStore = store
    store.recordLaunch()
    if (decideAcceleration(store.load(), process.env.SESSIONDECK_GPU).disable) {
      app.disableHardwareAcceleration()
      gpuState.accelerationDisabled = true
      // Sane answer for an IPC call that arrives before detection ran.
      gpuState.info = classifyGpu({ featureStatus: null, devices: [], accelerationDisabled: true })
    }
  } catch (error) {
    logMainError(userDataDir(), 'gpu mode', error)
  }

  app.whenReady().then(() => startApp({ preloadPath })).catch((error: unknown) => {
    logMainError(userDataDir(), 'startup', error)
  })
}
