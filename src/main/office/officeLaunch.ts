// Office mode (D101): the per-session launch details, pure so they can be tested without Electron: where each
// session's prompt and MCP config file live, what Claude is started with, the MCP config (one shared server, the
// headers say which role and session is calling) and the tool guide appended to the role's rendered prompt.
import { MCP_PATH } from '../jarvis/mcpHttpServer'
import { isBuiltinRole, type OfficeEffort, type OfficeRole } from '../../shared/officeTypes'
import { isRecord } from '../../shared/guards'
import { OFFICE_ROLE_HEADER, OFFICE_SESSION_HEADER, type OfficeCaller } from './officeContract'

/** Claude Code reports these tools as mcp__<server>__<tool>; the server name is "office" (D101). */
export const OFFICE_MCP_SERVER = 'office'

export interface OfficePaths {
  /** `<userData>/office`, the root of every Office launch file. */
  readonly dir: string
  promptFor(sessionId: string): string
  mcpConfigFor(sessionId: string): string
}

/**
 * A session id safe as one file name: every character outside a-z A-Z 0-9 - _ becomes "_". Ids come from the store
 * but the value still reaches a path, so it must never contain a separator, a dot or a drive colon.
 */
export function officeFileId(sessionId: string): string {
  return sessionId.replace(/[^a-zA-Z0-9_-]/g, '_')
}

export function officePaths(userDataDir: string, join: (...p: string[]) => string): OfficePaths {
  const dir = join(userDataDir, 'office')
  return {
    dir,
    promptFor: (sessionId) => join(dir, 'prompts', `${officeFileId(sessionId)}.md`),
    mcpConfigFor: (sessionId) => join(dir, 'mcp', `${officeFileId(sessionId)}.json`)
  }
}

/**
 * The MCP config of one session: the ONE shared Office server plus the two headers the host reads to know who calls.
 * The token is per run; the session id is per session, so a tool can tell two developers apart.
 */
export function officeMcpConfigText(port: number, token: string, caller: { readonly role: OfficeRole; readonly sessionId: string }): string {
  return JSON.stringify(
    {
      mcpServers: {
        [OFFICE_MCP_SERVER]: {
          type: 'http',
          url: officeServerUrl(port),
          headers: officeHeaders(token, caller)
        }
      }
    },
    null,
    2
  )
}

/** The shared server's address: every agent reaches the same one, only the config shape differs. */
function officeServerUrl(port: number): string {
  return `http://127.0.0.1:${port}${MCP_PATH}`
}

/** Who is calling: the token plus the role and session headers the host reads (D101). */
function officeHeaders(token: string, caller: { readonly role: OfficeRole; readonly sessionId: string }): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    [OFFICE_ROLE_HEADER]: caller.role,
    [OFFICE_SESSION_HEADER]: caller.sessionId
  }
}

/** D107: the server name a Cursor developer's project MCP file lists; `cursor-agent mcp list` shows it. */
export const CURSOR_OFFICE_SERVER = 'sessiondeck-office'

/** D107: the project files a Cursor developer's launch writes, both kept out of git. */
export const CURSOR_MCP_FILE = '.cursor/mcp.json'
export const CURSOR_RULE_FILE = '.cursor/rules/sessiondeck-office.mdc'
export const CURSOR_OFFICE_FILES: readonly string[] = [CURSOR_MCP_FILE, CURSOR_RULE_FILE]

/** D107: one MCP server entry of `.cursor/mcp.json` (a remote server; headers say which role and session calls). */
export interface CursorMcpEntry {
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
}

/**
 * D107: the Office server as Cursor's project file lists it. Same address and headers as Claude's config, so a Cursor
 * developer sees exactly its role's tools.
 */
export function officeCursorMcpConfig(
  port: number,
  token: string,
  caller: { readonly role: OfficeRole; readonly sessionId: string }
): CursorMcpEntry {
  return { url: officeServerUrl(port), headers: officeHeaders(token, caller) }
}

/**
 * D107: the new `.cursor/mcp.json` text: the Office entry under its own name, every other key and server kept (a repo
 * may already share its own MCP servers). A file that cannot be parsed is an Error, never a silent overwrite of the
 * person's file.
 */
