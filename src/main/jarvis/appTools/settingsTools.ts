// The Jarvis tools for SessionDeck's settings (D55): read them and change them exactly like the Settings dialog
// does. A change records an undo step with the values it replaced.
import type { AppSettings, StoreData } from '../../../shared/types'
import type { McpTool } from '../mcpProtocol'
import { resolveStatus } from '../targets'
import { clip, optionalText, schema } from '../toolArgs'
import type { JarvisToolDeps } from '../jarvisTools'
import type { ToolContext } from './context'

const SETTINGS_SECTIONS = ['autoStatus', 'tray', 'quota', 'sleep', 'agents', 'hub', 'launch', 'away', 'reminder', 'code', 'jarvis'] as const

function json(value: unknown): string {
  return JSON.stringify(value, null, 2)
}

/** The previous values of exactly the fields a patch touches (to undo a settings change). */
export function settingsUndoPatch(before: AppSettings, patch: Readonly<Record<string, unknown>>): Record<string, Record<string, unknown>> {
  const undo: Record<string, Record<string, unknown>> = {}
  for (const [section, fields] of Object.entries(patch)) {
    if (typeof fields !== 'object' || fields === null) continue
    const old = (before as unknown as Record<string, Record<string, unknown>>)[section]
    if (old === undefined) continue
    undo[section] = {}
    for (const key of Object.keys(fields)) undo[section][key] = old[key]
  }
  return undo
}

const AUTO_STATUS_FIELDS = ['working', 'needsInput', 'finished'] as const

/**
 * `update_settings` changes with the autoStatus mappings resolved from a status name (or id) to its id. A status that does
 * not exist is an error that lists the real ones (resolveStatus). null (no mapping) and other sections pass through untouched.
 */
export function withStatusIds(data: StoreData, changes: Record<string, unknown>): Record<string, unknown> {
  const auto = changes.autoStatus
  if (typeof auto !== 'object' || auto === null || Array.isArray(auto)) return changes
  const next: Record<string, unknown> = { ...(auto as Record<string, unknown>) }
  for (const field of AUTO_STATUS_FIELDS) {
    const value = next[field]
    if (typeof value !== 'string') continue
    next[field] = data.statuses.some((status) => status.id === value) ? value : resolveStatus(data, value).id
  }
  return { ...changes, autoStatus: next }
}

export function settingsTools(deps: JarvisToolDeps, ctx: ToolContext): McpTool[] {
  const app = deps.app
  const { pushUndo } = ctx
  return [
    // ---------- settings
    {
      name: 'get_settings',
      description: `Reads SessionDeck's settings (everything in the Settings dialog) as JSON. Sections: ${SETTINGS_SECTIONS.join(', ')}. Read before update_settings to see field names and current values.`,
      inputSchema: schema({ section: { type: 'string', enum: [...SETTINGS_SECTIONS] } }),
      run: async (args) => {
        const settings = app.getSettings()
        const section = optionalText(args, 'section')
        if (section === undefined) return json(settings)
        const value = (settings as unknown as Record<string, unknown>)[section]
        if (value === undefined) throw new Error(`No settings section "${section}". Sections: ${SETTINGS_SECTIONS.join(', ')}.`)
        return json(value)
      }
    },
    {
      name: 'update_settings',
      description: 'Changes settings, exactly like the Settings dialog (same checks). Give only what changes, by section, e.g. {"sleep": {"idleMinutes": 30}} or {"tray": {"closeToTray": false}}. Call get_settings first for the field names. Changing jarvis.agent starts a NEW Jarvis conversation (you lose this one): ask the user first. jarvis.opencodeModel / jarvis.cursorModel keep the conversation when the engine stays the same.',
      inputSchema: schema({ changes: { type: 'object', description: 'Section -> fields to change.' } }, ['changes']),
      run: async (args) => {
        const changes = args.changes
        if (typeof changes !== 'object' || changes === null || Array.isArray(changes)) throw new Error('"changes" must be an object of sections, like {"sleep": {"idleMinutes": 30}}.')
        const before = app.getSettings()
        // D71: the auto-status mappings are status ids; Jarvis (and the user) say status NAMES, so resolve them here.
        const resolved = withStatusIds(deps.getData(), changes as Record<string, unknown>)
        const after = app.updateSettings(resolved)
        const undo = settingsUndoPatch(before, resolved)
        pushUndo(`change settings ${Object.keys(undo).join(', ')} (put the old values back)`, () => {
          app.updateSettings(undo)
        })
        deps.log('update_settings', clip(JSON.stringify(resolved), 200))
        const shown: Record<string, unknown> = {}
        for (const section of Object.keys(resolved)) shown[section] = (after as unknown as Record<string, unknown>)[section]
        return `Settings saved. Now:\n${json(shown)}`
      }
    }
  ]
}
