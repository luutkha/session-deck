// App startup (D31, D44, D87): the desktop notifier, the pty, the runtime registry, the usage service,
// the sound relay, the quota delivery and the OpenCode worker hub — the services the sessions run on.
import { Notification, shell } from 'electron'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { PtyManager } from '../../pty/PtyManager'
import { createSoundRelay } from '../soundRelay'
import { createRuntimeRegistry } from '../runtimeRegistry'
import { createUsageService, createUsageRefresher, readClaudeAccessToken, fetchOAuthUsage } from '../../usage'
import { createMacKeychainDeps } from '../../usage/macKeychain'
import { createWorkerHub } from '../../workers'
import { createDesktopNotifier } from '../../notify/desktopNotifier'
import type { QuotaDeliveryDeps } from '../../quota/quotaWiring'
import { showMainWindow } from '../window'
import { logMainError } from '../errorLog'
import { IPC } from '../../../shared/ipc'
import { currentMainWindow, type StartupContext } from './context'

/** Builds the services every session and every window talks to. */
export function createServiceWiring(ctx: StartupContext): void {
  const notifier = createDesktopNotifier({
    NotificationCtor: Notification,
    isSupported: () => Notification.isSupported(),
    getSettings: () => ctx.store.getSettings().tray,
    isWindowFocused: ctx.isMainWindowFocused,
    onClickSession: (id) => ctx.focusSession(id),
    onClickApp: () => showMainWindow(currentMainWindow()),
    iconPath: ctx.appIconPath ?? undefined,
    onError: ctx.onError
  })
  ctx.notifier = notifier

  // Active terminals get a short batch window; hidden ones can wait longer (output still lands in replay).
  const pty = new PtyManager({
    flushDelayMs: (id) => (ctx.activeSessions.all().includes(id) ? 16 : 100)
  })
  ctx.pty = pty

  ctx.sendToWindow = (channel: string, ...args: unknown[]): void => {
    ctx.windows.broadcast(channel, ...args)
  }

  const runtime = createRuntimeRegistry()
  ctx.runtime = runtime

  // Plan usage and per-session model/context/cost, fed by Claude Code's statusLine (see attention/claudeSettings).
  const usage = createUsageService({ now: () => Date.now() })
  ctx.usage = usage
  usage.onChange((state) => ctx.sendToWindow(IPC.evUsage, state))
  // Usage entries of sessions that were removed from the store are dropped.
  ctx.store.subscribe((data) => {
    const live = new Set(data.sessions.map((s) => s.id))
    for (const entry of usage.getState().sessions) {
      if (!live.has(entry.sessionId)) {
        usage.forget(entry.sessionId)
      }
    }
  })

  // Manual only (IPC.usageRefresh): never polled. The login token is read here and never crosses IPC.
  const claudeKeychain = process.platform === 'darwin' ? createMacKeychainDeps() : null
  const usageRefresher = createUsageRefresher({
    readToken: () => readClaudeAccessToken({
      readFile: (filePath) => readFile(filePath, 'utf-8'),
      env: process.env,
      homedir,
      platform: process.platform,
      ...(claudeKeychain !== null
        ? { keychain: { execSecurity: claudeKeychain.execSecurity, username: claudeKeychain.username } }
        : {})
    }),
    fetchUsage: (token) => fetchOAuthUsage(token, {
      fetch: (url, init) => fetch(url, init),
      now: () => Date.now()
    }),
    service: usage,
    now: () => Date.now(),
    userDataDir: ctx.userData
  })
  ctx.usageRefresher = usageRefresher

  // The renderer plays the user's sound for IPC.evSound; shell.beep() is only the fallback without a live window.
  const relaySound = createSoundRelay({
    getWindow: () => currentMainWindow(),
    fallbackBeep: () => shell.beep(),
    onError: (where, error) => logMainError(ctx.userData, where, error)
  })
  ctx.relaySound = relaySound

  // How a quota alert reaches the user: toast, sound and desktop notice (the guard and the autopilot share it).
  const quotaDelivery: QuotaDeliveryDeps = {
    sendAlert: (alert) => ctx.sendToWindow(IPC.evQuota, alert),
    playSound: () => relaySound('', 'quota'),
    notifyApp: (title, body) => {
      notifier.notifyApp(title, body)
    },
    onError: ctx.onError
  }
  ctx.quotaDelivery = quotaDelivery

  // OpenCode workers started from Claude terminals report here (through the worker plugin) and show as read-only tabs.
  const workers = createWorkerHub({
    now: () => Date.now(),
    isKnownSession: (id: string) => ctx.store.get().sessions.some((s) => s.id === id),
    isOpencodeSession: (id: string) => ctx.store.get().sessions.some((s) => s.id === id && s.agent === 'opencode'),
    onChange: (list) => ctx.sendToWindow(IPC.evWorkers, list)
  })
  ctx.workers = workers
  // D87: this runs on EVERY store write (about once a second fleet-wide); only a session that disappeared can orphan a worker,
  // so look at the workers only then instead of rebuilding their snapshot each time.
  let knownSessionIds = new Set<string>(ctx.store.get().sessions.map((s) => s.id))
  ctx.store.subscribe((data) => {
    const live = new Set(data.sessions.map((s) => s.id))
    const removed = [...knownSessionIds].filter((id) => !live.has(id))
    knownSessionIds = live
    for (const id of removed) workers.forgetSession(id)
  })
  ctx.workerSweep = setInterval(() => workers.sweep(), 5000)

  // A new pty process (start, restart, sleep/wake) invalidates the owner handshake of the previous process:
  // the first process that reports for an OpenCode session after this moment is the owner again.
  pty.onStart((id: string) => workers.forgetSession(id))
}
