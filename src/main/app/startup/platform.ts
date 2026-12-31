// App startup (D151): what has to be in place before any window or process exists — the lean macOS menu, the login
// shell's PATH for an app opened from the Dock/Finder, and the theme the windows open on.
import { app, BrowserWindow, ipcMain, Menu } from 'electron'
import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { IPC } from '../../../shared/ipc'
import { logMainError } from '../errorLog'
import { applyLoginPath } from '../loginPath'
import { macMenuTemplate } from '../macMenu'
import { isWindowTheme, parseWindowTheme, serializeWindowTheme, setWindowTheme, windowBackground, windowTheme, WINDOW_THEME_FILE } from '../windowTheme'
import { userDataDir } from './context'

/** Runs first in startApp. Never throws: each step logs its own failure. */
export function preparePlatform(): void {
  const userData = userDataDir()
  // D151 (#30): a lean macOS menu so Cmd+W / Cmd+R / Cmd+= reach SessionDeck's own shortcuts.
  if (process.platform === 'darwin') Menu.setApplicationMenu(Menu.buildFromTemplate(macMenuTemplate(app.getName())))
  // D151: before anything is spawned, give an app opened from the Dock/Finder the login shell's PATH (macOS/Linux).
  try {
    applyLoginPath(process.platform, process.env)
  } catch (error) {
    logMainError(userData, 'login PATH', error)
  }
  // D151: windows open on the last theme's background (the renderer reports changes over IPC.uiThemeReport).
  const windowThemeFile = path.join(userData, WINDOW_THEME_FILE)
  try {
    setWindowTheme(parseWindowTheme(readFileSync(windowThemeFile, 'utf-8')))
  } catch {
    setWindowTheme('dark') // no file yet: the default theme
  }
  ipcMain.on(IPC.uiThemeReport, (_event, raw: unknown): void => {
    if (!isWindowTheme(raw) || raw === windowTheme()) return
    setWindowTheme(raw)
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.setBackgroundColor(windowBackground(raw))
    }
    writeFile(windowThemeFile, serializeWindowTheme(raw), 'utf-8').catch((error: unknown) => logMainError(userData, 'window theme', error))
  })
}
