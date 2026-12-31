// The closures the Jarvis tool bodies share (D53/D54): the session lookup, the undo stack, the prompt sender and
// the readiness checks. One context per toolkit, so every tool file works on the same state.
import type { Id, Session } from '../../../shared/types'
import { QUEUE_MAX_ITEMS, QUEUE_TEXT_MAX } from '../../../shared/types'
import { queuedText, QUEUE_ENTER_DELAY_MS } from '../../queue/promptQueue'
import { isTrustPrompt } from '../../app/trustPrompt'
import { stripAnsi } from '../../app/outputSignals'
import { retryWhileStopping } from '../../app/retryWhileStopping'
import type { McpTool } from '../mcpProtocol'
import type { JarvisToolDeps } from './deps'
import {
  agentOf,
  isAsking,
  isTypeable,
  POLL_MS,
  READY_MIN_RUN_MS,
  READY_QUIET_MS,
  READY_TIMEOUT_MS,
  START_GRACE_MS,
  TURN_START_WAIT_MS,
  UNDO_MAX
} from './shared'

export type ReadyResult = 'ready' | 'trust' | 'stopped' | 'timeout'

/** What every Jarvis tool file gets: the app's own paths plus the closures the tool bodies share. */
export interface JarvisToolContext {
  readonly deps: JarvisToolDeps
  /** The session with this id, or undefined when it is gone. */
  readonly find: (id: Id) => Session | undefined
  /** Records how to put a reversible action back (D54). */
  readonly pushUndo: (label: string, run: () => void | Promise<void>) => void
  /** Reverts the last reversible action. */
  readonly undoLast: () => Promise<string>
  /** Types a prompt into a session, or queues it. */
  readonly sendPrompt: (session: Session, prompt: string, when: string) => Promise<string>
  /** Waits until the session runs and its screen has settled. */
  readonly waitUntilReady: (id: Id, since: number | null) => Promise<ReadyResult>
  /** Wakes, starts or reopens a session; null when it was already running. */
  readonly startIfNeeded: (session: Session) => Promise<string | null>
  /** Puts a prompt in the session's queue. */
  readonly addToQueue: (session: Session, prompt: string) => string
  /** Types a prompt into the session's terminal. */
  readonly typePrompt: (session: Session, prompt: string) => Promise<string>
  /** Another tool by name; the sibling tool files reuse a tool this way. */
  readonly tool: (name: string) => McpTool
}

interface UndoStep {
  readonly label: string
  readonly run: () => void | Promise<void>
}

/**
 * Builds the shared closures for one toolkit. The tool files get them before any tool body runs, so a tool body
 * may look a tool up by name while the tool list is still being built.
 */
