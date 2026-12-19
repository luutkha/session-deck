// The Jarvis tool that creates a session (D53): a new session in a folder, from a preset or with a first prompt.
import type { AgentKind } from '../../../shared/types'
import { CLI_AGENTS, cliAgentById } from '../../../shared/cliAgents'
import type { McpTool } from '../mcpProtocol'
import { resolveGroup, resolveStatus } from '../targets'
import { optionalBool, optionalText, schema } from '../toolArgs'
import { isCursorModel } from '../../store/cursorValues'
import type { JarvisToolContext } from './context'
import { resolveFolder, SESSION_NAME_MAX } from './shared'

export function createTools(ctx: JarvisToolContext): McpTool[] {
  const { deps, pushUndo, sendPrompt } = ctx
  return [
    {
      name: 'create_session',
      description: 'Creates and starts a new session in a folder (Ops mode). Optionally from a saved preset, in a group, with a status, and with a first prompt that is typed in once it is ready.',
      inputSchema: schema({
        folder: { type: 'string', description: 'Full folder path. Optional when a preset is given.' },
        name: { type: 'string', description: 'Session name (default: the folder name).' },
        agent: { type: 'string', enum: ['claude', 'opencode', 'cursor', 'shell'], description: 'Default claude (or the preset\'s).' },
        model: { type: 'string', description: 'OpenCode (provider/model) or Cursor (a plain name like gpt-5) only.' },
        cli_agent: { type: 'string', description: `D92: run another coding-agent CLI in a terminal session instead (id: ${CLI_AGENTS.map((a) => a.id).join(', ')}). It has no status, queue or resume: use read_screen, send_prompt (typed in) and press_keys.` },
        group: { type: 'string', description: 'Existing group name.' },
        status: { type: 'string', description: 'Existing status name.' },
        preset: { type: 'string', description: 'Saved preset name: its folder, agent, model, args, group and status are used unless given here.' },
        remote_control: { type: 'boolean', description: 'Claude only: start with Remote Control on.' },
        prompt: { type: 'string', description: 'First prompt, typed in when the session is ready.' },
        open: { type: 'boolean', description: 'Show the new session in the window (default false).' }
      }),
      run: async (args) => {
        const data = deps.getData()
        const presetName = optionalText(args, 'preset')
        const preset = presetName === undefined ? undefined : (data.presets ?? []).find((p) => p.name.toLowerCase() === presetName.trim().toLowerCase())
        if (presetName !== undefined && preset === undefined) {
          throw new Error(`No preset named "${presetName}". Presets: ${(data.presets ?? []).map((p) => `"${p.name}"`).join(', ') || '(none)'}`)
        }
        const folderArg = optionalText(args, 'folder')
        if (folderArg === undefined && preset === undefined) throw new Error('"folder" is required (or give a preset).')
        const cwd = folderArg !== undefined ? resolveFolder(folderArg) : preset!.cwd
        const agentArg = optionalText(args, 'agent')
        if (agentArg !== undefined && !['claude', 'opencode', 'cursor', 'shell'].includes(agentArg)) throw new Error('"agent" must be claude, opencode, cursor or shell.')
        const cliAgentArg = optionalText(args, 'cli_agent')
        const cliAgent = cliAgentArg === undefined ? undefined : cliAgentById(cliAgentArg.trim().toLowerCase())
        if (cliAgentArg !== undefined && cliAgent === undefined) throw new Error(`Unknown cli_agent "${cliAgentArg}". Known: ${CLI_AGENTS.map((a) => a.id).join(', ')}.`)
        if (cliAgent !== undefined && agentArg !== undefined && agentArg !== 'shell') throw new Error('cli_agent cannot be combined with another agent.')
        const agent = (cliAgent !== undefined ? 'shell' : agentArg ?? preset?.agent ?? 'claude') as AgentKind
        const groupName = optionalText(args, 'group')
        const statusName = optionalText(args, 'status')
        const groupId = groupName !== undefined ? resolveGroup(data, groupName).id : preset?.groupId && data.groups.some((g) => g.id === preset.groupId) ? preset.groupId : null
        const statusId = statusName !== undefined ? resolveStatus(data, statusName).id : preset?.statusId && data.statuses.some((s) => s.id === preset.statusId) ? preset.statusId : null
        const name = optionalText(args, 'name')
        if (name !== undefined && name.trim().length > SESSION_NAME_MAX) throw new Error(`The name is too long (max ${SESSION_NAME_MAX}).`)
        const model = agent === 'opencode' || agent === 'cursor'
          ? optionalText(args, 'model') ?? (preset?.agent === agent ? preset.model : undefined)
          : undefined
        if (agent === 'cursor' && model !== undefined && !isCursorModel(model.trim())) {
          throw new Error(`"${model}" is not a Cursor model: use a plain name like gpt-5 or sonnet-4-thinking.`)
        }
        const baseArgs = agent === 'claude' ? [...(preset?.agent === 'claude' ? preset.claudeArgs : [])] : []
        const remote = optionalBool(args, 'remote_control')
        const claudeArgs = remote === true && !baseArgs.includes('--remote-control') ? [...baseArgs, '--remote-control']
          : remote === false ? baseArgs.filter((a) => a !== '--remote-control') : baseArgs
        const session = deps.controller.createSession({
          cwd,
          ...(name !== undefined ? { name: name.trim() } : {}),
          groupId,
          statusId,
          claudeArgs,
          agent,
          ...(cliAgent !== undefined ? { cliAgent: cliAgent.id } : {}),
          ...(model !== undefined ? { model } : {})
        })
        deps.log('create_session', `"${session.name}" in ${cwd}`)
        pushUndo(`create "${session.name}" (close it; it stays in Closed)`, () => deps.controller.closeSession(session.id))
        if (optionalBool(args, 'open') === true) deps.openSession(session.id)
        const created = `Created "${session.name}" (id ${session.id}, ${cliAgent?.label ?? agent}) in ${cwd}.`
        const prompt = optionalText(args, 'prompt')
        if (prompt === undefined) return created
        return `${created} ${await sendPrompt(session, prompt, 'auto')}`
      }
    }
  ]
}
