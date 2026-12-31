// The Jarvis toolkit (D53): the 44 core tools of the files in this folder plus the sibling groups the app, screen,
// control, git, system, prefs, layout, panel and digest files add. The order of the core tools is a contract (the
// MCP tool list and the outside-agent endpoint show it), so it is spelled out here.
import type { Session } from '../../../shared/types'
import type { McpTool } from '../mcpProtocol'
import { createAppTools } from '../appTools'
import { createUiTools } from '../uiTools'
import { createControlTools } from '../controlTools'
import { createGitTools } from '../gitTools'
import { createSystemTools, type JarvisSystemDeps } from '../systemTools'
import { createPrefsTools } from '../prefsTools'
import { createDigestTools } from '../digestTools'
import { createLayoutTools } from '../layoutTools'
import { createPanelTools } from '../panelTools'
import type { JarvisToolDeps } from './deps'
import { createToolContext, type JarvisToolContext } from './context'
import { sessionTools } from './sessionTools'
import { promptTools } from './promptTools'
import { lifecycleTools } from './lifecycleTools'
import { organizeTools } from './organizeTools'
import { codeTools } from './codeTools'
import { scheduleTools } from './scheduleTools'
import { createTools } from './createTools'
import { usageTools } from './usageTools'
import { searchTools } from './searchTools'

/** The tools, plus the prompt sender they use (also used to give Jarvis a scheduled instruction). */
export type JarvisToolkit = readonly McpTool[] & {
  readonly sendPrompt: (session: Session, prompt: string, when: 'auto' | 'now' | 'queue') => Promise<string>
  /** D54: reverts Jarvis's last reversible action (also the panel's Undo button). */
  readonly undoLast: () => Promise<string>
}

/** The 45 core tools in the order the MCP list shows them (D53). The modules group the code, this list the order. */
const TOOL_ORDER = [
  'list_sessions',
  'read_screen',
  'get_activity',
  'search_conversations',
  'wait_for_session',
  'get_last_answer',
  'read_conversation',
  'get_usage',
  'get_away_summary',
  'morning_brief',
  'create_session',
  'send_prompt',
  'broadcast_prompt',
  'press_keys',
  'sleep_session',
  'wake_session',
  'restart_session',
  'close_session',
  'fork_session',
  'move_session_to_code',
  'set_session_model',
  'remove_session',
  'remove_sessions',
  'list_repos',
  'add_repo',
  'create_worktree',
  'worktree_changes',
  'remove_worktree',
  'schedule_add',
  'schedule_list',
  'schedule_remove',
  'rename_session',
  'set_status',
  'move_to_group',
  'create_group',
  'remove_group',
  'set_notes',
  'get_session_notes',
  'set_next_step',
  'set_note_links',
  'set_session_tags',
  'set_keep_awake',
  'set_keep_cache',
  'undo_last_action',
  'open_session'
] as const

/** The core tools of every group in this folder, in the order TOOL_ORDER gives. */
function coreTools(ctx: JarvisToolContext): McpTool[] {
  const groups = [
    sessionTools(ctx),
    promptTools(ctx),
    lifecycleTools(ctx),
    organizeTools(ctx),
    codeTools(ctx),
    scheduleTools(ctx),
    createTools(ctx),
    usageTools(ctx),
    searchTools(ctx)
  ]
  const byName = new Map<string, McpTool>()
  for (const group of groups) {
    for (const tool of group) byName.set(tool.name, tool)
  }
  if (byName.size !== TOOL_ORDER.length) throw new Error(`The Jarvis tools do not match the tool list (${byName.size} of ${TOOL_ORDER.length}).`)
  return TOOL_ORDER.map((name) => {
    const found = byName.get(name)
    if (found === undefined) throw new Error(`No Jarvis tool "${name}".`)
    return found
  })
}

export function createJarvisTools(deps: JarvisToolDeps): JarvisToolkit {
  return createJarvisToolkit(deps).toolkit
}

/** The toolkit and the context its tools were built with (a test calls one group on its own). */
export function createJarvisToolkit(deps: JarvisToolDeps): { readonly toolkit: JarvisToolkit; readonly ctx: JarvisToolContext } {
  const tools: McpTool[] = []
  // D55: the app-wide and on-screen tools share the undo stack and the prompt sender.
  const tool = (name: string): McpTool => {
    const found = tools.find((t) => t.name === name)
    if (found === undefined) throw new Error(`No tool "${name}".`)
    return found
  }
  const toolCtx = createToolContext(deps, tool)
  const { pushUndo, sendPrompt } = toolCtx
  const ctx = { pushUndo, sendPrompt, tool }
  tools.push(...coreTools(toolCtx))
  tools.push(...createAppTools(deps, ctx), ...createUiTools(deps), ...createControlTools(deps, ctx), ...createGitTools(deps))
  // D71: tuning the app for the PC it runs on: read the PC, then change the settings that matter (GPU, terminal, sidebar).
  const appLoad = (): ReturnType<JarvisSystemDeps['appLoad']> => {
    const open = deps.getData().sessions.filter((s) => s.closedAt === undefined && s.role !== 'jarvis')
    const states = open.map((s) => deps.getRuntime(s.id))
    return {
      sessionsOpen: open.length,
      sessionsRunning: states.filter((state) => state?.run === 'running').length,
      sessionsWorking: states.filter((state) => state?.run === 'running' && state.activity === 'working').length
    }
  }
  tools.push(...createSystemTools({ ...deps.system, appLoad }, deps.log), ...createPrefsTools(deps, ctx), ...createLayoutTools(deps, ctx), ...createPanelTools(deps, ctx), ...createDigestTools(deps, ctx))
  return { toolkit: Object.assign(tools, { sendPrompt, undoLast: toolCtx.undoLast }), ctx: toolCtx }
}
