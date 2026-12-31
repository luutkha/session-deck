// App startup (D53, D55, D58, D71, D81, D101, D103, D105, D143, D144): the Jarvis wiring (the assistant
// panel and its tools) and the Office wiring (the team of Claude sessions) — the two late capabilities.
import { briefText } from '../../timeline/morningBrief'
import { app, clipboard, nativeImage, screen } from 'electron'
import { readFile, stat } from 'node:fs/promises'
import { cpus, totalmem, freemem, platform as osPlatform, release as osRelease, arch as osArch } from 'node:os'
import { createJarvisWiring } from '../../jarvis/jarvisWiring'
import { createOfficeWiring } from '../../office/officeWiring'
import { renderScreenText } from '../../jarvis/screenText'
import { lastAnswer } from '../../transcripts/conversationSearch'
import { createLoginItem } from '../loginItem'
import { showMainWindow } from '../window'
import { markQuitting } from '../quitState'
import { newOfficeSettingsFile } from '../../../shared/officeWorkflow'
import { runGh } from '../../git'
import { asChecklist, asPreset, assertNonEmptyString, assertStatusDef } from '../ipcValidation'
import { asSettingsPatch } from '../settingsValidation'
import { readGpuWithPref, saveGpuPref } from './gpu'
import { IPC } from '../../../shared/ipc'
import { currentMainWindow, type StartupContext } from './context'

