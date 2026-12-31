// App startup (D31, D30, D50, D60, D87): the Code-mode wiring (repos, worktrees, changes and diffs),
// the quota guard, the launch resume and the startup steps that run before the window is created.
import path from 'node:path'
import { ipcMain, shell } from 'electron'
import { appendFile, readFile, rm, writeFile } from 'node:fs/promises'
import { createCrashRestore, RUN_MARKER_FILE } from '../crashRestore'
import { logMainError } from '../errorLog'
import { IPC } from '../../../shared/ipc'
import { homedir } from 'node:os'
import { createCodeWiring } from '../codeWiring'
import { startQuotaWiring } from '../../quota/quotaWiring'
import { quotaMarkersFilePath } from '../../quota/quotaMarkers'
import { createLaunchResume, RESUME_FILE_NAME } from '../launchResume'
import { createGhCheck, runGh } from '../../git'
import { whenOpencodeProbeSettled } from '../../opencode'
import type { StartupContext } from './context'

/** Builds Code mode, starts the quota guard and runs the startup steps. */
export async function createCodeWiringModule(ctx: StartupContext): Promise<void> {
  // Code mode (D31): repos, worktrees, changes and diffs.
  // D60: an e2e run lists the pages it would open instead of opening a browser on the PC (inert when unset).
  const openedUrlsFile = process.env.SESSIONDECK_E2E_OPENED_URLS_FILE
  const code = createCodeWiring({
    store: ctx.store, controller: ctx.controller, broadcast: ctx.sendToWindow, homedir: homedir(), now: () => Date.now(), onError: ctx.onError,
    openExternal: (url) => openedUrlsFile ? appendFile(openedUrlsFile, `${url}\n`, 'utf-8') : shell.openExternal(url),
    ghReady: process.env.SESSIONDECK_E2E_NO_GH === '1' ? async () => false : createGhCheck(runGh, () => Date.now(), homedir())
  })
  ctx.code = code

  // Quota thresholds and reset notices (see quota/quotaGuard.ts). Markers survive restarts. Every guard alert goes
  // through the autopilot first (it adds the sleep/wake offer or acts by itself).
  startQuotaWiring({
    ...ctx.quotaDelivery,
    usage: ctx.usage,
    getSettings: () => ctx.store.getSettings().quota,
    markersFile: quotaMarkersFilePath(ctx.userData),
    now: () => Date.now(),
    // D105: a 5-hour reset continues the Office tasks Claude's usage limit paused. The hook still goes through the
    // autopilot itself, and only the 5-hour window's reset pauses Office work (the weekly one does not cut a turn).
    autopilot: {
      onAlert: (alert) => {
        if (alert.kind === 'reset' && alert.window === 'fiveHour') ctx.late.officeRef()?.onQuotaReset()
        return ctx.features.autopilot.onAlert(alert)
      }
    }
  })

  // Sessions saved without a Claude conversation id get one now, so they start fresh instead of resuming a random id.
  ctx.controller.initializeRestoredSessions()

  // Resume on launch (D50): the sessions that were running when the app last quit start again in the background.
  const resumeFile = path.join(ctx.userData, RESUME_FILE_NAME)
  const launchResume = createLaunchResume({
    readFile: () => readFile(resumeFile, 'utf-8'),
    writeFile: (text) => writeFile(resumeFile, text, 'utf-8'),
    getSessions: () => ctx.store.get().sessions,
    subscribeRuntime: (listener) => ctx.runtime.subscribe(listener),
    resume: (id) => ctx.controller.resumeInBackground(id),
    enabled: () => ctx.store.getSettings().launch.resumeRunning,
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (timer) => clearTimeout(timer),
    onError: ctx.onError
  })
  ctx.launchResume = launchResume
  // D87: these startup steps do not depend on each other (files read, hook server listening, Jarvis launch files written),
  // so they run together instead of one after the other before the window can be created. Every one of them must be done
  // before any session starts (resumed sessions need the hook server's env and Jarvis's launch files).
  const [resumeIds] = await Promise.all([
    launchResume.loadSaved(),
    ctx.features.loadTimeline(),
    ctx.attention.start(),
    ctx.jarvis.start().catch((error: unknown) => ctx.onError('jarvis start', error)),
    ctx.office.start().catch((error: unknown) => ctx.onError('office start', error))
  ])
  launchResume.startTracking()

  // D151 (#22): a run marker left by the last run means it did not quit cleanly; the notice says what was running.
  const runMarkerFile = path.join(ctx.userData, RUN_MARKER_FILE)
  const crashRestore = createCrashRestore({
    readMarker: () => readFile(runMarkerFile, 'utf-8'),
    writeMarker: (text) => writeFile(runMarkerFile, text, 'utf-8'),
    removeMarker: () => rm(runMarkerFile, { force: true }),
    now: () => Date.now(),
    pid: process.pid,
    resume: (id) => ctx.controller.resumeInBackground(id),
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    onError: ctx.onError
  })
  ctx.crashRestore = crashRestore
  await crashRestore.begin(resumeIds, ctx.store.get().sessions, ctx.store.getSettings().launch.resumeRunning)
  const crashReport = crashRestore.report()
  if (crashReport !== null) {
    logMainError(ctx.userData, 'previous run', new Error(`ended without a clean quit; ${crashReport.sessions.length} session(s) were running (restarted: ${String(crashReport.restarted)})`))
  }
  ipcMain.handle(IPC.crashReportGet, async () => crashRestore.report())
  ipcMain.handle(IPC.crashReportDismiss, async (): Promise<void> => crashRestore.dismiss())
  ipcMain.handle(IPC.crashRestore, async (): Promise<number> => crashRestore.restore())
  // Test seam: lets an end-to-end script reach the hook server of this run. Does nothing unless the variable is set.
  if (process.env.SESSIONDECK_E2E_ENDPOINT_FILE) {
    writeFile(process.env.SESSIONDECK_E2E_ENDPOINT_FILE, JSON.stringify(ctx.attention.endpoint()), 'utf-8').catch((error: unknown) => ctx.onError('e2e endpoint file', error))
  }
  ctx.sleepScheduler.start()
  ctx.keepCacheScheduler.start()
  // After the hook server is up: a resumed session needs its env (port, token) to report attention and status.
  // D87: wait (at most 3 s, off the startup path) for the OpenCode probe, so a resumed OpenCode session never falls back to the
  // synchronous probe that blocks this thread. The window below does not wait for it.
  void whenOpencodeProbeSettled(3000).then((): void => launchResume.resumeSaved(resumeIds))
}
