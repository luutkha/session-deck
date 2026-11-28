// Office mode (D101): the per-session launch details, pure so they can be tested without Electron: where each
// session's prompt and MCP config file live, what Claude is started with, the MCP config (one shared server, the
// headers say which role and session is calling) and the tool guide appended to the role's rendered prompt.
import { MCP_PATH } from '../jarvis/mcpHttpServer'
import type { OfficeRole } from '../../shared/officeTypes'
import { OFFICE_ROLE_HEADER, OFFICE_SESSION_HEADER } from './officeContract'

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

const ROLE_OPENING: Readonly<Record<OfficeRole, string>> = {
  ba: 'You are the Business Analyst: you answer questions about requirements and what the user meant.',
  sa: 'You are the Solution Architect: you answer questions about architecture and infrastructure.',
  techlead: 'You are the Tech Lead: you own the tasks and the developers.',
  dba: 'You are the Database Administrator: you answer questions about the schema and the data.',
  developer: 'You are a Developer: you implement one assigned task at a time.'
}

const SERVER_LINE = `You work through the "${OFFICE_MCP_SERVER}" MCP server (in Claude Code: mcp__${OFFICE_MCP_SERVER}__office_*).`

/**
 * The role's own usage of the Office tools, appended to its rendered template. Written as instructions for the
 * model: the tool names are fixed by the Office tool list, and a role must not try a tool it does not have (the
 * server answers an unknown tool with an error).
 */
export function officeToolGuide(role: OfficeRole): string {
  const who = ROLE_OPENING[role]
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
      '- office_create_task: turn the solution into a developer task with acceptance criteria.',
      '- office_create_developer: start a developer; office_assign gives that developer a task.',
      '- office_set_task_status and office_resume_task move a task through assigned, in-progress, review and done.',
      '- office_ask: ask the Solution Architect, DBA or Business Analyst; it returns their answer.',
      '- office_raise_question: put a question for the real person into the Question hub; office_list_questions lists them.',
      '- Advisers answer in their own session text; read the answer and act on it. Ask one thing at a time and keep answers short and concrete.'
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

/** The arguments an Office Claude session is launched with (exactly Jarvis's shape, D53/D101). */
export function officeLaunchArgs(paths: { readonly mcpConfig: string; readonly prompt: string }, model: string): readonly string[] {
  return ['--mcp-config', paths.mcpConfig, '--append-system-prompt-file', paths.prompt, ...(model.length > 0 ? ['--model', model] : [])]
}

/** The role's system prompt file content: its rendered template, a blank line, then how it uses its tools. */
export function composeOfficePrompt(renderedTemplate: string, role: OfficeRole): string {
  return `${renderedTemplate}\n\n${officeToolGuide(role)}`
}