/** Builds Jarvis and then Office (Office is created after Jarvis, which needs it only when a tool runs). */
export function createJarvisWiringModule(ctx: StartupContext): void {
  // D103: set once Office exists (created after Jarvis, which needs it only when a tool runs).
  ctx.officeRef = null

  const jarvis = createJarvisWiring({
    userDataDir: ctx.userData,
    store: ctx.store,
    controller: ctx.controller,
    // D103/D105: Office is created right after Jarvis; its knowledge and team APIs are looked up when a tool runs.
    office: () => (ctx.officeRef === null ? undefined : { ...ctx.officeRef.knowledge, ...ctx.officeRef.jarvis }),
    tools: {
      getRuntime: (id) => ctx.runtime.get(id),
      store: ctx.store,
      queueChanged: (id) => ctx.promptQueue.onQueueChanged(id),
      screenText: (id, lines) => {
        const size = ctx.pty.size(id) ?? { cols: 120, rows: 30 }
        return renderScreenText(ctx.pty.replay(id).data, size.cols, size.rows, lines)
      },
      rawOutput: (id) => ctx.pty.replay(id).data,
      wasTrustAnswered: (id) => ctx.controller.wasTrustAnswered(id),
      timeline: (id) => ctx.features.timeline.get(id),
      search: (query) => ctx.conversationSearch.search(ctx.store.get().sessions, query),
      lastAnswer: async (session) => {
        // D81: Cursor keeps its last reply in memory (its afterAgentResponse hook), not in a transcript file.
        if (session.agent === 'cursor') return ctx.controller.lastCursorAnswer(session.id)
        const messages = await ctx.conversationSearch.messagesOfSession(session)
        return messages === null ? null : lastAnswer(messages)
      },
      conversation: (session) => (session.agent === 'cursor' ? Promise.resolve(null) : ctx.conversationSearch.messagesOfSession(session)),
      usage: () => ctx.usage.getState(),
      allTurns: () => ctx.features.timeline.all(),
      lastAway: () => ctx.features.lastAway(),
      morningBrief: async () => briefText(await ctx.features.morningBrief('day')),
      // `code` is created below; these run only when Jarvis calls a tool, long after startup.
      code: {
        addRepo: (folder) => ctx.late.code().addRepo(folder),
        createWorktree: (input) => ctx.late.code().createWorktree(input),
        branches: (repoId) => ctx.late.code().branches(repoId),
        changes: (worktreeId) => ctx.late.code().changes(worktreeId),
        removeWorktree: (worktreeId) => ctx.late.code().removeWorktree(worktreeId),
        // D60: a getter, because `code` does not exist yet while this object is built.
        get git() { return ctx.late.code().git }
      },
      // D55: the rest of the app, through the same functions (and validation) as the IPC handlers.
      app: {
        getSettings: () => ctx.store.getSettings(),
        updateSettings: (raw) => {
          const patch = asSettingsPatch(raw)
          const next = ctx.store.updateSettings(patch)
          // D147: a changed MCP port rebinds the endpoint right away (also when Jarvis changes it itself).
          if (patch.mcp?.port !== undefined) void jarvis.applyMcpSettings()
          return next
        },
        setChecklist: (id, raw) => ctx.store.setSessionChecklist(id, asChecklist(raw)),
        sendQueuedNow: (id, promptId) => ctx.promptQueue.sendNow(id, promptId),
        renameGroup: (id, name) => ctx.store.renameGroup(id, assertNonEmptyString(name, 'group name')),
        setGroupCollapsed: (id, collapsed) => ctx.store.setGroupCollapsed(id, collapsed),
        reorderGroups: (order) => ctx.store.reorderGroups(order),
        upsertStatus: (raw) => ctx.store.upsertStatus(assertStatusDef(raw)),
        removeStatus: (id) => ctx.store.removeStatus(id),
        reorderStatuses: (order) => ctx.store.reorderStatuses(order),
        savePreset: (raw) => ctx.store.savePreset(asPreset(raw)),
        removePreset: (id) => ctx.store.removePreset(id),
        clearAttention: (id) => ctx.attention.clear(id),
        markUnread: (id) => ctx.attention.markUnread(id),
        refreshUsage: () => ctx.refreshAllUsage.refresh(),
        autopilot: {
          state: async () => ctx.features.autopilot.getState(),
          sleepIdle: async () => ctx.features.autopilot.sleepIdle(),
          wake: async (sendContinue) => ctx.features.autopilot.wake({ sendContinue })
        },
        removeRepo: (id) => ctx.late.code().removeRepo(id),
        fileDiff: (worktreeId, filePath) => ctx.late.code().fileDiff(worktreeId, filePath),
        workers: () => ctx.workers.getWorkers(),
        windowState: () => ctx.windows.state(),
        popOutCode: () => { ctx.windows.popOutCode() },
        dockCode: () => ctx.windows.dockCode()
      },
      // D58: the last parts of the app, through the same functions as the IPC handlers.
      control: {
        setRepoCollapsed: (id, collapsed) => ctx.store.setRepoCollapsed(id, collapsed),
        setWorktreeCollapsed: (id, collapsed) => ctx.store.setWorktreeCollapsed(id, collapsed),
        openLink: (id, text, reveal) => ctx.jarvisLinks.open(id, text, reveal),
        pathKind: async (target) => {
          try {
            const info = await stat(target)
            return info.isDirectory() ? 'folder' : 'file'
          } catch {
            return null
          }
        },
        copyImage: (target) => {
          const image = nativeImage.createFromPath(target)
          if (image.isEmpty()) return false
          clipboard.writeImage(image)
          return true
        },
        loginItem: createLoginItem(app),
        showWindow: () => showMainWindow(currentMainWindow()),
        hideWindow: () => { const main = currentMainWindow(); if (main !== null && !main.isDestroyed()) main.hide() },
        quit: () => {
          markQuitting()
          app.quit()
        }
      },
      // D71: Jarvis reads the PC (specs, screens, GPU) and sets the GPU preference, to tune the settings for it.
      system: {
        systemInfo: () => {
          const cores = cpus()
          return {
            platform: osPlatform(),
            osRelease: osRelease(),
            arch: osArch(),
            cpuModel: cores[0]?.model ?? '',
            cpuCores: cores.length,
            totalMemoryMB: Math.round(totalmem() / (1024 * 1024)),
            freeMemoryMB: Math.round(freemem() / (1024 * 1024)),
            displays: screen.getAllDisplays().map((d) => ({ widthPx: d.size.width, heightPx: d.size.height, scaleFactor: d.scaleFactor }))
          }
        },
        getGpu: readGpuWithPref,
        setGpuPref: saveGpuPref
      },
      openSession: (id) => ctx.focusSession(id),
      startedAt: (id) => ctx.ptyStartedAt.get(id),
      lastOutputAt: (id) => ctx.ptyLastOutputAt.get(id)
    },
    sendConfirm: (request) => {
      const main = currentMainWindow()
      if (main === null || main.isDestroyed()) return false
      showMainWindow(main)
      main.webContents.send(IPC.evJarvisConfirm, request)
      return true
    },
    // D55: a Code-mode command goes to the popped-out Code window when there is one, everything else to the main window.
    sendUi: (command) => {
      const codeWin = ctx.windows.code()
      const target = command.mode === 'code' && codeWin !== null ? codeWin : currentMainWindow()
      if (target === null || target.isDestroyed()) return false
      target.webContents.send(IPC.evJarvisUi, command)
      return true
    },
    appVersion: app.getVersion(),
    broadcast: ctx.sendToWindow,
    notify: (title, body) => ctx.notifier.notifyApp(title, body),
    onError: ctx.onError
  })
  ctx.jarvis = jarvis

  // D101: Office mode (a team of Claude sessions); it types into sessions through Jarvis's own tools.
  const office = createOfficeWiring({
    userDataDir: ctx.userData,
    store: ctx.store,
    controller: ctx.controller,
    getRuntime: (id) => ctx.runtime.get(id),
    runJarvisTool: (name, args) => jarvis.runTool(name, args),
    broadcast: ctx.sendToWindow,
    notify: (title, body) => ctx.notifier.notifyApp(title, body),
    onError: ctx.onError,
    appVersion: app.getVersion(),
    // D102: Office's own sounds (questions, reports); Office sessions' attention sounds are muted in `beep` above.
    playSound: (event) => ctx.relaySound('', event),
    // `code` is created below; these run only on a user or Tech Lead action, long after startup.
    addRepo: async (folder) => {
      const repo = await ctx.late.code().addRepo(folder)
      return { id: repo.id, name: repo.name, path: repo.path }
    },
    createWorktree: async (repoId, name) => {
      const worktree = await ctx.late.code().createBareWorktree(repoId, name)
      return { worktreeId: worktree.id, path: worktree.path }
    },
    // `code` is created below; Land runs only when the person asks for it, long after startup.
    mergeWorktree: (id) => ctx.late.code().git.merge(id),
    // D105: Clean up stops the worktree's sessions and forgets it (the folder and branch stay on disk).
    removeWorktree: (id) => ctx.late.code().removeWorktree(id),
    // D145: TTL / merge cleanup deletes the folder and branch when safe (never the repo folder).
    removeWorktreeFromDisk: (id) =>
      ctx.late.code().git.remove(id, { deleteFromDisk: true, discardChanges: false, deleteUnmergedBranch: false }),
    closeSession: (id) => ctx.controller.closeSession(id),
    removeSession: (id) => ctx.controller.removeSession(id),
    // D105: gh issue list for the issue import; an e2e run can answer with a file instead of the network.
    runGh: async (cwd, args) => {
      const e2eFile = process.env.SESSIONDECK_E2E_GH_ISSUES_FILE
      if (e2eFile !== undefined && e2eFile !== '') return readFile(e2eFile, 'utf-8')
      const result = await runGh(args, cwd)
      if (result.code !== 0) throw new Error(result.stderr.trim() || 'gh failed')
      return result.stdout
    },
    turnsOf: (id) => ctx.features.timeline.get(id),
    askJarvis: (message) => jarvis.ask(message),
    // D143: the hang check reads when a session last printed; quota pauses resume on Claude's 5-hour window.
    lastOutputAt: (id) => ctx.ptyLastOutputAt.get(id),
    claudeResetAt: () => {
      const resetsAt = ctx.usage.getState().account?.fiveHour?.resetsAt
      return typeof resetsAt === 'number' ? resetsAt * 1000 : null
    },
    // D144: an OpenCode quota pause waits for OpenCode Go's own windows when the app polls them (D140).
    opencodeQuota: () => {
      const go = ctx.usage.getState().accounts?.find((account) => account.provider === 'opencode-go')
      if (go === undefined) return null
      const windows = [go.fiveHour, go.sevenDay, go.monthly ?? null].flatMap((window) =>
        window === null ? [] : [{ usedPercentage: window.usedPercentage, resetsAt: window.resetsAt === null ? null : window.resetsAt * 1000 }]
      )
      return { updatedAt: go.updatedAt, windows }
    },
    // D144: a brand-new office starts on Economy models.
    newOfficeSettings: newOfficeSettingsFile
  })
  ctx.office = office
  ctx.officeRef = office
}
