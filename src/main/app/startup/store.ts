// App startup (D31, D84, D86): the session store, the window registry, the diagnostics report and the
// helpers that focus a session — the kernel every other startup module builds on.
import { app, dialog, type BrowserWindow } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { homedir, platform as osPlatform, arch as osArch } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { storeFilePath, attentionDir } from '../paths'
import { loadStoreFile, createDebouncedSaver } from '../../store/persistence'
import { SessionStore } from '../../store/SessionStore'
import { createActiveSessions } from '../activeSessions'
import { createMainWindow, focusSessionInWindow } from '../window'
import { createViewerWindowSet } from '../viewerWindows'
import { createChangesWindowSet, pickSessionForChanges } from '../changesWindows'
import { changesBoundsFilePath, createBoundsStore, nodeBoundsStoreIo } from '../changesWindowBounds'
import { createWindowRegistry } from '../windowRegistry'
import { createDiagnostics, defaultProbeTool, errorLogPath } from '../diagnostics'
import { createOpenWindowsStore, openChangesWindowsFilePath } from '../openChangesWindows'
import { defaultWorktreesRoot } from '../../git'
import { errorMessage } from '../../../shared/guards'
import { IPC } from '../../../shared/ipc'
import { warmOpencodeProbe } from '../../opencode'
import { resolveIconPath } from '../iconPaths'
import { logMainError } from '../errorLog'
import { currentMainWindow, userDataDir, type StartupContext } from './context'

const SAVER_DELAY_MS = 400
/** D84: moving/resizing a Changes window saves at most this often. */
const CHANGES_BOUNDS_SAVE_DELAY_MS = 500
/** D84: the renderer needs a moment to switch to Code mode and the Changes tab after the session is focused. */
const ATTACH_FOCUS_DELAY_MS = 450

/**
 * Reads the store and builds the window registry. Returns false when the store could not be read:
 * the user was told and the app is quitting.
 */
