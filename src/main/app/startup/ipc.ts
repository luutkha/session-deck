// App startup (D52, D71, D83, D86, D147): the IPC handlers of the main process and the per-capability
// registrations that follow them (features, Code, Jarvis, Office).
import { app } from 'electron'
import { registerIpcHandlers } from '../ipcHandlers'
import { createMainWindow } from '../window'
import { createLoginItem } from '../loginItem'
import { readGpuWithPref, saveGpuPref, reportGpuProbe } from './gpu'
import type { StartupContext } from './context'

/** Registers the IPC handlers and the per-capability IPC of every wired feature. */
export async function registerStartupIpc(ctx: StartupContext): Promise<void> {
  registerIpcHandlers({
    store: ctx.store,
    controller: ctx.controller,
    pty: ctx.pty,
    attention: ctx.attention,
    runtime: ctx.runtime,
    usage: ctx.usage,
    usageRefresher: ctx.refreshAllUsage,
    workers: ctx.workers,
    promptQueue: ctx.promptQueue,
    conversationSearch: ctx.conversationSearch,
    folderBranch: (cwd) => ctx.folderBranch(cwd),
    linkStatus: (urls, cwd) => ctx.linkStatus(urls, cwd),
    broadcast: ctx.sendToWindow,
    windowForSender: (senderId) => {
      const role = ctx.windows.roleOf(senderId)
      return role === 'code' ? ctx.windows.code() : role === 'main' ? ctx.windows.main() : null
    },
    roleOfSender: (senderId) => ctx.windows.roleOf(senderId),
    activeSessions: ctx.activeSessions,
    windowState: () => ctx.windows.state(),
    popOutCode: () => { ctx.windows.popOutCode() },
    dockCode: () => ctx.windows.dockCode(),
    openFileViewer: (request) => {
      ctx.viewerWindows.request(() => createMainWindow({ preloadPath: ctx.preloadPath, iconPath: ctx.appIconPath, viewer: request }).window)
    },
    // D83: the title comes from the store, never from the renderer; one window per worktree, capped.
    openChangesWindow: ctx.showChangesWindow,
    attachChangesWindow: ctx.attachChangesWindow,
    getDiagnostics: ctx.buildDiagnostics,
    userDataDir: ctx.userData,
    loginItem: createLoginItem(app),
    getGpuInfo: readGpuWithPref,
    reportGpuProbe: (softwareSeen: boolean): void => {
      reportGpuProbe(softwareSeen)
    },
    setGpuPref: saveGpuPref,
    onUserActivity: () => {
      ctx.sleepScheduler.noteUserInput()
      ctx.features.onUserActivity()
    },
    onUserInput: (id, data) => ctx.lastActive.onUserInput(id, data),
    // D147: Settings > MCP saves the port first; rebinding here keeps the open page and mcp.json in step.
    onSettingsUpdated: (patch) => {
      if (patch.mcp?.port !== undefined) void ctx.jarvis.applyMcpSettings()
    }
  })
  // Start loading first so the quota handlers can wait for it; they are registered before the renderer asks.
  const autopilotLoaded = ctx.features.startAutopilot()
  ctx.features.registerIpc()
  ctx.code.registerIpc()
  ctx.jarvis.registerIpc()
  ctx.office.registerIpc()
  await autopilotLoaded
}
