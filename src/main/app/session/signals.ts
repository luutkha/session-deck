// The output signals of a running session (D79, D143): the usage limit on the screen, a temporary API failure and the
// Remote Control footer. This module owns the armed turns and the OpenCode limit scan.

import type { Id } from '../../../shared/types'
import { transientAgentError } from '../agentErrors'
import { detectOutputSignals, findUsageLimitLine, stripAnsi } from '../outputSignals'
import { isOpencodeUsageLimit } from '../../opencode/health'
import type { SessionControllerContext } from './context'

/** D79 usage-limit scan: the last lines of the screen, like the Claude detector's tail. */
const OPENCODE_LIMIT_SCAN_LINES = 25
const OPENCODE_LIMIT_TAIL_CHARS = 8000

/** The screen signals of one session. */
export interface SignalCapability {
  /** Reads the screen of a session: the usage limit, a temporary failure and Remote Control. */
  readonly readScreenSignals: (id: Id, data: string) => void
  /** Arms the edge trigger of a submitted turn (the limit and the failure are both once per turn). */
  readonly armTurn: (id: Id) => void
  /** Disarms the edge trigger of a turn (a new process has no turn of its own until a prompt is submitted). */
  readonly disarmTurn: (id: Id) => void
  /** Forgets the OpenCode limit scan of a session (a new prompt starts a new occurrence). */
  readonly resetOpencodeLimitScan: (id: Id) => void
}

/** Builds the screen-signal capability. */
export function createSignalReader(context: SessionControllerContext): SignalCapability {
  const {
    deps,
    store,
    attention,
    runtime,
    findSession,
    isClosed,
    applyAutoStatus,
    reportError,
    limitArmed,
    errorArmed,
    opencodeLimitTail,
    opencodeLimitSeen,
    opencodeErrorSeen
  } = context

  /** Arms the edge trigger of a submitted turn (the limit and the failure are both once per turn). */
  function armTurn(id: Id): void {
    limitArmed.add(id)
    errorArmed.add(id)
  }

  /** Disarms the edge trigger of a turn (a new process has no turn of its own until a prompt is submitted). */
  function disarmTurn(id: Id): void {
    limitArmed.delete(id)
    errorArmed.delete(id)
  }

  function resetOpencodeLimitScan(id: Id): void {
    opencodeLimitTail.delete(id)
    opencodeLimitSeen.delete(id)
    opencodeErrorSeen.delete(id)
  }

  // Remote Control: a Claude process driven from claude.ai/code or the phone gets no local keystrokes, so two facts
  // are read off its screen instead: that Remote Control is on (keeps the session awake) and that a turn is running
  // again after a question was answered remotely (hooks only report the next Stop).
  function readScreenSignals(id: Id, data: string): void {
    const agent = findSession(id)?.agent
    if (agent === 'shell') return
    if (agent === 'opencode') {
      readOpencodeUsageLimit(id, data)
      return
    }
    // Cursor reports through its own hooks; Claude's screen parser (Remote Control, usage-limit wording) does not apply.
    if (agent === 'cursor') return
    const signals = detectOutputSignals(data)
    if (signals.usageLimit) reportUsageLimit(id, data)
    else if (errorArmed.has(id)) readClaudeAgentError(id, data)
    if (signals.remoteControl && runtime.get(id)?.remoteControl !== true) {
      runtime.setRemoteControl(id, true)
      // Remote Control is only useful while the process lives, so pin the session awake. Only on the moment it turns
      // on, so a user who clears Keep awake while still connected is not overridden by the next footer redraw.
      store.setKeepAwake(id, true)
    }
    if (signals.working && runtime.get(id)?.activity === 'needs-input') {
      attention.clear(id)
      runtime.setActivity(id, 'working', null, Date.now())
      applyAutoStatus(id, 'working')
    }
  }

  /**
   * D79: OpenCode has no screen parser for status, but a plan/provider limit must still reach the autopilot. Only
   * the last screen lines are checked, with the conservative `isOpencodeUsageLimit` wording, and the same message
   * is reported once (resetting on a new prompt or process) so a redrawn limit banner cannot spam the hook.
   */
  function readOpencodeUsageLimit(id: Id, data: string): void {
    const combined = (opencodeLimitTail.get(id) ?? '') + stripAnsi(data)
    const tail = combined.length <= OPENCODE_LIMIT_TAIL_CHARS ? combined : combined.slice(-OPENCODE_LIMIT_TAIL_CHARS)
    opencodeLimitTail.set(id, tail)
    const lines = tail.split(/\r?\n/).slice(-OPENCODE_LIMIT_SCAN_LINES)
    const text = lines.join('\n')
    if (!isOpencodeUsageLimit(text)) {
      if (!isClosed(id)) readOpencodeAgentError(id, lines)
      return
    }
    if (isClosed(id)) return
    const matchingLines = lines.filter((line) => isOpencodeUsageLimit(line)).map((line) => line.trim())
    const seen = opencodeLimitSeen.get(id) ?? new Set<string>()
    if (matchingLines.every((line) => seen.has(line))) return
    for (const line of matchingLines) seen.add(line)
    opencodeLimitSeen.set(id, seen)
    captureUsageLimitWording(text)
    try {
      deps.onUsageLimit?.(id)
    } catch (error) {
      reportError('usage limit report', error)
    }
  }

  /** D143: once per turn, a temporary API failure on a Claude screen is reported so Office can retry the turn. */
  function readClaudeAgentError(id: Id, data: string): void {
    if (deps.onAgentError === undefined) return
    const reason = transientAgentError(data.indexOf('\x1b') === -1 ? data : stripAnsi(data), 'claude')
    if (reason === null) return
    errorArmed.delete(id)
    try {
      deps.onAgentError(id, reason)
    } catch (error) {
      reportError('agent error report', error)
    }
  }

  /** D143: a temporary failure in OpenCode's last screen lines, each distinct line reported once per turn. */
  function readOpencodeAgentError(id: Id, lines: readonly string[]): void {
    if (deps.onAgentError === undefined) return
    const seen = opencodeErrorSeen.get(id) ?? new Set<string>()
    for (const line of lines) {
      const reason = transientAgentError(line, 'opencode')
      if (reason === null || seen.has(reason)) continue
      seen.add(reason)
      opencodeErrorSeen.set(id, seen)
      try {
        deps.onAgentError(id, reason)
      } catch (error) {
        reportError('agent error report', error)
      }
      return
    }
  }

  // Once per turn: the limit message stays on screen while the turn is cut off, so later chunks must not repeat it.
  function reportUsageLimit(id: Id, data: string): void {
    if (!limitArmed.has(id)) return
    limitArmed.delete(id)
    captureUsageLimitWording(data)
    try {
      deps.onUsageLimit?.(id)
    } catch (error) {
      reportError('usage limit report', error)
    }
  }

  // The pattern list is known to be incomplete ("wording unverified"), so the first real match of this process is
  // written to main-errors.log: enough data to add the exact line later, at no risk and without a telemetry channel.
  let usageLimitWordingLogged = false
  function captureUsageLimitWording(data: string): void {
    if (usageLimitWordingLogged) return
    try {
      const line = findUsageLimitLine(data)
      if (line === null) return
      usageLimitWordingLogged = true
      reportError('usage limit wording (add to USAGE_LIMIT_PATTERNS if new)', new Error(line))
    } catch (error) {
      usageLimitWordingLogged = true
      reportError('usage limit wording', error)
    }
  }

  return {
    readScreenSignals,
    armTurn,
    disarmTurn,
    resetOpencodeLimitScan
  }
}