export async function createStoreWiring(ctx: StartupContext): Promise<boolean> {
  ctx.userData = userDataDir()
  ctx.storePath = storeFilePath(ctx.userData)
  ctx.attentionSettingsDir = attentionDir(ctx.userData)
  ctx.onError = (where: string, error: unknown): void => logMainError(ctx.userData, where, error)
  ctx.changesBounds = createBoundsStore(changesBoundsFilePath(ctx.userData), nodeBoundsStoreIo(ctx.onError))
  ctx.openChangesStore = createOpenWindowsStore(openChangesWindowsFilePath(ctx.userData), nodeBoundsStoreIo(ctx.onError))

  // D74: find out what the installed OpenCode supports in the background, so the first OpenCode session never waits on it.
  warmOpencodeProbe()

  const iconDeps = {
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    exists: existsSync
  }
  ctx.appIconPath = resolveIconPath('icon.png', iconDeps)
  ctx.trayIconPath = resolveIconPath('tray.png', iconDeps)
  ctx.trayAttentionIconPath = resolveIconPath('tray-attention.png', iconDeps)

  let loaded: Awaited<ReturnType<typeof loadStoreFile>>
  try {
    loaded = await loadStoreFile(ctx.storePath)
  } catch (error) {
    logMainError(ctx.userData, 'store load', error)
    const detail = errorMessage(error)
    dialog.showErrorBox(
      'SessionDeck',
      `Could not read the session store at ${ctx.storePath}.\n\n${detail}\n\n` +
        'The file was left untouched. Fix the problem (permissions, antivirus lock) and start SessionDeck again.'
    )
    app.quit()
    return false
  }
  const { data: initialStoreData, warning } = loaded
  if (warning) {
    logMainError(ctx.userData, 'store load', warning)
    // A corrupt store was recovered as empty: tell the user even though no window exists yet.
    dialog.showErrorBox('SessionDeck', warning)
  }

  const store = new SessionStore(initialStoreData, {
    schedule: (data) => {
      saver.schedule(data)
    }
  }, {
    newId: () => randomUUID(),
    now: () => Date.now()
  })

  const saver = createDebouncedSaver(ctx.storePath, SAVER_DELAY_MS)
  ctx.store = store
  ctx.saver = saver
  ctx.activeSessions = createActiveSessions()

  // Code mode (D31): the main window, plus the Code window while it is popped out. Events go to both.
  const viewerWindows = createViewerWindowSet()
  const changesWindows = createChangesWindowSet()
  const windows = createWindowRegistry<BrowserWindow>({
    createWindow: (role) => createMainWindow({
      preloadPath: ctx.preloadPath,
      iconPath: ctx.appIconPath,
      role,
      parent: currentMainWindow() ?? undefined
    }).window,
    onStateChange: (state) => {
      // A docked/closed Code window must not keep its last session "on screen" (attention + sleep checks).
      if (!state.codePoppedOut) ctx.activeSessions.clearRole('code')
      windows.broadcast(IPC.evWindowState, state)
    },
    onError: ctx.onError
  })
  ctx.viewerWindows = viewerWindows
  ctx.changesWindows = changesWindows
  ctx.windows = windows
  const codeWindowFocused = () => windows.code()?.isFocused() === true

  /** True while ANY SessionDeck window (main or the popped-out Code window) has focus. */
  ctx.isMainWindowFocused = (): boolean => {
    const main = currentMainWindow()
    return (main !== null && !main.isDestroyed() && main.isFocused()) || codeWindowFocused()
  }

  /** Notification / tray click: a Code session opens in the Code window when it is popped out, else in the main window. */
  ctx.focusSession = (id: string): void => {
    const session = store.get().sessions.find((s) => s.id === id)
    const codeWin = windows.code()
    if (session?.worktreeId !== undefined && codeWin !== null) {
      focusSessionInWindow(codeWin, id)
      return
    }
    focusSessionInWindow(currentMainWindow(), id)
  }

  // D86: Settings > Diagnostics. Only versions, tool paths, folder existence and the redacted error-log tail leave main.
  ctx.buildDiagnostics = createDiagnostics({
    appInfo: {
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: osPlatform(),
      arch: osArch()
    },
    probeTool: defaultProbeTool,
    dirs: [
      { name: 'App data', path: ctx.userData },
      { name: 'Worktrees', path: store.getSettings().code.worktreesRoot.length > 0 ? store.getSettings().code.worktreesRoot : defaultWorktreesRoot(homedir()) },
      { name: 'Claude config', path: path.join(homedir(), '.claude') },
      { name: 'Cursor config', path: path.join(homedir(), '.cursor') }
    ],
    pathExists: existsSync,
    readLogTail: (maxLines: number): readonly string[] => {
      try {
        return readFileSync(errorLogPath(ctx.userData), 'utf-8').split(/\r?\n/).filter((line) => line.length > 0).slice(-maxLines)
      } catch {
        return []
      }
    },
    now: () => Date.now()
  })

  /**
   * D84: dock back. Picks an open session of the worktree, shows it in the window focusSession chooses and asks the
   * same renderer for the Changes tab Jarvis opens. The detached window closes only after all of that succeeded.
   */
  ctx.attachChangesWindow = async (worktreeId: string): Promise<void> => {
    const activeId = ctx.activeSessions.get('code') ?? ctx.activeSessions.get('main')
    const session = pickSessionForChanges(store.get().sessions, worktreeId, activeId, (id) => ctx.late.runtime().get(id)?.run === 'running')
    if (session === undefined) throw new Error('This worktree has no session to show the changes on.')
    ctx.focusSession(session.id)
    await new Promise<void>((resolve) => setTimeout(resolve, ATTACH_FOCUS_DELAY_MS))
    const codeWin = windows.code()
    const target = session.worktreeId !== undefined && codeWin !== null ? codeWin : currentMainWindow()
    if (target !== null && !target.isDestroyed()) {
      target.webContents.send(IPC.evJarvisUi, {
        id: randomUUID(),
        mode: 'code',
        action: { kind: 'sidePanel', open: true, tab: 'changes' }
      })
    }
    changesWindows.close(worktreeId)
  }

  /** D84: remembers a detached Changes window's normal (not maximised) bounds, debounced while it is dragged/resized. */
  ctx.trackChangesBounds = (worktreeId: string, win: BrowserWindow): void => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const save = (): void => {
      if (win.isDestroyed()) return
      ctx.changesBounds.set(worktreeId, win.getNormalBounds())
    }
    const schedule = (): void => {
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        save()
      }, CHANGES_BOUNDS_SAVE_DELAY_MS)
    }
    win.on('resize', schedule)
    win.on('move', schedule)
    win.on('close', (): void => {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      save()
    })
  }

  return true
}
