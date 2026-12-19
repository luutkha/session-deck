// The Jarvis tools that read and show sessions (D53): the session list, the screen, the activity, the waiting, the
// last reply, the saved conversation and showing a session in the window.
import type { McpTool } from '../mcpProtocol'
import { resolveSession, targetSessions } from '../targets'
import { clip, optionalBool, optionalInt, schema, SESSION_PROP } from '../toolArgs'
import { SCREEN_LINES_DEFAULT, SCREEN_LINES_MAX } from '../screenText'
import { readConversation, READ_DEFAULT_CHARS, READ_DEFAULT_MESSAGES, READ_MAX_CHARS, READ_MAX_MESSAGES } from '../../transcripts/conversationRead'
import type { JarvisToolContext } from './context'
import {
  ACTIVITY_DEFAULT,
  ACTIVITY_MAX,
  agentOf,
  ANSWER_DEFAULT_CHARS,
  ANSWER_MAX_CHARS,
  isAsking,
  isBusy,
  minutesAgo,
  sessionLine,
  stateText,
  WAIT_DEFAULT_S,
  WAIT_MAX_S,
  WAIT_POLL_MS
} from './shared'

export function sessionTools(ctx: JarvisToolContext): McpTool[] {
  const { deps, find } = ctx
  return [
    {
      name: 'list_sessions',
      description: 'Lists every session in SessionDeck with its agent, state (running/working/waiting/idle, sleeping, stopped, closed), whether it needs the user, group, status, tags, folder, queued prompts and last prompt. Also lists the groups, statuses and saved presets. Call this first.',
      inputSchema: schema({ include_closed: { type: 'boolean', description: 'Also list closed sessions (default true).' } }),
      run: async (args) => {
        const data = deps.getData()
        const includeClosed = optionalBool(args, 'include_closed') ?? true
        const sessions = targetSessions(data).filter((s) => includeClosed || s.closedAt === undefined)
        const lines = sessions.map((s) => sessionLine(data, s, deps))
        const presets = (data.presets ?? []).map((p) => `"${p.name}" (${p.agent}, ${p.cwd})`)
        return [
          `${sessions.length} session(s):`,
          ...(lines.length > 0 ? lines : ['(none)']),
          `Groups: ${data.groups.map((g) => `"${g.name}"`).join(', ') || '(none)'}`,
          `Statuses: ${data.statuses.map((s) => `"${s.name}"`).join(', ') || '(none)'}`,
          `Presets: ${presets.join(', ') || '(none)'}`
        ].join('\n')
      }
    },
    {
      name: 'read_screen',
      description: "Returns the last lines of a session's terminal as plain text: what the user would see. Use it to check progress, read an answer, or see a question/menu the session is waiting on.",
      inputSchema: schema({ session: SESSION_PROP, lines: { type: 'integer', description: `How many lines (default ${SCREEN_LINES_DEFAULT}, max ${SCREEN_LINES_MAX}).` } }, ['session']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        const screen = await deps.screenText(session.id, optionalInt(args, 'lines', SCREEN_LINES_DEFAULT, SCREEN_LINES_MAX))
        const state = stateText(session, deps.getRuntime(session.id))
        return `"${session.name}" is ${state}.\n----- screen -----\n${screen.length > 0 ? screen : '(nothing on screen yet)'}`
      }
    },
    {
      name: 'get_activity',
      description: 'Recent turns of a session (prompt, when, how long, how it ended, cost) and its cost today.',
      inputSchema: schema({ session: SESSION_PROP, limit: { type: 'integer', description: `How many turns (default ${ACTIVITY_DEFAULT}).` } }, ['session']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        const turns = deps.timeline(session.id)
        const limit = optionalInt(args, 'limit', ACTIVITY_DEFAULT, ACTIVITY_MAX)
        const now = deps.now()
        const midnight = new Date(now).setHours(0, 0, 0, 0)
        const today = turns.filter((t) => t.startedAt >= midnight && t.costUsd !== null).reduce((sum, t) => sum + (t.costUsd ?? 0), 0)
        const lines = turns.slice(-limit).reverse().map((t) => {
          const took = t.endedAt !== null ? `${Math.max(1, Math.round((t.endedAt - t.startedAt) / 1000))} s` : 'still running'
          const cost = t.costUsd !== null ? ` · $${t.costUsd.toFixed(2)}` : ''
          return `- ${minutesAgo(now, t.startedAt)} · ${t.end ?? 'running'} · ${took}${cost}${t.neededYou ? ' · needed the user' : ''} · "${clip(t.prompt || '(prompt unknown)', 120)}"`
        })
        return [`"${session.name}": ${turns.length} turn(s) recorded, cost today $${today.toFixed(2)}.`, ...(lines.length > 0 ? lines : ['(no turns yet)'])].join('\n')
      }
    },
    {
      name: 'wait_for_session',
      description: 'Waits until a session is no longer working (its turn finished, it needs an answer, or it stopped), including prompts still in its queue. Use it after send_prompt to act on the result, e.g. "when the tests finish, send the failures to X". Returns "still working" after the timeout; call it again to keep waiting.',
      inputSchema: schema({
        session: SESSION_PROP,
        timeout_seconds: { type: 'integer', description: `How long to wait at most (default ${WAIT_DEFAULT_S}, max ${WAIT_MAX_S}).` }
      }, ['session']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        const timeout = optionalInt(args, 'timeout_seconds', WAIT_DEFAULT_S, WAIT_MAX_S) * 1000
        const begin = deps.now()
        for (;;) {
          const current = find(session.id)
          if (current === undefined) throw new Error(`"${session.name}" was removed while waiting.`)
          const state = deps.getRuntime(session.id)
          if (!isBusy(current, state)) {
            const waited = Math.round((deps.now() - begin) / 1000)
            const asking = isAsking(state) ? ' It is waiting for an answer: use read_screen to see the question.' : ''
            const answer = agentOf(current) === 'shell' ? ' Use read_screen to see its output.' : ' Use get_last_answer to read its reply.'
            return `"${current.name}" is ${stateText(current, state)} (waited ${waited} s).${asking}${answer}`
          }
          if (deps.now() - begin >= timeout) {
            return `"${current.name}" is still working after ${Math.round(timeout / 1000)} s. Call wait_for_session again to keep waiting.`
          }
          await deps.sleep(WAIT_POLL_MS)
        }
      }
    },
    {
      name: 'get_last_answer',
      description: "Returns the session's reply to its last prompt as text, from the saved conversation (complete, not cut by the screen). Cursor replies come from the last reply its hook reported. For shell sessions (and OpenCode ones without a saved conversation) it falls back to the screen.",
      inputSchema: schema({ session: SESSION_PROP, max_chars: { type: 'integer', description: `Default ${ANSWER_DEFAULT_CHARS}, max ${ANSWER_MAX_CHARS}. A longer answer keeps its end.` } }, ['session']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        const max = optionalInt(args, 'max_chars', ANSWER_DEFAULT_CHARS, ANSWER_MAX_CHARS)
        const state = deps.getRuntime(session.id)
        // D79/D81: an OpenCode session with a conversation id answers from `opencode session export`, a Cursor session
        // from its in-memory last reply (both through deps.lastAnswer); without one the screen below is the only source.
        const agent = agentOf(session)
        const readable = agent === 'claude' || agent === 'cursor' || (agent === 'opencode' && session.opencodeSessionId !== undefined)
        const answer = readable ? await deps.lastAnswer(session) : null
        if (answer === null || answer.trim().length === 0) {
          const screen = await deps.screenText(session.id, SCREEN_LINES_DEFAULT)
          const why = answer === null ? 'No saved conversation to read' : 'The last prompt has no reply yet'
          return `${why}; "${session.name}" is ${stateText(session, state)}. Its screen:\n----- screen -----\n${screen || '(nothing on screen yet)'}`
        }
        const body = answer.length <= max ? answer : `…(start cut)\n${answer.slice(answer.length - max)}`
        const busy = state?.activity === 'working' ? ' (it is still working: this may be an earlier or partial reply)' : ''
        return `Last reply of "${session.name}"${busy}:\n${body}`
      }
    },
    {
      name: 'read_conversation',
      description: `Reads the saved conversation of a Claude or OpenCode session: its newest messages (default ${READ_DEFAULT_MESSAGES}, max ${READ_MAX_MESSAGES}), oldest first, each as USER or ASSISTANT with its time. Page back in time with skip. Text only: tool calls, results, thinking and images are not included. Use it ONLY when the user asks you to read, review or summarise a session's conversation or history; do not call it on your own to prepare other work (get_last_answer is for the latest reply).`,
      inputSchema: schema({
        session: SESSION_PROP,
        last: { type: 'integer', description: `How many messages. Default ${READ_DEFAULT_MESSAGES}, max ${READ_MAX_MESSAGES}.` },
        skip: { type: 'integer', description: 'Skip this many of the newest messages first, to read earlier ones. Default 0.' },
        max_chars: { type: 'integer', description: `Default ${READ_DEFAULT_CHARS}, max ${READ_MAX_CHARS}. Over the limit the oldest messages are dropped first.` }
      }, ['session']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        const agent = agentOf(session)
        if (agent === 'shell') return `"${session.name}" is a shell session: it has no conversation. Use read_screen.`
        if (agent === 'cursor') return `"${session.name}" is a Cursor session: SessionDeck keeps no conversation for it, only its last reply (get_last_answer) and its screen (read_screen).`
        const messages = await deps.conversation(session)
        if (messages === null || messages.length === 0) return `"${session.name}" has no saved conversation yet. Use read_screen to see what it shows.`
        const last = optionalInt(args, 'last', READ_DEFAULT_MESSAGES, READ_MAX_MESSAGES)
        const skip = optionalInt(args, 'skip', 0, messages.length)
        const max = optionalInt(args, 'max_chars', READ_DEFAULT_CHARS, READ_MAX_CHARS)
        const result = readConversation(messages, { last, skip, maxChars: max })
        if (result.shown === 0) return `"${session.name}" has ${result.total} message(s); skip ${skip} is past the start.`
        const older = result.olderLeft > 0 ? ` ${result.olderLeft} older message(s) remain (call again with skip ${skip + result.shown}).` : ' This is the start of the conversation.'
        return `Conversation of "${session.name}": showing ${result.shown} of ${result.total} messages.${older}

${result.text}`
      }
    },
    {
      name: 'open_session',
      description: 'Shows a session in the SessionDeck window (as if the user clicked it). Starts it if it was not running.',
      inputSchema: schema({ session: SESSION_PROP }, ['session']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        if (session.closedAt !== undefined) await deps.controller.reopenSession(session.id)
        deps.openSession(session.id)
        deps.log('open_session', session.name)
        return `Showing "${session.name}".`
      }
    }
  ]
}
