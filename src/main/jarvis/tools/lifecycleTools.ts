// The Jarvis tools that change the life of a session (D53): sleeping, waking, restarting, closing, forking, moving
// to Code mode, changing the model and removing sessions.
import type { McpTool } from '../mcpProtocol'
import { resolveSession, resolveSessions, resolveWorktree } from '../targets'
import { optionalBool, schema, SESSION_PROP, text } from '../toolArgs'
import { canKeepCache } from '../../../shared/keepCache'
import { isCursorModel } from '../../store/cursorValues'
import { sessionModelProblem } from '../../app/sessionController'
import type { JarvisToolContext } from './context'
import { agentOf, stateText } from './shared'

export function lifecycleTools(ctx: JarvisToolContext): McpTool[] {
  const { deps, pushUndo, startIfNeeded } = ctx
  return [
    {
      name: 'sleep_session',
      description: 'Puts a running session to sleep: its process stops to free memory, the conversation is kept and comes back on wake.',
      inputSchema: schema({ session: SESSION_PROP }, ['session']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        const state = deps.getRuntime(session.id)
        if (state?.sleeping === true) return `"${session.name}" is already asleep.`
        if (session.closedAt !== undefined || state?.run !== 'running') return `"${session.name}" is not running (${stateText(session, state)}); nothing to do.`
        deps.controller.sleepSession(session.id)
        pushUndo(`sleep "${session.name}" (wake it)`, () => {
          deps.controller.wakeSession(session.id)
        })
        deps.log('sleep_session', session.name)
        return `"${session.name}" is asleep.`
      }
    },
    {
      name: 'wake_session',
      description: 'Starts a session again (reconnect): wakes a sleeping one, starts a stopped one, reopens a closed one. The same conversation continues.',
      inputSchema: schema({ session: SESSION_PROP }, ['session']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        const did = await startIfNeeded(session)
        if (did === 'reopened') pushUndo(`reopen "${session.name}" (close it again)`, () => deps.controller.closeSession(session.id))
        else if (did !== null) pushUndo(`wake "${session.name}" (put it to sleep)`, () => deps.controller.sleepSession(session.id))
        deps.log('wake_session', session.name)
        return did === null ? `"${session.name}" is already running.` : `"${session.name}" ${did === 'woke' ? 'is waking up' : did === 'reopened' ? 'was reopened' : 'is starting'}.`
      }
    },
    {
      name: 'restart_session',
      description: "Restarts a session's process (same conversation). Use when it is stuck.",
      inputSchema: schema({ session: SESSION_PROP }, ['session']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        if (session.closedAt !== undefined) throw new Error(`"${session.name}" is closed; use wake_session.`)
        await deps.controller.restartSession(session.id)
        deps.log('restart_session', session.name)
        return `"${session.name}" restarted.`
      }
    },
    {
      name: 'close_session',
      description: 'Closes a session: stops it and moves it to the sidebar Closed section. It can be reopened later with wake_session (conversation kept).',
      inputSchema: schema({ session: SESSION_PROP }, ['session']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        if (session.closedAt !== undefined) return `"${session.name}" is already closed.`
        deps.controller.closeSession(session.id)
        pushUndo(`close "${session.name}" (reopen it)`, () => deps.controller.reopenSession(session.id))
        deps.log('close_session', session.name)
        return `"${session.name}" is closed.`
      }
    },
    {
      name: 'fork_session',
      description: "Forks a conversation into a new session; the original is not changed. A Claude session copies its conversation (Claude's own fork). An OpenCode session is COPIED (export then import): tell the user it is a copy, not a true fork, and that the two conversations now move apart.",
      inputSchema: schema({ session: SESSION_PROP, open: { type: 'boolean' } }, ['session']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        const fork = await deps.controller.forkSession(session.id)
        deps.log('fork_session', `${session.name} -> ${fork.name}`)
        if (optionalBool(args, 'open') === true) deps.openSession(fork.id)
        return agentOf(fork) === 'opencode'
          ? `Copied "${session.name}" into "${fork.name}" (id ${fork.id}). OpenCode has no true fork: this is a copy of its conversation, so the two now move apart.`
          : `Forked "${session.name}" into "${fork.name}" (id ${fork.id}).`
      }
    },
    {
      name: 'move_session_to_code',
      description: 'Moves an Ops session into a Code-mode worktree (D88): the same card (name, notes, tags, status) now lives under that worktree and its folder is the worktree folder. A running session restarts there on a FRESH conversation: the old conversation does not come along. Create the worktree first (create_worktree) if none exists. Not for Jarvis, not for a session already in a worktree. The user is asked to confirm in the app.',
      inputSchema: schema({
        session: SESSION_PROP,
        worktree: { type: 'string', description: 'Worktree name, branch or id (see list_repos).' }
      }, ['session', 'worktree']),
      run: async (args) => {
        const data = deps.getData()
        const session = resolveSession(data, args.session)
        const worktree = resolveWorktree(data, text(args, 'worktree'))
        if (session.worktreeId !== undefined) throw new Error(`"${session.name}" is already a Code session. Only an Ops session can move to Code mode.`)
        const yes = await deps.confirm({ title: 'Jarvis: move session to Code mode', message: `Jarvis wants to move “${session.name}” into worktree “${worktree.name}” (${worktree.path}). It restarts there with a new conversation; the old one does not come along.`, confirmLabel: 'Move' })
        if (!yes) return 'The user declined: the session was not moved.'
        const before = { cwd: session.cwd, groupId: session.groupId }
        const moved = deps.controller.moveToWorktree(session.id, worktree.id)
        pushUndo(`move "${session.name}" back to Ops (${before.cwd}; a new conversation again)`, () => { deps.controller.moveToOps(session.id, before.cwd, before.groupId) })
        deps.log('move_session_to_code', `${session.name} -> ${worktree.name}`)
        return `Moved "${moved.name}" into worktree "${worktree.name}". It runs in ${worktree.path} on a new conversation (it is listed in Code mode now).`
      }
    },
    {
      name: 'set_session_model',
      description: "Changes the model of an OpenCode or Cursor session. OpenCode: provider/model, like opencode/deepseek-v4.1-flash-free. Cursor: a plain model name like gpt-5 or sonnet-4-thinking. A running session keeps its conversation: it is restarted on the new model (same conversation). A sleeping, stopped or closed one gets the model for its next start. Claude sessions and shell sessions have no per-session model.",
      inputSchema: schema({
        session: SESSION_PROP,
        model: { type: 'string', description: "OpenCode: provider/model, like opencode/deepseek-v4.1-flash-free. Cursor: a plain name, like gpt-5. An empty string goes back to the agent's default model." }
      }, ['session', 'model']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        const agent = agentOf(session)
        if (agent === 'shell') throw new Error(`"${session.name}" is a shell session: it has no model.`)
        if (agent === 'claude') {
          throw new Error(`"${session.name}" is a Claude session: its model is a launch setting (Settings > Agents, or the session's own launch), not a per-session one. Only OpenCode and Cursor sessions can change model here.`)
        }
        // An empty string puts the session back on the agent's own default model; a missing argument is still an error.
        const given = typeof args.model === 'string' ? args.model.trim() : text(args, 'model').trim()
        const model = given.length === 0 ? undefined : given
        // D81: Cursor takes a plain model name, not OpenCode's provider/model.
        if (model === undefined) {
          // Clearing needs no check.
        } else if (agent === 'cursor') {
          if (!isCursorModel(model)) {
            throw new Error(`"${model}" is not a Cursor model name: use letters, digits and . _ : / @ - only, like gpt-5 or sonnet-4-thinking.`)
          }
        } else {
          const problem = sessionModelProblem(model)
          if (problem !== null) throw new Error(problem)
        }
        const result = deps.controller.setOpencodeModel(session.id, model)
        pushUndo(`change the model of "${session.name}" (put the old one back)`, () => {
          deps.controller.setOpencodeModel(session.id, session.model ?? undefined)
        })
        const shown = model ?? "the agent's default model"
        deps.log('set_session_model', `${session.name}: ${session.model ?? '(default)'} -> ${model ?? '(default)'}`)
        if (result === 'restarted') return `"${session.name}" now runs ${shown}; its conversation was restarted on it.`
        if (result === 'restart-failed') return `"${session.name}" now uses ${shown}, but it could not be started again: it is asleep and starts on ${shown} when you wake it (wake_session).`
        return `"${session.name}" now uses ${shown}; it starts on it the next time (${stateText(session, deps.getRuntime(session.id))}).`
      }
    },
    {
      name: 'remove_session',
      description: 'PERMANENTLY removes one session from SessionDeck (its process is stopped). Runs immediately (D145: no confirm for local cleanup). For several sessions use remove_sessions.',
      inputSchema: schema({ session: SESSION_PROP }, ['session']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        deps.controller.removeSession(session.id)
        deps.log('remove_session', session.name)
        return `"${session.name}" was removed.`
      }
    },
    {
      name: 'remove_sessions',
      description: 'PERMANENTLY removes several sessions at once. Runs immediately (D145: no confirm for local cleanup). Prefer this over calling remove_session repeatedly. Pass exact names or ids from list_sessions (1–50). Never includes Jarvis.',
      inputSchema: schema({
        sessions: { type: 'array', items: { type: 'string' }, description: 'Session names or ids (1 to 50).' }
      }, ['sessions']),
      run: async (args) => {
        const sessions = resolveSessions(deps.getData(), args.sessions)
        for (const session of sessions) {
          deps.controller.removeSession(session.id)
        }
        deps.log('remove_sessions', sessions.map((s) => s.name).join(', '))
        return `Removed ${String(sessions.length)} session(s): ${sessions.map((s) => `"${s.name}"`).join(', ')}.`
      }
    },
    {
      name: 'set_keep_awake',
      description: 'Turns "keep awake" on or off for a session (on = the idle timer never puts it to sleep).',
      inputSchema: schema({ session: SESSION_PROP, keep_awake: { type: 'boolean' } }, ['session', 'keep_awake']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        const on = optionalBool(args, 'keep_awake')
        if (on === undefined) throw new Error('"keep_awake" is required.')
        deps.store.setKeepAwake(session.id, on)
        pushUndo(`turn keep awake ${on ? 'on' : 'off'} for "${session.name}" (switch it back)`, () => deps.store.setKeepAwake(session.id, session.keepAwake === true))
        deps.log('set_keep_awake', `${session.name}: ${on}`)
        return `Keep awake is ${on ? 'on' : 'off'} for "${session.name}".`
      }
    },
    {
      name: 'set_keep_cache',
      description:
        'Turns Keep cache on or off for a session (D137/D139). On = never auto-sleep, and idle no-op pings warm the agent prompt cache. Not for plain shell sessions (no CLI agent) or Jarvis.',
      inputSchema: schema({ session: SESSION_PROP, keep_cache: { type: 'boolean' } }, ['session', 'keep_cache']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        if (session.role === 'jarvis') throw new Error('Keep cache is not used on Jarvis.')
        if (!canKeepCache(session)) {
          throw new Error('Keep cache needs an agent session (Claude, OpenCode, Cursor, or a shell with a CLI agent).')
        }
        const on = optionalBool(args, 'keep_cache')
        if (on === undefined) throw new Error('"keep_cache" is required.')
        deps.store.setKeepCache(session.id, on)
        pushUndo(`turn keep cache ${on ? 'on' : 'off'} for "${session.name}" (switch it back)`, () =>
          deps.store.setKeepCache(session.id, session.keepCache === true)
        )
        deps.log('set_keep_cache', `${session.name}: ${on}`)
        return `Keep cache is ${on ? 'on' : 'off'} for "${session.name}".`
      }
    }
  ]
}
