// The fork of a conversation (D52, D79): Claude forks its own, an OpenCode conversation is copied through
// `session export` / `session import`, with fresh ids so the import does not collide.

import { describe, it, expect, vi, afterEach } from 'vitest'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { cleanupAgentTempDirs, ocTempDir, OC_ID, setupOpencode } from './testHelpers.agents'
import { cleanupRuntimeTempDirs, setupSleep, sleepMakeSession, sleepTempDir } from './testHelpers.runtime'

afterEach(async () => {
  cleanupAgentTempDirs()
  cleanupRuntimeTempDirs()
})

describe('sessionController.forkSession (D52)', () => {
  const PARENT_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
  const previousConfigDir = process.env.CLAUDE_CONFIG_DIR

  afterEach(() => {
    if (previousConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = previousConfigDir
  })

  /** A fake Claude config dir (never the user's real ~/.claude) holding a transcript for `id`. */
  function withTranscript(id: string): void {
    const config = sleepTempDir()
    const project = join(config, 'projects', 'p')
    require('node:fs').mkdirSync(project, { recursive: true })
    require('node:fs').writeFileSync(join(project, `${id}.jsonl`), '{"type":"user","message":{"role":"user","content":"hi"}}\n')
    process.env.CLAUDE_CONFIG_DIR = config
  }

  it('creates a Claude session in the same folder and group and starts it on a copy of the conversation', async () => {
    withTranscript(PARENT_ID)
    const parent = sleepMakeSession({ id: 'p', name: 'Backend', groupId: null, claudeArgs: ['--verbose'] })
    const { controller, pty, store } = setupSleep([parent])
    const fork = await controller.forkSession('p')
    expect(fork).toMatchObject({ name: 'Backend (fork)', cwd: parent.cwd, claudeArgs: ['--verbose'] })
    expect(fork.agent ?? 'claude').toBe('claude')
    expect(fork.claudeSessionId).toBeDefined()
    expect(fork.claudeSessionId).not.toBe(PARENT_ID)
    const opts = pty.getLastStartOpts(fork.id)
    expect(opts?.internalArgs.slice(-5)).toEqual(['--resume', PARENT_ID, '--fork-session', '--session-id', fork.claudeSessionId])
    expect(store.get().sessions.find((s) => s.id === 'p')?.claudeSessionId).toBe(PARENT_ID)
  })

  it('refuses a session without a saved conversation, and a shell session', async () => {
    process.env.CLAUDE_CONFIG_DIR = sleepTempDir()
    const { controller, store } = setupSleep([sleepMakeSession({ id: 'p' }), sleepMakeSession({ id: 'sh', agent: 'shell' })])
    await expect(controller.forkSession('p')).rejects.toThrow('Nothing to fork yet')
    await expect(controller.forkSession('sh')).rejects.toThrow('Shell sessions cannot be forked')
    await expect(controller.forkSession('nope')).rejects.toThrow('Unknown session')
    expect(store.get().sessions).toHaveLength(2)
  })
})

describe('opencode sessions: copy fork (D79)', () => {
  const COPY_ID = 'ses_copy12345678'
  const EXPORT = JSON.stringify({ info: { id: OC_ID }, messages: [{ id: 'msg_1', type: 'user', text: 'hello' }] })

  /** A fake CLI: export prints EXPORT, import answers with `importOutput`, and the list shows the copy once imported. */
  function cli(options: { importOutput?: string; listCopyAfterImport?: boolean; importError?: string } = {}) {
    let imported = false
    return vi.fn(async (args: string[], _cwd?: string): Promise<string> => {
      if (args[1] === 'export') return EXPORT
      if (args[1] === 'import') {
        if (options.importError !== undefined) throw new Error(options.importError)
        imported = options.listCopyAfterImport !== false
        return options.importOutput ?? ''
      }
      return imported ? JSON.stringify([{ id: COPY_ID, directory: 'C:\\copied', created: 1, updated: 1 }]) : '[]'
    })
  }

  it('exports, imports and creates a session on the new conversation (a copy, not a true fork)', async () => {
    const cwd = ocTempDir()
    const run = cli({ importOutput: `Imported session ${COPY_ID}` })
    const { controller, store, pty, notice } = setupOpencode([], { runOpencode: run })
    const parent = controller.createSession({ cwd, agent: 'opencode', model: 'p/m' })
    controller.handleHookEvent({ sessionId: parent.id, event: 'AgentSession', message: OC_ID })

    const fork = await controller.forkSession(parent.id)

    expect(fork.name).toBe(`${parent.name} (fork)`)
    expect(fork.cwd).toBe(cwd)
    expect(fork.agent).toBe('opencode')
    expect(fork.model).toBe('p/m')
    expect(fork.opencodeSessionId).toBe(COPY_ID)
    expect(store.get().sessions).toHaveLength(2)
    const opts = pty.getLastStartOpts(fork.id)!
    expect(opts.internalArgs).toEqual(['--standalone', '-s', COPY_ID])
    expect(JSON.parse(opts.env.OPENCODE_CONFIG_CONTENT).model).toBe('p/m')
    expect(store.get().sessions.find((s) => s.id === parent.id)!.opencodeSessionId).toBe(OC_ID)
    expect(String(notice.mock.calls[0][0])).toContain('not a true fork')
  })

  it('finds the new id in the before/after list when import prints none, and deletes the temp file', async () => {
    const cwd = ocTempDir()
    const files: string[] = []
    const run = cli({ listCopyAfterImport: true })
    const { controller } = setupOpencode([], { runOpencode: run })
    const parent = controller.createSession({ cwd, agent: 'opencode' })
    controller.handleHookEvent({ sessionId: parent.id, event: 'AgentSession', message: OC_ID })
    run.mockImplementation(async (args: string[], _cwd?: string): Promise<string> => {
      if (args[1] === 'export') return EXPORT
      if (args[1] === 'import') {
        files.push(args[2])
        return ''
      }
      return files.length > 0 ? JSON.stringify([{ id: COPY_ID, directory: cwd, created: 1, updated: 1 }]) : '[]'
    })

    const fork = await controller.forkSession(parent.id)

    expect(fork.opencodeSessionId).toBe(COPY_ID)
    expect(files).toHaveLength(1)
    expect(existsSync(files[0])).toBe(false)
    // Import runs in the session's folder, and both listings (before and after) do too.
    const importCall = run.mock.calls.find((call) => call[0][1] === 'import')
    expect(importCall?.[1]).toBe(cwd)
    const listCwds = run.mock.calls.filter((call) => call[0][1] === 'list').map((call) => call[1])
    expect(listCwds).toEqual([cwd, cwd])
  })

  it('leaves no session behind when the import fails', async () => {
    const cwd = ocTempDir()
    const { controller, store } = setupOpencode([], { runOpencode: cli({ importError: 'boom' }) })
    const parent = controller.createSession({ cwd, agent: 'opencode' })
    controller.handleHookEvent({ sessionId: parent.id, event: 'AgentSession', message: OC_ID })

    await expect(controller.forkSession(parent.id)).rejects.toThrow('Could not copy the OpenCode conversation: boom')
    expect(store.get().sessions).toHaveLength(1)
  })

  it('refuses (and adds nothing) when import neither prints the id nor adds a row', async () => {
    const cwd = ocTempDir()
    const { controller, store } = setupOpencode([], { runOpencode: cli({ listCopyAfterImport: false }) })
    const parent = controller.createSession({ cwd, agent: 'opencode' })
    controller.handleHookEvent({ sessionId: parent.id, event: 'AgentSession', message: OC_ID })

    await expect(controller.forkSession(parent.id)).rejects.toThrow('did not say which new session')
    expect(store.get().sessions).toHaveLength(1)
  })

  it('deletes the imported conversation when the import did not say which one it made', async () => {
    const cwd = ocTempDir()
    const bigExport = JSON.stringify({ info: { id: 'ses_0123456789abAAAAAAAAAAAAAA' }, messages: [] })
    const run = vi.fn(async (args: string[]): Promise<string> => (args[1] === 'export' ? bigExport : args[1] === 'list' ? '[]' : ''))
    const { controller } = setupOpencode([], { runOpencode: run })
    const parent = controller.createSession({ cwd, agent: 'opencode' })
    controller.handleHookEvent({ sessionId: parent.id, event: 'AgentSession', message: OC_ID })

    await expect(controller.forkSession(parent.id)).rejects.toThrow('did not say which new session')
    const del = run.mock.calls.find((call) => call[0][1] === 'delete')
    expect(del?.[0][2]).toMatch(/^ses_0123456789ab/)
    expect(del?.[0][2]).not.toBe('ses_0123456789abAAAAAAAAAAAAAA')
  })

  it('refuses an OpenCode session with no saved conversation and an export that is not JSON', async () => {
    const cwd = ocTempDir()
    const noId = setupOpencode([], { runOpencode: cli() })
    const parent = noId.controller.createSession({ cwd, agent: 'opencode' })
    await expect(noId.controller.forkSession(parent.id)).rejects.toThrow('Nothing to fork yet')

    const badExport = setupOpencode([], { runOpencode: async (): Promise<string> => 'Session not found: ses_x12345678' })
    const withId = badExport.controller.createSession({ cwd, agent: 'opencode' })
    badExport.controller.handleHookEvent({ sessionId: withId.id, event: 'AgentSession', message: OC_ID })
    await expect(badExport.controller.forkSession(withId.id)).rejects.toThrow('did not print session JSON')
    expect(badExport.store.get().sessions).toHaveLength(1)
  })
})
