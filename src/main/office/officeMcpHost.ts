// Office mode (D101): ONE shared local MCP server for every Office session, plus the per-session launch files each
// Office Claude session starts with. The caller (role + session id) comes from the MCP config's headers, so a single
// server serves the whole office and every tool call knows who made it. All IO comes in through deps (tests pass fakes).
import type { IncomingHttpHeaders } from 'node:http'
import { resolve } from 'node:path'
import { isOfficeRole, type OfficeDeveloperAgent, type OfficeRole } from '../../shared/officeTypes'
import { errorMessage } from '../../shared/guards'
import type { McpTool } from '../jarvis/mcpProtocol'
import { OFFICE_ROLE_HEADER, OFFICE_SESSION_HEADER, type OfficeCaller, type OfficeHost } from './officeContract'
import {
  composeOfficePrompt,
  CURSOR_MCP_FILE,
  CURSOR_OFFICE_FILES,
  CURSOR_RULE_FILE,
  cursorRuleText,
  mergeCursorMcpFile,
  officeCursorMcpConfig,
  officeLaunchArgs,
  officeMcpConfigText,
  officeOpencodeConfig,
  officePaths,
  type OfficeRoleBrief
} from './officeLaunch'

/** D102: how one session starts: its model, the user's extra prompt and the folders it may also read. */
export interface OfficeLaunchOptions {
  readonly model: string
  readonly extraInstructions: string
  readonly addDirs: readonly string[]
}

/**
 * D106: an Office session as its launch needs it: a developer or an adviser may run on OpenCode or Cursor (D108).
 * D107: `cwd` is where a Cursor session's project files go.
 */
export interface OfficeLaunchSession {
  readonly id: string
  readonly role: OfficeRole
  readonly agent: OfficeDeveloperAgent
  readonly cwd: string
}

/** D106: what a session adds to its launch (Jarvis's LaunchExtras shape, kept here so the office needs no app wiring). */
export interface OfficeLaunchExtras {
  readonly claudeArgs?: readonly string[]
  readonly opencodeConfig?: Readonly<Record<string, unknown>>
  /** D107: Cursor arguments (--approve-mcps, its model). */
  readonly cursorArgs?: readonly string[]
}

/**
 * D106: the host plus the agent-aware launch extras. OfficeHost (the contract) cannot change here, so the wiring uses
 * this concrete type; launchArgsFor stays for every existing caller.
 */
export interface OfficeLaunchHost extends OfficeHost {
  launchExtrasFor(session: OfficeLaunchSession): OfficeLaunchExtras
}

/** The neutral options a session gets when its own options could not be read: Claude's default model, nothing extra. */
const EMPTY_LAUNCH_OPTIONS: OfficeLaunchOptions = { model: '', extraInstructions: '', addDirs: [] }

export interface OfficeMcpHostDeps {
  readonly userDataDir: string
  readonly join: (...p: string[]) => string
  readonly newToken: () => string
  readonly writeFileSync: (path: string, data: string) => void
  /** D107: reads a project file a Cursor launch merges into (null = missing). */
  readonly readFileSync: (path: string) => string | null
  /** Recursive: creates `<userData>/office/prompts` and `<userData>/office/mcp`. */
  readonly mkdirSync: (path: string) => void
  /** D107: one git call in the session folder, synchronous like the launch it serves; null = git failed or no repo. */
  readonly runGit: (cwd: string, args: readonly string[]) => string | null
  /** Wraps createMcpHttpServer in the wiring; tests pass a fake. */
  readonly startServer: (options: { token: string; tools: (headers?: IncomingHttpHeaders) => readonly McpTool[] }) => Promise<{ port: number; stop: () => Promise<void> }>
  readonly toolsFor: (caller: OfficeCaller) => readonly McpTool[]
  /** The role template's system prompt, already rendered with the role's hub path. */
  readonly renderTemplatePrompt: (role: OfficeRole) => string
  /** D102: the template fields the guide needs (a custom role's title and summary). */
  readonly templateFor: (role: OfficeRole) => OfficeRoleBrief
  /** D102: the model, extra instructions and extra folders of one session (a developer has its own). */
  readonly launchOptionsFor: (session: { readonly id: string; readonly role: OfficeRole }) => OfficeLaunchOptions
  readonly onError: (message: string) => void
}

/** A header value as one string: repeated headers arrive as an array, and the first one is the caller's. */
function firstHeader(value: string | string[] | undefined): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.find((item) => typeof item === 'string')
  return undefined
}