export function mergeCursorMcpFile(existingText: string | null, entry: CursorMcpEntry): string {
  let existing: Record<string, unknown> = {}
  if (existingText !== null && existingText.trim().length > 0) {
    let parsed: unknown
    try {
      parsed = JSON.parse(existingText)
    } catch {
      throw new Error(`${CURSOR_MCP_FILE} is not valid JSON, so the Office server was not added to it.`)
    }
    if (!isRecord(parsed)) {
      throw new Error(`${CURSOR_MCP_FILE} does not hold a JSON object, so the Office server was not added to it.`)
    }
    existing = parsed
  }
  const servers = existing.mcpServers
  if (servers !== undefined && !isRecord(servers)) {
    throw new Error(`${CURSOR_MCP_FILE} has an mcpServers field that is not an object, so the Office server was not added to it.`)
  }
  return `${JSON.stringify({ ...existing, mcpServers: { ...servers, [CURSOR_OFFICE_SERVER]: entry } }, null, 2)}\n`
}

/** D107: a project rule Cursor always applies: the session's prompt, written as one `.mdc` file. */
export function cursorRuleText(prompt: string): string {
  return `---\nalwaysApply: true\n---\n\n${prompt.trim()}\n`
}

/**
 * D106: the OPENCODE_CONFIG_CONTENT keys of an Office OpenCode session (Jarvis's shape, verified with OpenCode 2.1.4).
 * The same one shared server, with the caller's headers, so an OpenCode developer gets exactly its role's tools.
 * The prompt file is the session's instructions; the model is "provider/model" and is set here because the TUI has no
 * --model flag. An empty model is left to OpenCode's own default.
 */
export function officeOpencodeConfig(
  port: number,
  token: string,
  caller: OfficeCaller,
  promptPath: string,
  model: string
): Record<string, unknown> {
  return {
    mcp: {
      [OFFICE_MCP_SERVER]: {
        type: 'remote',
        url: `http://127.0.0.1:${port}${MCP_PATH}`,
        headers: {
          Authorization: `Bearer ${token}`,
          [OFFICE_ROLE_HEADER]: caller.role,
          [OFFICE_SESSION_HEADER]: caller.sessionId
        },
        enabled: true
      }
    },
    instructions: [promptPath],
    ...(model.trim().length > 0 ? { model: model.trim() } : {})
  }
}

const ROLE_OPENING: Readonly<Record<OfficeRole, string>> = {
  pm: 'You are the Project Manager: you route each task to the right first role with minimal analysis.',
  ba: 'You are the Business Analyst: you answer questions about requirements and what the user meant.',
  sa: 'You are the Solution Architect: you answer questions about architecture and infrastructure.',
  techlead: 'You are the Tech Lead: you own the tasks and the developers.',
  dba: 'You are the Database Administrator: you answer questions about the schema and the data.',
  tester: 'You are the Tester: you write test scenarios, run the tests in the developer\'s folder and give a pass/fail verdict.',
  developer: 'You are a Developer: you implement one assigned task at a time.'
}

/** What the opening sentence needs from a template: a custom role introduces itself by its own title and summary. */
export interface OfficeRoleBrief {
  readonly title: string
  readonly summary: string
}

/**
 * The first line of a role's tool guide. The built-ins keep their fixed sentence (it names the job, not the editable
 * title); a custom adviser has no fixed sentence, so its title and summary say who it is (D102).
 */
export function roleOpening(role: OfficeRole, template: OfficeRoleBrief): string {
  if (isBuiltinRole(role)) return ROLE_OPENING[role]
  const summary = template.summary.trim()
  return summary.length === 0 ? `You are the ${template.title}.` : `You are the ${template.title}: ${summary}`
}

const SERVER_LINE = `You work through the "${OFFICE_MCP_SERVER}" MCP server (in Claude Code: mcp__${OFFICE_MCP_SERVER}__office_*).`

