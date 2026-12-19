// The Jarvis tools that organise the app (D55): the sidebar groups, the statuses a session can have and the saved
// New Session presets.
import type { SessionPreset, StatusDef } from '../../../shared/types'
import type { McpTool } from '../mcpProtocol'
import { resolveGroup, resolveStatus } from '../targets'
import { optionalBool, optionalText, schema, text } from '../toolArgs'
import type { JarvisToolDeps } from '../jarvisTools'
import { isCursorModel } from '../../store/cursorValues'
import type { ToolContext } from './context'

export function organizeTools(deps: JarvisToolDeps, ctx: ToolContext): McpTool[] {
  const app = deps.app
  const { pushUndo } = ctx
  return [
    // ---------- groups (SES-4)
    {
      name: 'group_change',
      description: 'Changes sidebar groups: rename (group, name), collapse / expand (group), or reorder (order: group names top to bottom; groups left out keep their order after them).',
      inputSchema: schema({
        action: { type: 'string', enum: ['rename', 'collapse', 'expand', 'reorder'] },
        group: { type: 'string' },
        name: { type: 'string' },
        order: { type: 'array', items: { type: 'string' } }
      }, ['action']),
      run: async (args) => {
        const data = deps.getData()
        const action = text(args, 'action')
        if (action === 'reorder') {
          const named = (Array.isArray(args.order) ? args.order : []).map((ref) => resolveGroup(data, String(ref)).id)
          if (named.length === 0) throw new Error('Give "order": group names, top to bottom.')
          const before = [...data.groupOrder]
          const order = [...new Set(named), ...before.filter((id) => !named.includes(id))]
          app.reorderGroups(order)
          pushUndo('reorder groups (put the old order back)', () => app.reorderGroups(before))
          deps.log('group_change', 'reorder')
          return `Groups are now: ${order.map((id) => data.groups.find((g) => g.id === id)?.name ?? id).join(', ')}.`
        }
        const group = resolveGroup(data, text(args, 'group'))
        if (action === 'rename') {
          const name = text(args, 'name').trim()
          app.renameGroup(group.id, name)
          pushUndo(`rename group "${group.name}" to "${name}" (name it back)`, () => app.renameGroup(group.id, group.name))
          deps.log('group_change', `rename ${group.name} -> ${name}`)
          return `Group "${group.name}" is now "${name}".`
        }
        if (action === 'collapse' || action === 'expand') {
          const collapsed = action === 'collapse'
          app.setGroupCollapsed(group.id, collapsed)
          pushUndo(`${action} group "${group.name}" (switch it back)`, () => app.setGroupCollapsed(group.id, group.collapsed))
          deps.log('group_change', `${action} ${group.name}`)
          return `Group "${group.name}" is ${collapsed ? 'collapsed' : 'expanded'}.`
        }
        throw new Error('"action" must be rename, collapse, expand or reorder.')
      }
    },

    // ---------- statuses (Settings > Statuses)
    {
      name: 'status_change',
      description: 'Changes the statuses sessions can have (the Hub columns): create (name, color), update (status, name and/or color), reorder (order: status names), or remove (status; runs immediately, D145; its sessions get no status). Colors are hex like "#4caf50".',
      inputSchema: schema({
        action: { type: 'string', enum: ['create', 'update', 'reorder', 'remove'] },
        status: { type: 'string' },
        name: { type: 'string' },
        color: { type: 'string' },
        order: { type: 'array', items: { type: 'string' } }
      }, ['action']),
      run: async (args) => {
        const data = deps.getData()
        const action = text(args, 'action')
        switch (action) {
          case 'create': {
            const def: StatusDef = { id: deps.newId(), name: text(args, 'name').trim(), color: optionalText(args, 'color')?.trim() ?? '#64748b' }
            app.upsertStatus(def)
            pushUndo(`create status "${def.name}" (delete it)`, () => app.removeStatus(def.id))
            deps.log('status_change', `create ${def.name}`)
            return `Created status "${def.name}" (${def.color}).`
          }
          case 'update': {
            const old = resolveStatus(data, text(args, 'status'))
            const def: StatusDef = { id: old.id, name: optionalText(args, 'name')?.trim() ?? old.name, color: optionalText(args, 'color')?.trim() ?? old.color }
            app.upsertStatus(def)
            pushUndo(`change status "${old.name}" (put it back)`, () => app.upsertStatus(old))
            deps.log('status_change', `update ${old.name}`)
            return `Status "${old.name}" is now "${def.name}" (${def.color}).`
          }
          case 'reorder': {
            const named = (Array.isArray(args.order) ? args.order : []).map((ref) => resolveStatus(data, String(ref)).id)
            if (named.length === 0) throw new Error('Give "order": status names, first to last.')
            const before = data.statuses.map((s) => s.id)
            const order = [...new Set(named), ...before.filter((id) => !named.includes(id))]
            app.reorderStatuses(order)
            pushUndo('reorder statuses (put the old order back)', () => app.reorderStatuses(before))
            deps.log('status_change', 'reorder')
            return `Statuses are now: ${order.map((id) => data.statuses.find((s) => s.id === id)?.name ?? id).join(', ')}.`
          }
          case 'remove': {
            const status = resolveStatus(data, text(args, 'status'))
            app.removeStatus(status.id)
            deps.log('status_change', `remove ${status.name}`)
            return `Status "${status.name}" was deleted.`
          }
          default:
            throw new Error('"action" must be create, update, reorder or remove.')
        }
      }
    },

    // ---------- presets (D49)
    {
      name: 'preset_change',
      description: 'Saved New Session forms ("presets"): list, save (name, folder, agent, optional model for OpenCode or Cursor, remote_control for Claude, group, status; a preset with the same name is replaced), or remove (name; runs immediately, D145). Start one with create_session preset=<name>.',
      inputSchema: schema({
        action: { type: 'string', enum: ['list', 'save', 'remove'] },
        name: { type: 'string' },
        folder: { type: 'string' },
        agent: { type: 'string', enum: ['claude', 'opencode', 'cursor', 'shell'] },
        model: { type: 'string' },
        remote_control: { type: 'boolean' },
        group: { type: 'string' },
        status: { type: 'string' }
      }, ['action']),
      run: async (args) => {
        const data = deps.getData()
        const presets = data.presets ?? []
        const action = text(args, 'action')
        const findPreset = (name: string): SessionPreset | undefined => presets.find((p) => p.name.toLowerCase() === name.trim().toLowerCase() || p.id === name.trim())
        if (action === 'list') {
          if (presets.length === 0) return 'No presets saved.'
          return presets.map((p) => {
            const group = data.groups.find((g) => g.id === p.groupId)?.name
            const status = data.statuses.find((s) => s.id === p.statusId)?.name
            return `- "${p.name}": ${p.agent}${p.model ? ` ${p.model}` : ''} in ${p.cwd}${p.claudeArgs.includes('--remote-control') ? ', remote control' : ''}${group ? `, group ${group}` : ''}${status ? `, status ${status}` : ''}`
          }).join('\n')
        }
        const name = text(args, 'name').trim()
        const existing = findPreset(name)
        if (action === 'remove') {
          if (existing === undefined) throw new Error(`No preset named "${name}".`)
          app.removePreset(existing.id)
          deps.log('preset_change', `remove ${existing.name}`)
          return `Preset "${existing.name}" was deleted.`
        }
        if (action !== 'save') throw new Error('"action" must be list, save or remove.')
        const agent = optionalText(args, 'agent') ?? existing?.agent ?? 'claude'
        const groupRef = optionalText(args, 'group')
        const statusRef = optionalText(args, 'status')
        const remote = optionalBool(args, 'remote_control') ?? existing?.claudeArgs.includes('--remote-control') ?? false
        const model = optionalText(args, 'model') ?? (agent === existing?.agent ? existing?.model : undefined)
        if (agent === 'cursor' && model !== undefined && !isCursorModel(model.trim())) {
          throw new Error(`"${model}" is not a Cursor model: use a plain name like gpt-5 or sonnet-4-thinking.`)
        }
        const raw = {
          id: existing?.id ?? deps.newId(),
          name,
          cwd: optionalText(args, 'folder')?.trim() ?? existing?.cwd ?? (() => { throw new Error('"folder" is required for a new preset.') })(),
          agent,
          ...((agent === 'opencode' || agent === 'cursor') && model !== undefined ? { model } : {}),
          claudeArgs: agent === 'claude' && remote ? ['--remote-control'] : [],
          groupId: groupRef !== undefined ? resolveGroup(data, groupRef).id : existing?.groupId ?? null,
          statusId: statusRef !== undefined ? resolveStatus(data, statusRef).id : existing?.statusId ?? null
        }
        app.savePreset(raw)
        if (existing === undefined) pushUndo(`save preset "${name}" (delete it)`, () => app.removePreset(raw.id))
        else pushUndo(`change preset "${name}" (put it back)`, () => app.savePreset(existing))
        deps.log('preset_change', `save ${name}`)
        return `${existing === undefined ? 'Saved' : 'Updated'} preset "${name}" (${agent} in ${raw.cwd}).`
      }
    }
  ]
}
