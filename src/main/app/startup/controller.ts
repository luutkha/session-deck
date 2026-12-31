// App startup (D29, D47, D53, D58, D61, D79, D137): the session controller, the schedulers around it,
// the timeline features, the conversation search and the link service Jarvis opens links with.
import { readdir, readFile, stat } from 'node:fs/promises'
import { createSessionController } from '../sessionController'
import { createKeepCacheScheduler } from '../../keepCache/KeepCacheScheduler'
import { createPromptQueue } from '../../queue/promptQueue'
import { createLastActiveTracker } from '../lastActive'
import { createFeatureWiring } from '../featureWiring'
import { createConversationSearch } from '../../transcripts/conversationSearch'
import { createAppLinkService } from '../../links/appLinks'
import { claudeConfigDir } from '../transcript'
import { createOpencodeExportRunner } from '../../opencode/exportRunner'
import { deliverQuotaAlert } from '../../quota/quotaWiring'
import { CONTINUE_FAILED_TITLE, continueFailedBody } from '../../quota/continueFailedNotice'
import type { UsageRefresher } from '../../usage'
import { IPC } from '../../../shared/ipc'
import type { StartupContext } from './context'

/** Builds the controller, the schedulers around it and the features the renderer talks to. */
export function createControllerWiring(ctx: StartupContext): void {
  const controller = createSessionController({
    store: ctx.store,
    pty: ctx.pty,
    attention: ctx.attention,
    runtime: ctx.runtime,
    activeSessions: ctx.activeSessions,
    sendPtyData: (id, data, seq) => {
      ctx.sleepScheduler.touch(id)
      // D151 Wave 5 (M6): only to the windows that show this session (see ptyRouting).
      ctx.windows.broadcastWhere(IPC.evPtyData, (webContentsId) => ctx.ptyRouting.wants(webContentsId, id), id, data, seq)
    },
    userDataDir: ctx.userData,
    onUsageLimit: (id) => {
      features.onUsageLimit(id)
      // D105: a turn cut by the usage limit also pauses its Office task (and explains a stuck adviser ask).
      ctx.late.officeRef()?.onUsageLimit(id)
    },
    // D143: a turn that ended on a temporary API failure is retried by Office's watchdog (Office sessions only).
    onAgentError: (id, reason) => ctx.late.officeRef()?.onAgentError(id, reason),
    // Only Jarvis (D53) and the Office roles (D101) get extra arguments; both are created below, before any session can start.
    launchExtras: (session) => (session.officeRole !== undefined ? ctx.late.office().launchExtrasFor(session) : ctx.late.jarvis().launchExtrasFor(session))
  })
  ctx.controller = controller

  // D137: Keep-cache sessions get a no-op prompt before their agent cache TTL expires.
  const keepCacheScheduler = createKeepCacheScheduler({
    getSessions: () => ctx.store.get().sessions,
    getRuntime: () => new Map(ctx.runtime.snapshot().map((state) => [state.sessionId, state])),
    getLastTouchAt: () => ctx.sleepScheduler.getLastTouchAt(),
    writeToPty: (id, data) => controller.writeToPty(id, data),
    now: () => Date.now(),
    onError: ctx.onError
  })
  ctx.keepCacheScheduler = keepCacheScheduler

  // Prompt queue (D47): the next queued prompt is typed in when a session's turn finishes.
  const promptQueue = createPromptQueue({
    getData: () => ctx.store.get(),
    setQueue: (id, items) => ctx.store.setSessionQueue(id, items),
    getRuntime: (id) => ctx.runtime.get(id),
    subscribeRuntime: (listener) => ctx.runtime.subscribe(listener),
    write: (id, data) => controller.writeToPty(id, data),
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (timer) => clearTimeout(timer),
    onError: ctx.onError
  })
  ctx.promptQueue = promptQueue

  // D61: Session.lastActiveAt for the sidebar / Hub sorts (turn start/end + a submitted line), throttled.
  const lastActive = createLastActiveTracker({
    now: () => Date.now(),
    write: (id, at) => ctx.store.setLastActiveAt(id, at),
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (timer) => clearTimeout(timer as NodeJS.Timeout)
  })
  ctx.lastActive = lastActive
  ctx.runtime.subscribe((state) => lastActive.onRuntime(state))

  // Timeline + "While you were away" (D29) and the quota autopilot (D30).
  const features = createFeatureWiring({
    userDataDir: ctx.userData,
    store: ctx.store,
    runtime: ctx.runtime,
    usage: ctx.usage,
    pty: ctx.pty,
    controller,
    send: ctx.sendToWindow,
    deliverAlert: (alert) => deliverQuotaAlert(ctx.quotaDelivery, alert),
    notifyContinueFailed: (sessionName) => {
      ctx.relaySound('', 'quota')
      ctx.notifier.notifyApp(CONTINUE_FAILED_TITLE, continueFailedBody(sessionName))
    },
    onError: ctx.onError
  })
  ctx.features = features

  // Manual refresh (button and Jarvis): Claude's answer, plus a re-poll of the agent bars (Codex, Cursor, Kimi, Grok).
  const refreshAllUsage: UsageRefresher = {
    refresh: async () => {
      const agents = features.refreshAgentUsage().catch(() => undefined)
      const result = await ctx.usageRefresher.refresh()
      await agents
      return result
    }
  }
  ctx.refreshAllUsage = refreshAllUsage

  const conversationSearch = createConversationSearch({
    configDir: claudeConfigDir,
    readdir: (dir) => readdir(dir),
    stat: async (file) => {
      try {
        const info = await stat(file)
        return { size: info.size, mtimeMs: info.mtimeMs }
      } catch {
        return null
      }
    },
    readFile: (file) => readFile(file, 'utf-8'),
    // D79: OpenCode has no transcript file; its turns come from `opencode session export` through this runner.
    runOpencodeExport: createOpencodeExportRunner()
  })
  ctx.conversationSearch = conversationSearch

  // Jarvis (D53): when each session's process started and last printed, so a prompt is typed only once it settled.
  const ptyStartedAt = new Map<string, number>()
  const ptyLastOutputAt = new Map<string, number>()
  ctx.ptyStartedAt = ptyStartedAt
  ctx.ptyLastOutputAt = ptyLastOutputAt
  ctx.pty.onStart((id: string) => ptyStartedAt.set(id, Date.now()))
  ctx.pty.onData((id: string) => ptyLastOutputAt.set(id, Date.now()))
  ctx.store.subscribe((data) => {
    const live = new Set(data.sessions.map((s) => s.id))
    for (const map of [ptyStartedAt, ptyLastOutputAt]) for (const id of map.keys()) if (!live.has(id)) map.delete(id)
  })

  // D58: Jarvis opens terminal links through the same service as a click.
  ctx.jarvisLinks = createAppLinkService((id) => ctx.store.get().sessions.find((s) => s.id === id)?.cwd ?? null)
}
