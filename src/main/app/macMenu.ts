// D151 (#30): the macOS menu bar. Electron's default menu owns Cmd+W (close window), Cmd+R (reload), Cmd+= / Cmd+-
// (page zoom, out of step with Settings > Interface size) and more, which took keys before SessionDeck's own shortcuts.
// This menu keeps only what macOS needs: the app menu (About, Hide, Quit), Edit (so Cmd+C / Cmd+V work in text boxes)
// and Window (Minimize, Zoom). Windows and Linux keep no menu bar.
import type { MenuItemConstructorOptions } from 'electron'

export function macMenuTemplate(appName: string): MenuItemConstructorOptions[] {
  return [
    {
      label: appName,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'selectAll' }
      ]
    },
    { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }] }
  ]
}

/** Every accelerator the template defines (roles carry their own: listed so a test can check nothing app-level is taken). */
export const MAC_MENU_ROLES = ['about', 'hide', 'hideOthers', 'unhide', 'quit', 'undo', 'redo', 'cut', 'copy', 'paste', 'pasteAndMatchStyle', 'selectAll', 'minimize', 'zoom', 'front'] as const
