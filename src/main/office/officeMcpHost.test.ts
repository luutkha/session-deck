import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import type { IncomingHttpHeaders } from 'node:http'
import type { OfficeRole } from '../../shared/officeTypes'
import { OFFICE_ROLE_HEADER, OFFICE_SESSION_HEADER, type OfficeCaller } from './officeContract'
import { composeOfficePrompt, officeMcpConfigText, officeOpencodeConfig, officePaths, type OfficeRoleBrief } from './officeLaunch'
import { createOfficeMcpHost, type OfficeLaunchOptions, type OfficeMcpHostDeps } from './officeMcpHost'
import type { McpTool } from '../jarvis/mcpProtocol'

const FAKE_TOOLS: readonly McpTool[] = [
  { name: 'office_ask', description: 'Ask another role.', inputSchema: { type: 'object' }, run: async () => 'ok' }
]

/** What the host reads from a role's template: only these two fields reach the prompt. */
function templateOf(role: OfficeRole): OfficeRoleBrief {
  return { title: role, summary: '' }
}

function setup(overrides: Partial<OfficeMcpHostDeps> = {}): {
  readonly deps: OfficeMcpHostDeps
  readonly files: Map<string, string>
  readonly dirs: readonly string[]
  readonly errors: readonly string[]
  readonly callers: readonly OfficeCaller[]
  readonly sessions: readonly { readonly id: string; readonly role: OfficeRole }[]
  readonly headerTools: () => ((headers?: IncomingHttpHeaders) => readonly McpTool[]) | null
  readonly startCalls: () => number
  readonly tokenCalls: () => number
  readonly stopCalls: () => number
  readonly writesTo: (path: string) => string | undefined
} {
  const files = new Map<string, string>()
  const dirs: string[] = []
  const errors: string[] = []
  const callers: OfficeCaller[] = []
  const sessions: { readonly id: string; readonly role: OfficeRole }[] = []
  let headerTools: ((headers?: IncomingHttpHeaders) => readonly McpTool[]) | null = null
  let startCalls = 0
  let tokenCalls = 0
  let stopCalls = 0

  const deps: OfficeMcpHostDeps = {
    userDataDir: 'C:/data',
    join,
    newToken: () => {
      tokenCalls += 1
      return 'tok-1'
    },
    writeFileSync: (path, data) => {
      files.set(path, data)
    },
    mkdirSync: (path) => {
      dirs.push(path)
    },
    startServer: async (options) => {
      startCalls += 1
      headerTools = options.tools
      return {
        port: 4321,
        stop: async () => {
          stopCalls += 1
        }
      }
    },
    toolsFor: (caller) => {
      callers.push(caller)
      return FAKE_TOOLS
    },
    renderTemplatePrompt: (role: OfficeRole) => `Template for ${role}.`,
    templateFor: templateOf,
    launchOptionsFor: (session) => {
      sessions.push(session)
      return { model: 'sonnet', extraInstructions: '', addDirs: [] }
    },
    onError: (message) => {
      errors.push(message)
    },
    ...overrides
  }

  return {
    deps,
    files,
    dirs,
    errors,
    callers,
    sessions,
    headerTools: () => headerTools,
    startCalls: () => startCalls,
    tokenCalls: () => tokenCalls,
    stopCalls: () => stopCalls,
    writesTo: (path) => files.get(path)
  }
}

