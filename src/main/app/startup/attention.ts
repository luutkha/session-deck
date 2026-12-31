// App startup (D44, D53, D102, D145): the attention service (the hook server, the bell and the
// reminders) and the sleep scheduler that parks idle sessions.
import { attentionDelivery } from '../../../shared/notifyRules'
import { createAttentionService } from '../../attention'
import { createSleepScheduler } from '../../sleep/SleepScheduler'
import { attentionNotice } from '../../notify/attentionNotice'
import { currentMainWindow, type StartupContext } from './context'

/** Builds the attention service and the sleep scheduler. */
export function createAttentionWiring(ctx: StartupContext): void {
  /**
   * Every session visible in an OPEN window: main and Code can show different sessions. Jarvis (D53) always counts:
   * it is the user's own assistant panel, so it never pings, never shows a bell and is never put to sleep.
   */
  ctx.onScreenSessionIds = (): ReadonlySet<string> => {
    const ids = new Set(ctx.activeSessions.all())
    for (const session of ctx.store.get().sessions) if (session.role === 'jarvis') ids.add(session.id)
    return ids
  }

  /**
   * A session the user can see right now (in any open window): its bell still shows, but it never pings.
   * D145: Office team sessions are treated as on-screen for attention pings — only the Question hub notifies.
   */
  ctx.isSessionOnScreen = (id: string): boolean => {
    if (ctx.onScreenSessionIds().has(id)) return true
    return ctx.store.get().sessions.some((session) => session.id === id && session.officeRole !== undefined)
  }

  const attention = createAttentionService({
    isKnownSession: (id: string) => ctx.store.get().sessions.some((s) => s.id === id),
    // A worker child of an OpenCode session (any proc other than the first-reported owner) must not touch
    // the parent's attention, activity/status, timeline or usage.
    isIgnoredProcess: (id: string, proc: string) => ctx.workers.isWorkerProc(id, proc),
    isFocused: ctx.isSessionOnScreen,
    // D102: Office sessions never play attention sounds (the Office plays its own for questions and reports).
    beep: (id, reason) => {
      const owner = ctx.store.get().sessions.find((s) => s.id === id)
      if (owner?.officeRole !== undefined) return
      // D151 (#31): a muted session, or quiet hours that silence sounds, play nothing.
      if (!attentionDelivery(ctx.store.getSettings().tray, reason, owner?.muted === true, new Date()).sound) return
      ctx.relaySound(id, reason)
    },
    flash: (on: boolean) => {
      const main = currentMainWindow()
      if (main && !main.isDestroyed()) {
        main.flashFrame(on)
      }
    },
    isWindowFocused: ctx.isMainWindowFocused,
    settingsDir: ctx.attentionSettingsDir,
    onStatusLine: (id, payload) => ctx.usage.ingest(id, payload),
    // Activity (working / needs-input / finished) and auto status. The controller is created below; the hook
    // callback only runs once the server is up, so it is never called before the controller exists.
    onHookEvent: (event) => {
      ctx.late.controller().handleHookEvent(event)
      ctx.late.features().onHookEvent(event)
      ctx.late.code().onHookEvent(event)
      ctx.late.jarvis().onHookEvent(event)
    },
    onWorkerEvent: (sessionId, payload) => ctx.workers.ingest(sessionId, payload),
    // Bell escalation (D44): the service replays the sound/flash; the desktop notice reuses the same text builder as
    // the first raise (permission/done only; idle and bell stay in-app).
    getReminderSettings: () => ctx.store.getSettings().reminder,
    onReminder: (id, reason) => {
      const session = ctx.store.get().sessions.find((candidate) => candidate.id === id)
      // D145: Office team sessions never reminder-notify; only the Question hub does.
      if (session === undefined || session.officeRole !== undefined) return
      const notice = attentionNotice({
        name: session.name,
        reason,
        activityMessage: ctx.runtime.get(id)?.activityMessage
      })
      if (notice !== null) ctx.notifier.notifySession(id, notice.title, notice.body)
    }
  })
  ctx.attention = attention

  // Idle sessions are put to sleep (Claude process stopped, conversation kept) when Settings > Sleep is on.
  const sleepScheduler = createSleepScheduler({
    getSettings: () => ctx.store.getSettings().sleep,
    // Shell sessions (Code mode) often run a dev server: never slept automatically (a manual Sleep still works).
    getSessions: () => ctx.store.get().sessions.map((s) => (s.agent === 'shell' ? { ...s, keepAwake: true } : s)),
    getRuntime: () => new Map(ctx.runtime.snapshot().map((state) => [state.sessionId, state])),
    getOnScreenSessionIds: ctx.onScreenSessionIds,
    sleepSession: (id) => ctx.late.controller().sleepSession(id),
    now: () => Date.now(),
    onError: ctx.onError
  })
  ctx.sleepScheduler = sleepScheduler
  ctx.runtime.subscribe((state) => sleepScheduler.touch(state.sessionId))
}
