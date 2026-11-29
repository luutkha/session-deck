// Office mode (D101): the per-session launch details, pure so they can be tested without Electron: where each
// session's prompt and MCP config file live, what Claude is started with, the MCP config (one shared server, the
// headers say which role and session is calling) and the tool guide appended to the role's rendered prompt.
import { MCP_PATH } from '../jarvis/mcpHttpServer'
import { isBuiltinRole, type OfficeRole } from '../../shared/officeTypes'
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
          url: `http://127.0.0.1:${port}${MCP_PATH}`,
          headers: {
            Authorization: `Bearer ${token}`,
            [OFFICE_ROLE_HEADER]: caller.role,
            [OFFICE_SESSION_HEADER]: caller.sessionId
          }
        }
      }
    },
    null,
    2
  )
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
      '- office_report: report to the Tech Lead when you start, when you are blocked and when the task is done.',
      '- office_ask: ask the Tech Lead a question; it waits for the answer, so ask once with the detail needed.',
      '- Keep it short and concrete: what you changed, what you tested, what still fails and what you need.',
      '- Answer in your own session text; the Tech Lead reads it.'
    ].join('\n')
  }
  if (role === 'techlead') {
    return [
      `${who} ${SERVER_LINE}`,
      '- office_list_repos lists the office repos; give office_create_task and office_create_developer a repo_id so each developer gets its own worktree.',
      '- Decide per task which advisers you really need (a small, clear task may need none); pass task_id to office_ask so the person sees who was consulted.',
      '- office_create_task turns the solution into a developer task with acceptance criteria; office_create_developer starts a developer and office_assign gives it a task.',
      '- office_set_task_status and office_resume_task move a task through assigned, in-progress, review and done.',
      '- When a developer reports done, use office_request_test so the Tester runs the work; when the test gate is on it is required before done, and failures go back to the developer.',
      "- office_raise_question sends ALL of the task's questions at once: single, multi, confirm or text, with options and your recommendation.",
      '- A task on hold waits for the office to say the answers are in; never work on it before that. office_list_questions shows the questions and answers.',
      '- A task the user submitted is closed with office_set_task_status done and a markdown report: summary, what changed, branches/worktrees and files, tests, follow-ups.',
      '- Advisers answer in their own session text; read the answer and act on it. Keep answers short and concrete.'
    ].join('\n')
  }
  if (role === 'tester') {
    return [
      `${who} ${SERVER_LINE}`,
      '- You have office_ask (the Tech Lead or the Business Analyst), office_list_tasks and office_test_report.',
      '- A "[Office] Test task" request gives you a developer folder: go there, find how the project runs its tests, and run the relevant ones and the build.',
      '- Check every acceptance criterion and the edge cases a user would hit against what you actually observed.',
      '- Never edit code or commit: describe what must change and the developer fixes it.',
      '- End with office_test_report: pass or fail, the commands you ran, and each failure with the steps to reproduce it.',
      '- Questions from the Tech Lead are typed into your session: answer them there, in your own session text.'
    ].join('\n')
  }
  return [
    `${who} ${SERVER_LINE}`,
    '- You only have office_ask and office_list_tasks.',
    '- Questions from the Tech Lead are typed into your own session: answer them there, in your own session text.',
    '- office_list_tasks shows what the office is working on, so your answer fits the task.',
    '- Keep answers short and concrete: the decision, the reason, and anything that would change it.',
    "- If the answer is not in the task, the user's words or your knowledge hub, say so instead of inventing it."
  ].join('\n')
}

/**
 * The arguments an Office Claude session is launched with (exactly Jarvis's shape, D53/D101). `addDirs` are the
 * adviser's extra readable folders (D102): empty entries are skipped so a blank setting cannot become an argument.
 */
export function officeLaunchArgs(
  paths: { readonly mcpConfig: string; readonly prompt: string },
  model: string,
  addDirs: readonly string[] = []
): readonly string[] {
  return [
    '--mcp-config',
    paths.mcpConfig,
    '--append-system-prompt-file',
    paths.prompt,
    ...(model.length > 0 ? ['--model', model] : []),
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