export function createOfficeMcpHost(deps: OfficeMcpHostDeps): OfficeLaunchHost {
  const paths = officePaths(deps.userDataDir, deps.join)
  // The prompts and mcp folders are siblings of the path helpers' files: created before every write.
  const promptsDir = deps.join(paths.dir, 'prompts')
  const mcpDir = deps.join(paths.dir, 'mcp')

  let started = false
  let starting: Promise<void> | null = null
  let token = ''
  let port = 0
  let server: { stop: () => Promise<void> } | null = null

  /**
   * Who is calling: both headers must be present and valid. An invalid or missing header gets no tools at all, so a
   * forged or half-written config cannot reach another role's tools.
   */
  function callerFor(headers: IncomingHttpHeaders | undefined): OfficeCaller | null {
    const role = firstHeader(headers?.[OFFICE_ROLE_HEADER])
    const sessionId = firstHeader(headers?.[OFFICE_SESSION_HEADER])?.trim()
    if (role === undefined || !isOfficeRole(role)) return null
    if (sessionId === undefined || sessionId.length === 0) return null
    return { role, sessionId }
  }

  function start(): Promise<void> {
    if (starting !== null) return starting
    const run = (async (): Promise<void> => {
      const nextToken = deps.newToken()
      const created = await deps.startServer({
        token: nextToken,
        tools: (headers) => {
          const caller = callerFor(headers)
          return caller === null ? [] : deps.toolsFor(caller)
        }
      })
      server = created
      port = created.port
      token = nextToken
      started = true
    })()
    // A server that could not start must not be remembered as starting, and Office mode must not stop the app from
    // opening: report it and let the next start() try again.
    starting = run.catch((error: unknown) => {
      starting = null
      deps.onError(`Office MCP server could not start: ${errorMessage(error)}`)
    })
    return starting
  }

  /**
   * D102: the session's own model and prompt extras. A broken per-developer setting must not lose the Office tools:
   * report it and start the session with Claude's defaults instead.
   */
  function optionsFor(session: { readonly id: string; readonly role: OfficeRole }): OfficeLaunchOptions {
    try {
      return deps.launchOptionsFor(session)
    } catch (error) {
      deps.onError(`Office launch options for session ${session.id}: ${errorMessage(error)}`)
      return EMPTY_LAUNCH_OPTIONS
    }
  }

  /**
   * The session's whole prompt: its rendered template, how it uses its tools, then the user's extra instructions. Every
   * agent gets the same text, only the file that carries it differs (D106, D107).
   */
  function promptTextFor(session: { readonly role: OfficeRole }, options: OfficeLaunchOptions): string {
    return composeOfficePrompt(
      deps.renderTemplatePrompt(session.role),
      session.role,
      deps.templateFor(session.role),
      options.extraInstructions
    )
  }

  /**
   * Writes the session's prompt (and, for Claude, the mcp config) and returns their paths, or null when a write
   * failed: without its files the session would start with a config that cannot work, so it starts without Office tools.
   */
  function writeLaunchFiles(
    session: { readonly id: string; readonly role: OfficeRole },
    options: OfficeLaunchOptions,
    withMcpConfig: boolean
  ): { readonly prompt: string; readonly mcpConfig: string } | null {
    const prompt = paths.promptFor(session.id)
    const mcpConfig = paths.mcpConfigFor(session.id)
    try {
      deps.mkdirSync(promptsDir)
      deps.writeFileSync(prompt, promptTextFor(session, options))
      if (withMcpConfig) {
        deps.mkdirSync(mcpDir)
        deps.writeFileSync(mcpConfig, officeMcpConfigText(port, token, { role: session.role, sessionId: session.id }))
      }
    } catch (error) {
      deps.onError(`Office launch files for session ${session.id}: ${errorMessage(error)}`)
      return null
    }
    return { prompt, mcpConfig }
  }

  /**
   * D107: a Cursor developer takes its instructions and its MCP server from its own project folder: the rule file gets
   * the same prompt every agent gets, and `.cursor/mcp.json` gets the Office entry merged in (never replacing the
   * person's own servers). A failure is reported and the session starts without the Office tools.
   */
  function writeCursorFiles(
    session: { readonly id: string; readonly role: OfficeRole; readonly cwd: string },
    options: OfficeLaunchOptions
  ): void {
    const mcpPath = deps.join(session.cwd, CURSOR_MCP_FILE)
    // Merged before anything is written: a file that cannot be parsed must be left exactly as it is.
    const mcpText = mergeCursorMcpFile(
      deps.readFileSync(mcpPath),
      officeCursorMcpConfig(port, token, { role: session.role, sessionId: session.id })
    )
    deps.mkdirSync(deps.join(session.cwd, '.cursor', 'rules'))
    deps.writeFileSync(deps.join(session.cwd, CURSOR_RULE_FILE), cursorRuleText(promptTextFor(session, options)))
    deps.writeFileSync(mcpPath, mcpText)
    keepCursorFilesOutOfGit(session.cwd)
  }

  /**
   * D107: the two launch files are local, so their paths go in the repo's local exclude file (shared by its worktrees)
   * and are never committed. A repo that tracks its own `.cursor/mcp.json` keeps it: only this worktree's copy is
   * skip-worktree, so the Office entry merged into it never shows up as a change. Not a repo (the Office workspace
   * folder) = every git step is skipped.
   */
  function keepCursorFilesOutOfGit(cwd: string): void {
    const commonDir = deps.runGit(cwd, ['rev-parse', '--git-common-dir'])?.trim()
    if (commonDir === undefined || commonDir.length === 0) return
    // git answers relative ('.git') or absolute (a worktree's main repo): both are read from the session folder.
    const root = resolve(cwd, commonDir)
    const excludePath = deps.join(root, 'info', 'exclude')
    const existing = deps.readFileSync(excludePath) ?? ''
    const listed = new Set(
      existing
        .split(/\r?\n/)
        .map((line) => line.trim().replace(/\\/g, '/'))
        .filter((line) => line.length > 0)
    )
    const missing = CURSOR_OFFICE_FILES.filter((file) => !listed.has(file))
    if (missing.length > 0) {
      deps.mkdirSync(deps.join(root, 'info'))
      const base = existing.length === 0 || existing.endsWith('\n') ? existing : `${existing}\n`
      deps.writeFileSync(excludePath, `${base}${missing.join('\n')}\n`)
    }
    // null = the file is not tracked: nothing to hide from the index.
    if (deps.runGit(cwd, ['ls-files', '--error-unmatch', CURSOR_MCP_FILE]) === null) return
    deps.runGit(cwd, ['update-index', '--skip-worktree', CURSOR_MCP_FILE])
  }

  function cursorExtrasFor(session: OfficeLaunchSession): OfficeLaunchExtras {
    if (!started) return {}
    const options = optionsFor(session)
    try {
      writeCursorFiles(session, options)
    } catch (error) {
      deps.onError(`Office launch files for session ${session.id}: ${errorMessage(error)}`)
      return {}
    }
    // D107: the project server shows as "needs approval", which --approve-mcps answers; the model has no place in the
    // project files, so it travels as an argument. D108: an adviser reads the office repos through --add-dir, as on Claude.
    const model = options.model.trim()
    const addDirs = options.addDirs.filter((dir) => dir.trim().length > 0).flatMap((dir) => ['--add-dir', dir])
    return { cursorArgs: ['--approve-mcps', ...(model.length > 0 ? ['--model', model] : []), ...addDirs] }
  }

  function claudeArgsFor(session: { readonly id: string; readonly role: OfficeRole }): readonly string[] {
    if (!started) return []
    const options = optionsFor(session)
    const files = writeLaunchFiles(session, options, true)
    if (files === null) return []
    return officeLaunchArgs({ mcpConfig: files.mcpConfig, prompt: files.prompt }, options.model, options.addDirs)
  }

  return {
    start,

    launchArgsFor(session: { readonly id: string; readonly role: OfficeRole }): readonly string[] {
      return claudeArgsFor(session)
    },

    launchExtrasFor(session: OfficeLaunchSession): OfficeLaunchExtras {
      if (!started) return {}
      if (session.agent === 'claude') return { claudeArgs: claudeArgsFor(session) }
      // D107: a Cursor session reads the shared server and its prompt from its own folder.
      if (session.agent === 'cursor') return cursorExtrasFor(session)
      // D106: OpenCode takes the same prompt file as its instructions and the shared server through its own config.
      // D108: it has no --add-dir flag; an adviser reaches the office repos by path instead.
      const options = optionsFor(session)
      const files = writeLaunchFiles(session, options, false)
      // Without its instructions file the session would have neither the role prompt nor the Office tools.
      if (files === null) return {}
      return {
        opencodeConfig: officeOpencodeConfig(port, token, { role: session.role, sessionId: session.id }, files.prompt, options.model)
      }
    },

    async stop(): Promise<void> {
      const current = server
      server = null
      started = false
      starting = null
      token = ''
      port = 0
      if (current === null) return
      try {
        await current.stop()
      } catch (error) {
        deps.onError(`Office MCP server could not stop: ${errorMessage(error)}`)
      }
    }
  }
}
