// App startup (D44, D86): the tray icon and its close-to-tray menu, plus the shutdown sequence that saves
// the running sessions before it stops the schedulers, flushes the store and kills the sessions.
import { app, session } from 'electron'
import { attachTrayWiring } from '../trayWiring'
import { isQuitting, markQuitting } from '../quitState'
import { logMainError } from '../errorLog'
import { killAllBoundedChildren } from '../boundedChild'
import { showMainWindow } from '../window'
import { currentMainWindow, type StartupContext } from './context'

/** Attaches the tray and the shutdown sequence. */
export function attachStartupTray(ctx: StartupContext): void {
  // Tray icon and menu, close-to-tray (the window is hidden, sessions keep running). Never throws.
  const trayWiring = attachTrayWiring({
    win: ctx.win,
    store: ctx.store,
    runtime: ctx.runtime,
    notifier: ctx.notifier,
    trayIconPath: ctx.trayIconPath,
    trayAttentionIconPath: ctx.trayAttentionIconPath,
    userDataDir: ctx.userData,
    onError: ctx.onError,
    focusSession: ctx.focusSession
  })

  async function runShutdownStep(step: string, action: () => void | Promise<void>): Promise<void> {
    try {
      await action()
    } catch (error) {
      logMainError(ctx.userData, `shutdown: ${step}`, error)
    }
  }

  async function shutdown(): Promise<void> {
    // First: the list of running sessions is saved before the kills below would empty it.
    await runShutdownStep('save running sessions', () => ctx.launchResume.stop())
    ctx.sleepScheduler.stop()
    ctx.keepCacheScheduler.stop()
    clearInterval(ctx.workerSweep)
    ctx.workers.dispose()
    ctx.promptQueue.stop()
    await runShutdownStep('jarvis', () => ctx.jarvis.stop())
    await runShutdownStep('office', () => ctx.office.stop())
    await runShutdownStep('timeline + autopilot', () => ctx.features.shutdown())
    await runShutdownStep('code mode', () => ctx.code.shutdown())
    await runShutdownStep('last active', () => ctx.lastActive.flush())
    await runShutdownStep('close Code window', () => ctx.windows.closeCode())
    await runShutdownStep('flush store', () => ctx.saver.flush())
    // Chromium commits localStorage in batches (~3 s); a slow quit that is cut short would lose the last UI prefs.
    await runShutdownStep('flush renderer storage', () => session.defaultSession.flushStorageData())
    await runShutdownStep('kill sessions', () => ctx.pty.killAll())
    // A CLI call still running (an `opencode db` usage poll, a session list) would outlive the app on Windows.
    await runShutdownStep('kill CLI calls', () => killAllBoundedChildren())
    await runShutdownStep('dispose pty', () => ctx.pty.dispose())
    await runShutdownStep('stop attention', () => ctx.attention.stop())
    await runShutdownStep('dispose tray', () => trayWiring.stop())
    // D151 (#22): last of all, so a quit cut short anywhere above still counts as not clean at the next start.
    await runShutdownStep('run marker', () => ctx.crashRestore.end())
  }

  let shutdownStarted = false
  let shutdownDone = false

  app.on('before-quit', (event) => {
    markQuitting()
    if (shutdownDone) return
    // Electron does not await async listeners, so the quit is held until the shutdown steps finish.
    event.preventDefault()
    if (shutdownStarted) return
    shutdownStarted = true
    void shutdown().then(() => {
      shutdownDone = true
      app.quit()
    })
  })

  // D151: macOS keeps the app in the Dock after its window is closed to the tray; clicking the Dock icon brings it back.
  app.on('activate', () => {
    showMainWindow(currentMainWindow())
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !isQuitting()) {
      app.quit()
    }
  })
}
