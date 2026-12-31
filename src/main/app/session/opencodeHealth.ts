// The OpenCode plugin health (D79): the window in which the injected plugin must report, and the recovery of a
// conversation id it never reported. The limit scan belongs to signals.ts, so it is reset through that module.

import type { Id } from '../../../shared/types'
import { opencodePluginHealth } from '../../opencode/health'
import { listOpencodeSessions, pickSessionToAdopt } from '../../opencode/sessions'
import type { OpencodeHealthTrack, SessionControllerContext } from './context'
import type { SignalCapability } from './signals'

/** The OpenCode plugin health of one session. */
export interface OpencodeHealthCapability {
  /** Starts the health window for a fresh OpenCode process. */
  readonly beginOpencodeHealth: (id: Id, startedAtMs: number) => void
  /** Forgets the health window and the limit scan of a session (a new process starts over). */
  readonly clearOpencodeHealth: (id: Id) => void
  /** A plugin event proves it loaded; the health window is over for this process. */
  readonly noteOpencodePluginEvent: (id: Id) => void
  /** Recovers the conversation id the plugin never reported (never guesses, never blocks the launch). */
  readonly recoverOpencodeSessionId: (id: Id, track: OpencodeHealthTrack) => void
}

/** Builds the OpenCode health capability. */
export function createOpencodeHealth(
  context: SessionControllerContext,
  signals: SignalCapability
): OpencodeHealthCapability {
  const {
    store,
    pty,
    runtime,
    findSession,
    notice,
    reportError,
    runOpencode,
    healthGraceMs,
    opencodeHealth
  } = context
  const { resetOpencodeLimitScan } = signals

  function clearOpencodeHealth(id: Id): void {
    const track = opencodeHealth.get(id)
    if (track?.timer !== null && track?.timer !== undefined) clearTimeout(track.timer)
    opencodeHealth.delete(id)
    resetOpencodeLimitScan(id)
  }

  function rescheduleHealth(id: Id, track: OpencodeHealthTrack, delayMs: number): void {
    track.timer = setTimeout(() => {
      track.timer = null
      if (opencodeHealth.get(id) !== track) return
      finishOpencodeHealth(id, track)
    }, delayMs)
    ;(track.timer as { unref?: () => void }).unref?.()
  }

  /** Starts the D79 health window for a fresh OpenCode process. */
  function beginOpencodeHealth(id: Id, startedAtMs: number): void {
    const previous = opencodeHealth.get(id)
    if (previous?.timer !== null && previous?.timer !== undefined) clearTimeout(previous.timer)
    const track: OpencodeHealthTrack = {
      startedAtMs,
      sawPluginEvent: false,
      timer: null,
      recovering: false,
      ambiguousNotified: false
    }
    opencodeHealth.set(id, track)
    rescheduleHealth(id, track, healthGraceMs)
  }

  /** Evaluates the health window: 'ok' once an event arrived, 'missing' after the grace period. */
  function finishOpencodeHealth(id: Id, track: OpencodeHealthTrack): void {
    const session = findSession(id)
    if (!session || session.agent !== 'opencode') {
      clearOpencodeHealth(id)
      return
    }
    const health = opencodePluginHealth({
      startedAtMs: track.startedAtMs,
      nowMs: Date.now(),
      sawPluginEvent: track.sawPluginEvent,
      graceMs: healthGraceMs
    })
    if (health === 'starting') {
      // The clock moved backwards (or the timer fired early): ask again after the window that is still left.
      rescheduleHealth(id, track, Math.max(0, track.startedAtMs + healthGraceMs - Date.now()))
      return
    }
    runtime.setOpencodePlugin(id, health)
    if (health === 'missing' && !session.opencodeSessionId) {
      void recoverOpencodeSessionId(id, track)
    }
  }

  /** A plugin event proves it loaded; the health window is over for this process. */
  function noteOpencodePluginEvent(id: Id): void {
    const track = opencodeHealth.get(id)
    if (track !== undefined) {
      track.sawPluginEvent = true
      if (track.timer !== null) {
        clearTimeout(track.timer)
        track.timer = null
      }
    }
    runtime.setOpencodePlugin(id, 'ok')
  }

  /**
   * D79: recovers the conversation id the plugin never reported, by listing OpenCode's sessions and adopting one
   * only when `pickSessionToAdopt` is sure. Never guesses (ambiguous = a notice, nothing stored), never blocks the
   * launch, and never runs for Claude or shell sessions.
   */
  async function recoverOpencodeSessionId(id: Id, track: OpencodeHealthTrack): Promise<void> {
    const session = findSession(id)
    if (!session || session.agent !== 'opencode' || session.opencodeSessionId !== undefined) return
    if (track.recovering) return
    track.recovering = true
    try {
      const sessions = await listOpencodeSessions(runOpencode, session.cwd)
      // The process may have exited, slept or been removed while the CLI ran; the plugin may have reported too.
      const current = findSession(id)
      if (!current || current.agent !== 'opencode' || current.opencodeSessionId !== undefined) return
      if (!pty.isRunning(id)) return
      const knownIds = new Set<string>()
      for (const other of store.get().sessions) {
        if (other.id !== id && other.opencodeSessionId !== undefined) knownIds.add(other.opencodeSessionId)
      }
      const pick = pickSessionToAdopt({
        cwd: current.cwd,
        startedAtMs: track.startedAtMs,
        knownIds,
        sessions
      })
      if (pick.kind === 'adopt') {
        try {
          store.setOpencodeSessionId(id, pick.id)
        } catch {
          // Same validation as the plugin's value: a pick it rejects is simply ignored.
        }
      } else if (pick.kind === 'ambiguous' && !track.ambiguousNotified) {
        track.ambiguousNotified = true
        notice(`OpenCode session "${current.name}": several conversations match this launch, so none was adopted.`)
      }
    } catch (error) {
      reportError(`opencode session-id recovery ${id}`, error)
    } finally {
      track.recovering = false
    }
  }

  return {
    beginOpencodeHealth,
    clearOpencodeHealth,
    noteOpencodePluginEvent,
    recoverOpencodeSessionId
  }
}