/**
 * The role's own usage of the Office tools, appended to its rendered template. Written as instructions for the
 * model: the tool names are fixed by the Office tool list, and a role must not try a tool it does not have (the
 * server answers an unknown tool with an error).
 */
export function officeToolGuide(role: OfficeRole, template: OfficeRoleBrief): string {
  const who = roleOpening(role, template)
  if (role === 'developer') {
    return [
      `${who} ${SERVER_LINE}`,
      '- office_report: report to the Tech Lead when you start, when you are blocked and when the task is done; pass the attempt number your assignment names, because a report naming an older attempt is refused.',
      '- If the Tester, reviewer or CI found problems, the app types them into your session as "[Office] ... found problems on ..."; fix them in your folder and report done again with the attempt number it names.',
      '- office_get_task: read the whole task (description, notes, acceptance criteria) when the assignment is not enough.',
      '- office_ask: ask the Tech Lead a question; it waits up to 60 s, so ask once with the detail needed. If the answer is slower, carry on and it arrives in your session later.',
      '- Keep it short and concrete: what you changed, what you tested, what still fails and what you need.',
      '- Answer in your own session text; the Tech Lead reads it.'
    ].join('\n')
  }
  if (role === 'techlead') {
    return [
      `${who} ${SERVER_LINE}`,
      '- office_list_repos lists the office repos; give office_assign_developer a repo_id so each developer gets its own worktree.',
      '- Decide per task which advisers you really need (a small, clear task may need none); pass task_id to office_ask so the person sees who was consulted. A slow office_ask answer arrives in your session later, so carry on.',
      '- office_get_task reads a task whole; office_create_task turns the solution into a developer task, and the task\'s acceptance criteria go on each sub-task with office_create_task acceptance; office_assign_developer starts a developer and assigns it that task in one call.',
      '- office_set_task_status and office_resume_task move a task through assigned, in-progress, review and done.',
      '- When a developer reports done, use office_request_test so the Tester runs the work; when the test gate is on it is required before done, and failures go back to the developer. After a report the app moves the work along (Tester, then reviewer), so wait for its report request instead of polling.',
      '- Ask BA/SA/DBA with office_ask before the Question hub. office_raise_question is only when no adviser can answer (or true person-only); send ALL questions at once with options and a recommendation; say in context who you asked. If the app asks you to review a task, use office_review_report.',
      '- A task on hold waits for the office to say the answers are in; never work on it before that. office_list_questions shows the questions and answers. NEVER ask the real person in your session.',
      '- A task the user submitted is closed with office_set_task_status done and a markdown report: summary, what changed, branches/worktrees and files, tests, follow-ups.',
      '- Advisers answer in their own session text; read the answer and act on it. Keep answers short and concrete.'
    ].join('\n')
  }
  if (role === 'ba') {
    return [
      `${who} ${SERVER_LINE}`,
      '- You have office_ask, office_get_task, office_list_tasks, office_report, office_raise_question, office_list_questions and office_resume_task.',
      '- Turn the task into numbered requirements with acceptance criteria from the task text; label inferences; never invent the person\'s answers.',
      '- NEVER ask the real person in your session. If goal/users/constraints are unclear, office_raise_question with every missing decision (task_id + context).',
      '- When the PM hands you a task, do your part and report done with office_report; the task goes back to the PM to pick the next owner.',
      '- office_ask techlead only for routing/office-process gaps, not to relay product questions in chat. A slow office_ask answer arrives in your session later, so carry on.',
      '- Questions from the Tech Lead are typed into your session: answer them there from the task text (office_get_task <id>), or say the answer is not there.',
      '- If the app asks you to review a task, use office_review_report.'
    ].join('\n')
  }
  if (role === 'pm') {
    return [
      `${who} ${SERVER_LINE}`,
      '- You have office_ask, office_get_task, office_list_tasks, office_handoff and office_set_task_status (done/cancelled).',
      '- Route with office_handoff: one first owner (tester for test-only, techlead for build). Do not tour BA/SA/DBA by default.',
      '- NEVER ask the real person in your session. Requirement gaps go to BA or Tech Lead (Question hub), not your chat.',
      '- Ask an adviser with office_ask only when you cannot route without one answer. A slow answer arrives in your session later, so carry on.',
      '- office_get_task shows the full task text before you route it.',
      '- Close a task with office_set_task_status done once its owner reports done and a report exists.'
    ].join('\n')
  }
  if (role === 'tester') {
    return [
      `${who} ${SERVER_LINE}`,
      '- You have office_ask, office_get_task, office_list_tasks, office_report, office_test_report, office_raise_question, office_list_questions and office_resume_task. If the app asks you to review a task, use office_review_report.',
      '- A test-only handoff or "[Office] Test task" gives you a work folder: go there (office_get_task shows the task), find how the project runs its tests, and run the relevant ones and the build.',
      '- Check every acceptance criterion one by one and the edge cases a user would hit against what you actually observed. Never edit code or commit.',
      '- Report with office_report; end with office_test_report (pass/fail): criteria [{ index, pass, note }] gives one result per acceptance criterion (0-based) and commands [{ command, exitCode }] lists every command you ran with its exit code. A pass needs every criterion passing.',
      '- Test-only: office_test_report fills the Reports inbox; PASS with a ticket auto-asks Jira post go in the Question hub — never invent "needs explicit go" in chat.',
      '- When the hub answers yes to posting a Jira QA comment, post with your QA Jira recipes; when no, leave it unposted.',
      '- Ask BA (ACs) or Tech Lead (how-to-test/routing) with office_ask first; a slow answer arrives in your session later, so carry on. Question hub only when they cannot answer (Jira go / person-only excepted). NEVER ask the real person in your session. office_report "blocked" alone does not reach them — ask office roles, then raise if needed.',
      '- Questions from the Tech Lead or PM are typed into your session: answer them there, in your own session text.'
    ].join('\n')
  }
  return [
    `${who} ${SERVER_LINE}`,
    '- You have office_ask, office_get_task, office_list_tasks and office_report.',
    '- When the PM hands you a task, do your part and report done with office_report; the task goes back to the PM to pick the next owner.',
    '- Questions from the Tech Lead are typed into your own session: answer them there, in your own session text. office_get_task shows the task text. A slow office_ask answer arrives in your session later, so carry on.',
    '- office_list_tasks shows what the office is working on, so your answer fits the task.',
    '- Keep answers short and concrete: the decision, the reason, and anything that would change it.',
    "- If the answer is not in the task, the user's words or your knowledge hub, say so instead of inventing it — NEVER ask the real person in your session; tell the Tech Lead what must be raised to the Question hub.",
    '- If the app asks you to review a task, use office_review_report.'
  ].join('\n')
}