export function createToolContext(deps: JarvisToolDeps, tool: (name: string) => McpTool): JarvisToolContext {
  const find = (id: Id): Session | undefined => deps.getData().sessions.find((s) => s.id === id)

  // D54: undo. Each reversible action records how to put things back; removals are not undoable (they ask first).
  const undoStack: UndoStep[] = []
  function pushUndo(label: string, run: () => void | Promise<void>): void {
    undoStack.push({ label, run })
    if (undoStack.length > UNDO_MAX) undoStack.shift()
  }
  async function undoLast(): Promise<string> {
    const step = undoStack.pop()
    if (step === undefined) return 'Nothing to undo.'
    try {
      await step.run()
    } catch (error) {
      return `Could not undo "${step.label}": ${error instanceof Error ? error.message : String(error)}`
    }
    deps.log('undo', step.label)
    return `Undone: ${step.label}.${undoStack.length > 0 ? ` Next undo would be: ${undoStack[undoStack.length - 1].label}.` : ''}`
  }

  /**
   * Waits until the session's program has started and its screen has settled (or it asks to trust the folder).
   * `since` = the moment Jarvis woke or started it: the old process may still be exiting, so for a while the
   * session is allowed to be not-yet-running, and only a process started after that moment counts.
   */
  async function waitUntilReady(id: Id, since: number | null): Promise<ReadyResult> {
    const deadline = deps.now() + READY_TIMEOUT_MS
    for (;;) {
      const session = find(id)
      const state = deps.getRuntime(id)
      const now = deps.now()
      const started = deps.startedAt(id) ?? 0
      const booting = since !== null && (started < since || !isTypeable(session, state))
      if (booting) {
        if (now - since >= START_GRACE_MS) return 'stopped'
        await deps.sleep(POLL_MS)
        continue
      }
      if (!isTypeable(session, state)) return 'stopped'
      if (
        agentOf(session!) === 'claude' &&
        isTrustPrompt(stripAnsi(deps.rawOutput(id).slice(-4000))) &&
        deps.wasTrustAnswered?.(id) !== true
      ) {
        return 'trust'
      }
      const quiet = now - (deps.lastOutputAt(id) ?? started)
      if (now - started >= READY_MIN_RUN_MS && quiet >= READY_QUIET_MS) return 'ready'
      if (now >= deadline) return 'timeout'
      await deps.sleep(POLL_MS)
    }
  }

  /** Brings a session back to running: sleeping -> wake, stopped -> start, closed -> reopen. Returns what it did. */
  async function startIfNeeded(session: Session): Promise<string | null> {
    const state = deps.getRuntime(session.id)
    if (session.closedAt !== undefined) {
      // A session closed a moment ago may still be exiting: wait for it like the app's own reopen does.
      await retryWhileStopping(() => deps.controller.reopenSession(session.id))
      return 'reopened'
    }
    if (state?.sleeping === true) {
      if (!deps.controller.wakeSession(session.id)) throw new Error(`Could not wake "${session.name}".`)
      return 'woke'
    }
    if (state === undefined || state.run !== 'running') {
      if (!deps.controller.resumeInBackground(session.id)) throw new Error(`Could not start "${session.name}" (is its folder still there?).`)
      return 'started'
    }
    return null
  }

  function addToQueue(session: Session, prompt: string): string {
    const queue = find(session.id)?.queue ?? []
    if (queue.length >= QUEUE_MAX_ITEMS) throw new Error(`The queue of "${session.name}" is full (${QUEUE_MAX_ITEMS} prompts).`)
    deps.store.setSessionQueue(session.id, [...queue, { id: deps.newId(), text: prompt, addedAt: deps.now() }])
    deps.queueChanged(session.id)
    return `Queued for "${session.name}" (position ${queue.length + 1}); it is typed in when the current turn finishes.`
  }

  async function typePrompt(session: Session, prompt: string): Promise<string> {
    const before = deps.timeline(session.id).length
    deps.controller.writeToPty(session.id, queuedText(prompt))
    await deps.sleep(QUEUE_ENTER_DELAY_MS)
    deps.controller.writeToPty(session.id, '\r')
    if (agentOf(session) === 'shell') return `Typed into the shell "${session.name}".`
    const deadline = deps.now() + TURN_START_WAIT_MS
    while (deps.now() < deadline) {
      await deps.sleep(POLL_MS)
      const activity = deps.getRuntime(session.id)?.activity
      const latest = deps.getRuntime(session.id)
      if (activity === 'working' || isAsking(latest) || deps.timeline(session.id).length > before) {
        return `Sent to "${session.name}"; it started working.`
      }
    }
    return `Typed into "${session.name}", but it has not reported a new turn yet. Check it with read_screen.`
  }

  async function sendPrompt(session: Session, prompt: string, when: string): Promise<string> {
    if (prompt.trim().length === 0) throw new Error('The prompt is empty.')
    if (prompt.length > QUEUE_TEXT_MAX) throw new Error(`The prompt is too long (max ${QUEUE_TEXT_MAX} characters).`)
    if (when === 'queue') return addToQueue(session, prompt)
    const startedAt = deps.now()
    const started = await startIfNeeded(session)
    const current = find(session.id) ?? session
    const activity = deps.getRuntime(session.id)?.activity
    const asking = isAsking(deps.getRuntime(session.id))
    if (when === 'auto' && started === null && (activity === 'working' || asking)) {
      const queued = addToQueue(current, prompt)
      return asking
        ? `${queued} Note: it is waiting for an answer right now; use read_screen and press_keys to answer it.`
        : queued
    }
    const ready = await waitUntilReady(session.id, started === null ? null : startedAt)
    if (ready === 'trust') {
      return `"${session.name}" is asking whether to trust its folder. Nothing was typed. Ask the user, then answer with press_keys (Enter = the highlighted option), and send the prompt again.`
    }
    if (ready === 'stopped') throw new Error(`"${session.name}" is not running (it may have exited). Check it with read_screen.`)
    if (ready === 'timeout') throw new Error(`"${session.name}" did not settle within ${READY_TIMEOUT_MS / 1000} s. Check it with read_screen.`)
    const sent = await typePrompt(current, prompt)
    return started === null ? sent : `${started[0].toUpperCase()}${started.slice(1)} it first. ${sent}`
  }

  return { deps, find, pushUndo, undoLast, sendPrompt, waitUntilReady, startIfNeeded, addToQueue, typePrompt, tool }
}
