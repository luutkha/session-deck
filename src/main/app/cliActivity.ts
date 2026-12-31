// D151 (Wave 4, D92 phase 2): a status for the extra coding-agent CLIs (Codex, Grok, Qwen, ...), which report no hooks.
// Read from the terminal: a prompt typed and sent (Enter) followed by output = a turn started; the output then going
// quiet for QUIET_MS = the turn finished. The tracker emits the same hook events Claude sends (UserPromptSubmit, Stop),
// so the status dot, the bell, the timeline, sounds, auto status and the morning brief all work for them unchanged.
import type { HookEvent, Id } from '../../shared/types'
import { TIMELINE_PROMPT_MAX } from '../../shared/types'

/** Output this long after the last chunk = the turn is over (TUIs redraw while they work; idle ones are still). */
export const CLI_QUIET_MS = 5000
/** Output this soon after Enter is the echo of the line, not yet the agent: a turn needs output after it too. */
export const CLI_ECHO_MS = 250

export interface CliActivityDeps {
  /** True for a session that runs an extra agent CLI (a Shell session with `cliAgent`). */
  readonly isCliSession: (id: Id) => boolean
  readonly emit: (event: HookEvent) => void
  readonly now: () => number
  readonly setTimer: (callback: () => void, ms: number) => unknown
  readonly clearTimer: (handle: unknown) => void
  readonly quietMs?: number
}

interface Track {
  /** What was typed since the last Enter (the prompt the timeline shows). */
  typing: string
  /** Enter was pressed with something typed; waiting for the agent's output. */
  sentAt: number | null
  sentPrompt: string
  working: boolean
  quiet: unknown
}

export interface CliActivity {
  noteInput(id: Id, data: string): void
  noteOutput(id: Id): void
  forget(id: Id): void
}

// eslint-disable-next-line no-control-regex
const ESCAPE_SEQUENCE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|O.|.)/g

export function createCliActivity(deps: CliActivityDeps): CliActivity {
  const quietMs = deps.quietMs ?? CLI_QUIET_MS
  const tracks = new Map<Id, Track>()
  const trackOf = (id: Id): Track => {
    let t = tracks.get(id)
    if (t === undefined) {
      t = { typing: '', sentAt: null, sentPrompt: '', working: false, quiet: null }
      tracks.set(id, t)
    }
    return t
  }

  function finish(id: Id): void {
    const t = tracks.get(id)
    if (t === undefined || !t.working) return
    t.working = false
    t.quiet = null
    deps.emit({ sessionId: id, event: 'Stop' })
  }

  return {
    noteInput(id, data) {
      if (!deps.isCliSession(id)) return
      const t = trackOf(id)
      // Arrow keys, function keys and pasted escape codes are not prompt text.
      const plain = data.replace(ESCAPE_SEQUENCE, '')
      for (const ch of plain) {
        if (ch === '\r' || ch === '\n') {
          const prompt = t.typing.trim()
          t.typing = ''
          if (prompt.length > 0) {
            t.sentAt = deps.now()
            t.sentPrompt = prompt.slice(0, TIMELINE_PROMPT_MAX)
          }
        } else if (ch === '\x7f' || ch === '\b') {
          t.typing = t.typing.slice(0, -1)
        } else if (ch === '\x03' || ch === '\x15') {
          t.typing = ''
        } else if (ch >= ' ') {
          t.typing += ch
        }
      }
    },

    noteOutput(id) {
      const t = tracks.get(id)
      if (t === undefined) return
      if (!t.working && t.sentAt !== null && deps.now() - t.sentAt >= CLI_ECHO_MS) {
        t.working = true
        t.sentAt = null
        deps.emit({ sessionId: id, event: 'UserPromptSubmit', prompt: t.sentPrompt })
      }
      if (!t.working) return
      if (t.quiet !== null) deps.clearTimer(t.quiet)
      t.quiet = deps.setTimer(() => finish(id), quietMs)
    },

    forget(id) {
      const t = tracks.get(id)
      if (t?.quiet !== null && t?.quiet !== undefined) deps.clearTimer(t.quiet)
      tracks.delete(id)
    }
  }
}
