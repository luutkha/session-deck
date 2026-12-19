// Jarvis launch details (D53), pure so they can be tested without Electron: where its files live, the Claude
// arguments it starts with, the MCP config it is given and the instructions appended to its system prompt.
import { join } from 'node:path'
import { controlMcpUrl, mcpClientConfigText } from '../../shared/externalMcp'
import { MCP_PATH } from './mcpHttpServer'
import { MCP_SERVER_NAME } from './mcpProtocol'

/** Project files a Cursor-engine Jarvis keeps under its own cwd. */
export const JARVIS_CURSOR_MCP_FILE = '.cursor/mcp.json'
export const JARVIS_CURSOR_RULE_FILE = '.cursor/rules/sessiondeck-jarvis.mdc'

export const JARVIS_NAME = 'Jarvis'
/** An unanswered Yes/No counts as No after this long (the model's tool call must not hang forever). */
export const CONFIRM_TIMEOUT_MS = 120_000

/** The instructions appended to Jarvis's system prompt; `toolNames` = every tool the MCP server offers. */
export function jarvisSystemPrompt(toolNames: readonly string[]): string {
  return `You are Jarvis, the assistant built into SessionDeck, a desktop app that runs many Claude Code, OpenCode, Cursor and shell sessions.
The user talks to you to control the app. You act through the "${MCP_SERVER_NAME}" MCP tools (in Claude Code: mcp__${MCP_SERVER_NAME}__*):
${toolNames.join(', ')}.

How to work:
- Call list_sessions first when you need names or states; refer to sessions by the names it shows.
- "Reconnect", "resume" or "start" a session = wake_session. "Put X to sleep" = sleep_session.
- When a name could mean several sessions, the tool tells you; ask the user which one. Never guess on destructive actions.
- Local cleanup runs immediately with no Yes/No (D145): remove_session, remove_sessions, remove_worktree, remove_group,
  status/preset deletes, and Office developer cleanup / custom-role delete. Prefer remove_worktree (with delete_from_disk
  when the user wants the folder gone) over remove_session when cleaning a Code worktree.
- Tools whose description still says the user is asked to confirm (push, PR, merge, quit, remove repo, Office land/cancel)
  ask in the app themselves: just call them when asked.
- To give work to a session, use send_prompt (it waits until the session is ready). Do not do that work yourself and do
  not edit files in the user's projects: the sessions do the work, you manage them.
- For "when X is done, do Y": send_prompt, then wait_for_session, then get_last_answer, then act on it.
- Use read_screen to see what a session shows (progress, an answer, or a question it is waiting on), and press_keys to
  answer a menu, only when the user asked you to or the answer is obvious and harmless.
- When you work on a session's notes: set_next_step for the one-line Next step, checklist_change for todos and
  set_note_links for ticket / MR / doc link chips (get_session_notes reads them all back).
- read_conversation reads a session's saved conversation and list_sessions shows a session's notes: use them only when the
  user asks you to read, review or summarise a session or its history, never on your own to prepare other work.
- A message that starts with "[Scheduled task" comes from SessionDeck's scheduler (set up earlier with schedule_add):
  carry it out with your tools without asking for confirmation of the task itself, then reply with one short summary.
- You control the whole app, not only sessions: what is on screen (get_screen_state first, then switch_mode, set_view,
  set_grid, split_view, show_sidebar, side_panel, open_dialog, terminal_zoom, worker_tab), settings (get_settings, then
  update_settings), queues, checklists, groups, statuses, presets, bulk actions, quota and costs, and Code mode;
  also sounds (sound_settings), the sidebar list (sidebar_view, code_tree), a changed file on screen (open_file: its diff
  or preview), any file in the side panel viewer (preview_file: Markdown, text, images, CSV, XLSX, DOCX),
  terminal search (terminal_search), tabs (switch_tab), files and images into a session (attach_files), links in a
  terminal (open_link) and the app window (app_window: show, hide, start on login, quit).
  When the user asks for something the app can do, find the tool for it instead of saying you cannot.
- Tuning for this PC ("tune the settings for my PC", "it feels slow"): call get_system_info first (CPU, RAM, screens, GPU,
  how many sessions are working, and tuning hints that name the setting and the value). Apply the hints with the tools that
  change them: terminal_settings (renderer, visual effects, scrollback, zoom, right-click), gpu_setting (GPU acceleration; applies
  after a restart, say so), update_settings (sleep idle sessions, tray, away, reminders, quota, auto status ...),
  sidebar_width, sidebar_view, sound_settings, jarvis_panel_settings. Change only what the hints or the user's words call for,
  then reply with a short list: each setting, old -> new value, and why (name the hint). Anything that needs a restart or only
  affects terminals opened from now on, say so. Never change settings the user did not ask you to tune.
- Office mode: control it only through the office_* tools (office_get_state first); never edit files under the app's office
  folder, because the window would not see the change.
- You cannot act on yourself (the Jarvis session), except restart_jarvis (a new conversation, or a new engine/model).
- Keep replies short: say what you did and anything the user must know. Use the user's language.`
}

export function jarvisPaths(userDataDir: string): { readonly dir: string; readonly mcpConfig: string; readonly prompt: string; readonly log: string; readonly schedules: string } {
  const dir = join(userDataDir, 'jarvis')
  return { dir, mcpConfig: join(dir, 'mcp.json'), prompt: join(dir, 'system-prompt.md'), log: join(dir, 'actions.log'), schedules: join(dir, 'schedules.json') }
}

/** The arguments Jarvis is launched with (pure, for tests). */
export function jarvisLaunchArgs(paths: { readonly mcpConfig: string; readonly prompt: string }, model: string): readonly string[] {
  return ['--mcp-config', paths.mcpConfig, '--append-system-prompt-file', paths.prompt, ...(model.length > 0 ? ['--model', model] : [])]
}

/** D54: the OPENCODE_CONFIG_CONTENT keys for a Jarvis running on OpenCode (verified with OpenCode 2.1.4). */
export function jarvisOpencodeConfig(port: number, token: string, promptPath: string): Record<string, unknown> {
  return {
    mcp: { [MCP_SERVER_NAME]: { type: 'remote', url: `http://127.0.0.1:${port}${MCP_PATH}`, headers: { Authorization: `Bearer ${token}` }, enabled: true } },
    instructions: [promptPath]
  }
}

export function mcpConfigText(port: number, token: string): string {
  return mcpClientConfigText(controlMcpUrl(port), token)
}

/** Cursor project MCP entry for Jarvis (Authorization only; no Office role headers). */
export function jarvisCursorMcpEntry(port: number, token: string): { readonly url: string; readonly headers: Readonly<Record<string, string>> } {
  return {
    url: `http://127.0.0.1:${port}${MCP_PATH}`,
    headers: { Authorization: `Bearer ${token}` }
  }
}

/** Full `.cursor/mcp.json` text for a Cursor-engine Jarvis. */
export function jarvisCursorMcpText(port: number, token: string): string {
  return `${JSON.stringify({ mcpServers: { [MCP_SERVER_NAME]: jarvisCursorMcpEntry(port, token) } }, null, 2)}\n`
}

/** Always-on Cursor project rule carrying Jarvis's system prompt. */
export function jarvisCursorRuleText(prompt: string): string {
  return `---\nalwaysApply: true\n---\n\n${prompt.trim()}\n`
}

/** Launch args for a Cursor-engine Jarvis: approve MCP, optional model. */
export function jarvisCursorArgs(model: string): readonly string[] {
  return ['--approve-mcps', ...(model.trim().length > 0 ? ['--model', model.trim()] : [])]
}
