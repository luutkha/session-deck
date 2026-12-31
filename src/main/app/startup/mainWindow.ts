// App startup (D71, D83, D86, D87, D148, D149): the main window, the detached Changes windows, the first
// GPU classification and the Notes readers (the folder branch and the live PR status).
import { screen } from 'electron'
import { createMainWindow, CHANGES_DEFAULT_SIZE } from '../window'
import { fitBounds } from '../changesWindowBounds'
import { restorableIds, shouldForgetOnClose } from '../openChangesWindows'
import { isQuitting } from '../quitState'
import { wireAttentionNotices } from '../../notify/attentionWiring'
import { createFolderBranchReader, runGitBranch } from '../../notes/folderBranch'
import { createLinkStatusReader, createLinkStatusRun, e2eLinkStatusRun } from '../../notes/linkStatus'
import { startGpuDetection } from './gpu'
import { setMainWindow, type StartupContext } from './context'

/** Wires the desktop notices, creates the main window and the readers the Notes panel needs. */
export function createMainWindowWiring(ctx: StartupContext): void {
  // Desktop notification for permission requests and finished turns (the attention manager raises each once).
  wireAttentionNotices({
    attention: ctx.attention,
    store: ctx.store,
    runtime: ctx.runtime,
    notifySession: (id, title, body) => ctx.notifier.notifySession(id, title, body),
    isFocused: ctx.isSessionOnScreen,
    rules: () => ctx.store.getSettings().tray
  })

  const { window: win } = createMainWindow({
    preloadPath: ctx.preloadPath,
    iconPath: ctx.appIconPath
  })

  setMainWindow(win)
  ctx.win = win
  ctx.windows.setMain(win)

  // D83: the title comes from the store, never from the renderer; one window per worktree, capped.
  // D86: the open ones are remembered (not forgotten when the app itself quits) and reopened at the next start.
  ctx.showChangesWindow = (worktreeId: string): void => {
    const worktree = ctx.store.getWorktree(worktreeId)
    if (worktree === undefined) return
    const title = `Changes · ${worktree.name} · SessionDeck`
    const bounds = fitBounds(ctx.changesBounds.get(worktreeId), screen.getAllDisplays().map((display) => display.workArea), CHANGES_DEFAULT_SIZE)
    ctx.changesWindows.request(worktreeId, () => {
      const changesWin = createMainWindow({ preloadPath: ctx.preloadPath, iconPath: ctx.appIconPath, changes: { worktreeId, title, bounds } }).window
      ctx.trackChangesBounds(worktreeId, changesWin)
      ctx.openChangesStore.add(worktreeId)
      changesWin.on('close', (): void => {
        if (shouldForgetOnClose(isQuitting())) ctx.openChangesStore.remove(worktreeId)
      })
      return changesWin
    })
  }
  // D87: restored Changes windows each load a full renderer; start them after the main window has loaded, so they do not
  // compete with it (and the IPC handlers registered below exist by then).
  const restoredWindowIds = restorableIds(ctx.openChangesStore.load(), new Set((ctx.store.get().worktrees ?? []).map((worktree) => worktree.id)))
  if (restoredWindowIds.length > 0) {
    win.webContents.once('did-finish-load', (): void => {
      for (const worktreeId of restoredWindowIds) ctx.showChangesWindow(worktreeId)
    })
  }

  // No-GPU support: classify once the first window exists (Chromium has reported its GPU by then) and remember the
  // result, so the next launch can turn acceleration off on a machine that only renders in software. Every step is
  // guarded: a failure leaves 'unknown' and the renderer keeps its default renderer.
  startGpuDetection(ctx.onError)

  // D148: the Notes panel asks for the checked-out branch of the session folder (short-lived cache per folder).
  const folderBranch = createFolderBranchReader({ run: runGitBranch, now: Date.now })
  ctx.folderBranch = (cwd) => folderBranch.read(cwd)

  // D149: live PR / MR status for the notes link chips (gh / glab when installed; an e2e run answers from a file
  // with no cache, so a rewrite of the file is seen on the next refresh).
  const linkStatusFile = process.env.SESSIONDECK_E2E_LINK_STATUS_FILE
  const linkStatus = createLinkStatusReader({
    run: linkStatusFile !== undefined && linkStatusFile !== '' ? e2eLinkStatusRun(linkStatusFile) : createLinkStatusRun(),
    now: Date.now,
    ...(linkStatusFile !== undefined && linkStatusFile !== '' ? { ttlMs: 0 } : {})
  })
  ctx.linkStatus = (urls, cwd) => linkStatus.read(urls, cwd)
}