describe('office MCP host', () => {
  it('gives a session no Office arguments before the server is started', () => {
    const fake = setup()
    const host = createOfficeMcpHost(fake.deps)
    expect(host.launchArgsFor({ id: 'dev-1', role: 'developer' })).toEqual([])
    expect(fake.files.size).toBe(0)
  })

  it('gives a session no launch extras before the server is started', () => {
    const fake = setup()
    const host = createOfficeMcpHost(fake.deps)

    expect(host.launchExtrasFor({ id: 'tl-1', role: 'techlead', agent: 'claude' })).toEqual({})
    expect(host.launchExtrasFor({ id: 'dev-1', role: 'developer', agent: 'opencode' })).toEqual({})
    expect(fake.files.size).toBe(0)
  })

  it('writes both launch files and returns the trusted arguments after start', async () => {
    const fake = setup()
    const host = createOfficeMcpHost(fake.deps)
    await host.start()

    const args = host.launchArgsFor({ id: 'dev 1', role: 'developer' })
    const paths = officePaths('C:/data', join)
    const promptPath = join('C:/data', 'office', 'prompts', 'dev_1.md')
    const configPath = join('C:/data', 'office', 'mcp', 'dev_1.json')
    expect(paths.promptFor('dev 1')).toBe(promptPath)
    expect(args).toEqual(['--mcp-config', configPath, '--append-system-prompt-file', promptPath, '--model', 'sonnet'])
    expect(fake.sessions).toEqual([{ id: 'dev 1', role: 'developer' }])

    expect(fake.writesTo(promptPath)).toBe(composeOfficePrompt('Template for developer.', 'developer', templateOf('developer')))
    const config = JSON.parse(fake.writesTo(configPath) ?? '') as unknown
    expect(config).toEqual(JSON.parse(officeMcpConfigText(4321, 'tok-1', { role: 'developer', sessionId: 'dev 1' })))
    expect(fake.dirs).toEqual([join('C:/data', 'office', 'prompts'), join('C:/data', 'office', 'mcp')])
  })

  it('gives each session its own model, extra instructions and readable folders', async () => {
    const options = new Map<string, OfficeLaunchOptions>([
      ['dev-1', { model: 'opus', extraInstructions: 'Use tabs.', addDirs: ['C:/repos/one'] }],
      ['tl-1', { model: '', extraInstructions: '', addDirs: ['C:/repos/one', 'C:/repos/two'] }]
    ])
    const fake = setup({ launchOptionsFor: (session) => options.get(session.id) ?? { model: '', extraInstructions: '', addDirs: [] } })
    const host = createOfficeMcpHost(fake.deps)
    await host.start()

    const developer = host.launchArgsFor({ id: 'dev-1', role: 'developer' })
    expect(developer).toContain('--model')
    expect(developer[developer.indexOf('--model') + 1]).toBe('opus')
    expect(developer.slice(-2)).toEqual(['--add-dir', 'C:/repos/one'])
    const prompt = fake.writesTo(officePaths('C:/data', join).promptFor('dev-1')) ?? ''
    expect(prompt.endsWith('\n\nExtra instructions from the user:\nUse tabs.')).toBe(true)

    const techlead = host.launchArgsFor({ id: 'tl-1', role: 'techlead' })
    expect(techlead).not.toContain('--model')
    expect(techlead.slice(-4)).toEqual(['--add-dir', 'C:/repos/one', '--add-dir', 'C:/repos/two'])
    const leadPrompt = fake.writesTo(officePaths('C:/data', join).promptFor('tl-1')) ?? ''
    expect(leadPrompt).not.toContain('Extra instructions')
  })

  it('returns the Claude arguments as extras for a Claude session, writing both files', async () => {
    const fake = setup()
    const host = createOfficeMcpHost(fake.deps)
    await host.start()

    const extras = host.launchExtrasFor({ id: 'tl-1', role: 'techlead', agent: 'claude' })

    expect(extras).toEqual({ claudeArgs: host.launchArgsFor({ id: 'tl-1', role: 'techlead' }) })
    expect(extras.claudeArgs).toContain('--mcp-config')
    expect(fake.writesTo(officePaths('C:/data', join).mcpConfigFor('tl-1'))).not.toBeUndefined()
  })

  it('gives an OpenCode session the prompt file as instructions and the server config', async () => {
    const fake = setup({
      launchOptionsFor: () => ({ model: 'anthropic/claude-sonnet-4', extraInstructions: 'Use tabs.', addDirs: ['C:/repos/one'] })
    })
    const host = createOfficeMcpHost(fake.deps)
    await host.start()

    const extras = host.launchExtrasFor({ id: 'dev 1', role: 'developer', agent: 'opencode' })

    const paths = officePaths('C:/data', join)
    const promptPath = paths.promptFor('dev 1')
    expect(extras).toEqual({
      opencodeConfig: officeOpencodeConfig(4321, 'tok-1', { role: 'developer', sessionId: 'dev 1' }, promptPath, 'anthropic/claude-sonnet-4')
    })
    // The same prompt as Claude gets, extra instructions included; no Claude-only mcp config file is written.
    expect(fake.writesTo(promptPath)).toBe(
      composeOfficePrompt('Template for developer.', 'developer', templateOf('developer'), 'Use tabs.')
    )
    expect(fake.writesTo(paths.mcpConfigFor('dev 1'))).toBeUndefined()
    expect(fake.dirs).toEqual([join('C:/data', 'office', 'prompts')])
    // OpenCode has no --add-dir: the folders are a Claude launch detail.
    expect(JSON.stringify(extras.opencodeConfig)).not.toContain('C:/repos/one')
  })

  it('leaves the model out of an OpenCode config when the session has none', async () => {
    const fake = setup({ launchOptionsFor: () => ({ model: '', extraInstructions: '', addDirs: [] }) })
    const host = createOfficeMcpHost(fake.deps)
    await host.start()

    const extras = host.launchExtrasFor({ id: 'dev-2', role: 'developer', agent: 'opencode' })

    expect(extras.opencodeConfig).not.toHaveProperty('model')
  })

  it('starts an OpenCode session plain when its prompt file cannot be written', async () => {
    const fake = setup({
      writeFileSync: () => {
        throw new Error('disk full')
      }
    })
    const host = createOfficeMcpHost(fake.deps)
    await host.start()

    expect(host.launchExtrasFor({ id: 'dev-1', role: 'developer', agent: 'opencode' })).toEqual({})
    expect(fake.errors).toHaveLength(1)
    expect(fake.errors[0]).toContain('dev-1')
    expect(fake.errors[0]).toContain('disk full')
  })

  it('returns Claude defaults when an OpenCode session launch options throw, and reports it', async () => {
    const fake = setup({
      launchOptionsFor: () => {
        throw new Error('bad config')
      }
    })
    const host = createOfficeMcpHost(fake.deps)
    await host.start()

    const extras = host.launchExtrasFor({ id: 'dev-3', role: 'developer', agent: 'opencode' })

    expect(extras.opencodeConfig).not.toHaveProperty('model')
    expect(extras.opencodeConfig).toHaveProperty('instructions')
    expect(fake.errors).toHaveLength(1)
    expect(fake.errors[0]).toContain('bad config')
  })

  it('starts a session with Claude defaults when its launch options throw, and reports it', async () => {
    const fake = setup({
      launchOptionsFor: () => {
        throw new Error('bad config')
      }
    })
    const host = createOfficeMcpHost(fake.deps)
    await host.start()

    const args = host.launchArgsFor({ id: 'dev-2', role: 'developer' })

    expect(args).toEqual([
      '--mcp-config',
      join('C:/data', 'office', 'mcp', 'dev-2.json'),
      '--append-system-prompt-file',
      join('C:/data', 'office', 'prompts', 'dev-2.md')
    ])
    expect(fake.errors).toHaveLength(1)
    expect(fake.errors[0]).toContain('dev-2')
    expect(fake.errors[0]).toContain('bad config')
    expect(fake.writesTo(join('C:/data', 'office', 'prompts', 'dev-2.md'))).toBe(
      composeOfficePrompt('Template for developer.', 'developer', templateOf('developer'))
    )
  })

  it('selects the caller from the headers and refuses a missing or invalid role or session', async () => {
    const fake = setup()
    const host = createOfficeMcpHost(fake.deps)
    await host.start()
    const tools = fake.headerTools()
    expect(tools).not.toBeNull()
    if (tools === null) return

    expect(tools({ [OFFICE_ROLE_HEADER]: 'techlead', [OFFICE_SESSION_HEADER]: 'lead-1' })).toBe(FAKE_TOOLS)
    expect(fake.callers).toEqual([{ role: 'techlead', sessionId: 'lead-1' }])

    expect(tools({ [OFFICE_SESSION_HEADER]: 'lead-1' })).toEqual([])
    expect(tools({ [OFFICE_ROLE_HEADER]: 'boss', [OFFICE_SESSION_HEADER]: 'lead-1' })).toEqual([])
    expect(tools({ [OFFICE_ROLE_HEADER]: 'techlead' })).toEqual([])
    expect(tools({ [OFFICE_ROLE_HEADER]: 'techlead', [OFFICE_SESSION_HEADER]: '   ' })).toEqual([])
    expect(tools(undefined)).toEqual([])
    expect(fake.callers).toHaveLength(1)
  })

  it('takes the first value when a header is repeated', async () => {
    const fake = setup()
    const host = createOfficeMcpHost(fake.deps)
    await host.start()
    const tools = fake.headerTools()
    if (tools === null) throw new Error('server was not started')

    expect(tools({ [OFFICE_ROLE_HEADER]: ['sa', 'ba'], [OFFICE_SESSION_HEADER]: ['sa-1', 'ba-1'] })).toBe(FAKE_TOOLS)
    expect(fake.callers).toEqual([{ role: 'sa', sessionId: 'sa-1' }])
  })

  it('starts the shared server only once', async () => {
    const fake = setup()
    const host = createOfficeMcpHost(fake.deps)
    await Promise.all([host.start(), host.start()])
    await host.start()
    expect(fake.startCalls()).toBe(1)
    expect(fake.tokenCalls()).toBe(1)
  })

  it('starts the session without Office tools when the launch files cannot be written', async () => {
    const fake = setup({
      writeFileSync: () => {
        throw new Error('disk full')
      }
    })
    const host = createOfficeMcpHost(fake.deps)
    await host.start()

    expect(host.launchArgsFor({ id: 'dev-1', role: 'developer' })).toEqual([])
    expect(fake.errors).toHaveLength(1)
    expect(fake.errors[0]).toContain('dev-1')
    expect(fake.errors[0]).toContain('disk full')
  })

  it('reports a server that cannot start and keeps Office mode unusable instead of failing', async () => {
    const fake = setup({ startServer: async () => Promise.reject(new Error('port taken')) })
    const host = createOfficeMcpHost(fake.deps)
    await host.start()

    expect(fake.errors).toEqual(['Office MCP server could not start: port taken'])
    expect(host.launchArgsFor({ id: 'dev-1', role: 'developer' })).toEqual([])
  })

  it('stops safely twice and before start', async () => {
    const early = setup()
    await createOfficeMcpHost(early.deps).stop()
    expect(early.stopCalls()).toBe(0)

    const fake = setup()
    const host = createOfficeMcpHost(fake.deps)
    await host.start()
    await host.stop()
    await host.stop()
    expect(fake.stopCalls()).toBe(1)
    expect(host.launchArgsFor({ id: 'dev-1', role: 'developer' })).toEqual([])
  })
})