/**
 * The arguments an Office Claude session is launched with (exactly Jarvis's shape, D53/D101). `addDirs` are the
 * adviser's extra readable folders (D102): empty entries are skipped so a blank setting cannot become an argument.
 * D120: an adviser with an effort starts with --effort; an empty effort is left to Claude's default.
 */
export function officeLaunchArgs(
  paths: { readonly mcpConfig: string; readonly prompt: string },
  model: string,
  addDirs: readonly string[] = [],
  effort: OfficeEffort = ''
): readonly string[] {
  return [
    '--mcp-config',
    paths.mcpConfig,
    '--append-system-prompt-file',
    paths.prompt,
    ...(model.length > 0 ? ['--model', model] : []),
    ...(effort.length > 0 ? ['--effort', effort] : []),
    ...addDirs.filter((dir) => dir.trim().length > 0).flatMap((dir) => ['--add-dir', dir])
  ]
}

/**
 * The role's system prompt file content: its rendered template, how it uses its tools, then the user's extra
 * instructions for this session (D102, developers) when there are any.
 */
export function composeOfficePrompt(
  renderedTemplate: string,
  role: OfficeRole,
  template: OfficeRoleBrief,
  extraInstructions = ''
): string {
  const base = `${renderedTemplate}\n\n${officeToolGuide(role, template)}`
  const extra = extraInstructions.trim()
  return extra.length === 0 ? base : `${base}\n\nExtra instructions from the user:\n${extra}`
}
