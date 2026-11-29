// Office mode (D101): ONE shared local MCP server for every Office session, plus the per-session launch files each
// Office Claude session starts with. The caller (role + session id) comes from the MCP config's headers, so a single
// server serves the whole office and every tool call knows who made it. All IO comes in through deps (tests pass fakes).
import type { IncomingHttpHeaders } from 'node:http'
import { isOfficeRole, type OfficeRole } from '../../shared/officeTypes'
import { errorMessage } from '../../shared/guards'
import type { McpTool } from '../jarvis/mcpProtocol'
import { OFFICE_ROLE_HEADER, OFFICE_SESSION_HEADER, type OfficeCaller, type OfficeHost } from './officeContract'
import { composeOfficePrompt, officeLaunchArgs, officeMcpConfigText, officeOpencodeConfig, officePaths, type OfficeRoleBrief } from './officeLaunch'

/** D102: how one session starts: its model, the user's extra prompt and the folders it may also read. */
export interface OfficeLaunchOptions {
  readonly model: string
  readonly extraInstructions: string
  readonly addDirs: readonly string[]
}

/** D106: an Office session as its launch needs it: a developer may run on OpenCode, every adviser stays on Claude. */
export interface OfficeLaunchSession {
  readonly id: string
  readonly role: OfficeRole
  readonly agent: 'claude' | 'opencode'
}

/** D106: what a session adds to its launch (Jarvis's LaunchExtras shape, kept here so the office needs no app wiring). */
export interface OfficeLaunchExtras {
  readonly claudeArgs?: readonly string[]
  readonly opencodeConfig?: Readonly<Record<string, unknown>>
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
  /** Recursive: creates `<userData>/office/prompts` and `<userData>/office/mcp`. */
  readonly mkdirSync: (path: string) => void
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
      deps.writeFileSync(
        prompt,
        composeOfficePrompt(deps.renderTemplatePrompt(session.role), session.role, deps.templateFor(session.role), options.extraInstructions)
      )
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
      // D106: OpenCode takes the same prompt file as its instructions and the shared server through its own config.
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
