// An OpenCode session (D79): its launch spec, the conversation id the plugin reports and the exit code it leaves
// behind. The plugin health has its own suite next to this file.

import { describe, it, expect, afterEach } from 'vitest'
import type { CreateSessionInput } from '../../../shared/types'
import { CLAUDE_FLAGS, cleanupAgentTempDirs, ocTempDir, OC_ID, setupOpencode } from './testHelpers.agents'

afterEach(async () => {
  cleanupAgentTempDirs()
})

describe('opencode sessions: launch spec', () => {
  it('createSession with agent opencode launches plain opencode with the model, no Claude flags and the plugin env', () => {
    const { controller, store, pty } = setupOpencode()
    const input: CreateSessionInput = {
      cwd: ocTempDir(),
      agent: 'opencode',
      model: 'opencode/deepseek-v4.1-flash-free'
    }
    const created = controller.createSession(input)

    const opts = pty.getLastStartOpts(created.id)
    expect(opts).toBeDefined()
    expect(opts!.command).toBe('opencode')
    expect(opts!.internalArgs).toEqual(['--standalone'])
    for (const flag of CLAUDE_FLAGS) {
      expect(opts!.internalArgs.join(' ') + ' ' + opts!.claudeArgs.join(' ')).not.toContain(flag)
    }
    // The model travels in the config content: the TUI CLI has no --model flag (it prints help and exits).
    // (The fake attention here returns the raw user config; the permission merge happens inside the real opencodeEnv.)
    expect(opts!.env.OPENCODE_CONFIG_CONTENT).toBe('{"plugin":["file:///x.mjs"],"model":"opencode/deepseek-v4.1-flash-free"}')
    expect(opts!.env.SESSIONDECK_SESSION_ID).toBe(created.id)
    // The stored session carries agent + model, no Claude conversation id bookkeeping.
    const stored = store.get().sessions.find((s) => s.id === created.id)!
    expect(stored.agent).toBe('opencode')
    expect(stored.model).toBe('opencode/deepseek-v4.1-flash-free')
    expect(stored.claudeSessionId).toBeUndefined()
  })

  it('the plugin-reported conversation id switches later starts to `opencode -s <id>`', () => {
    const { controller, pty } = setupOpencode()
    const created = controller.createSession({ cwd: ocTempDir(), agent: 'opencode' })

    // Before the plugin reports: unknown conversation id -> plain new opencode.
    controller.sleepSession(created.id)
    controller.setActiveSession(created.id)
    expect(pty.getLastStartOpts(created.id)!.internalArgs).toEqual(['--standalone'])

    // The plugin reports AgentSession (validated by HookServer first).
    controller.handleHookEvent({ sessionId: created.id, event: 'AgentSession', message: OC_ID })

    controller.sleepSession(created.id)
    controller.setActiveSession(created.id)
    expect(pty.getLastStartOpts(created.id)!.internalArgs).toEqual(['--standalone', '-s', OC_ID])
  })
})

describe('opencode sessions: AgentSession hook events', () => {
  it('stores the reported id as opencodeSessionId (persisted), once', () => {
    const { controller, store, saver } = setupOpencode()
    const created = controller.createSession({ cwd: ocTempDir(), agent: 'opencode' })

    controller.handleHookEvent({ sessionId: created.id, event: 'AgentSession', message: OC_ID })
    expect(store.get().sessions.find((s) => s.id === created.id)!.opencodeSessionId).toBe(OC_ID)
    const savesAfterFirst = saver.mock.calls.length
    expect(savesAfterFirst).toBeGreaterThan(0)

    // Same id again: no change, no save.
    controller.handleHookEvent({ sessionId: created.id, event: 'AgentSession', message: OC_ID })
    expect(saver.mock.calls.length).toBe(savesAfterFirst)

    // Nothing else happens for the AgentSession event: no activity, no auto status.
    expect(store.get().sessions.find((s) => s.id === created.id)!.statusId).toBeNull()
    expect(store.get().sessions.find((s) => s.id === created.id)!.opencodeSessionId).toBe(OC_ID)
  })

  it('AgentSession events for claude sessions are ignored (the id only makes sense for opencode)', () => {
    const { controller, store } = setupOpencode()
    controller.createSession({ cwd: ocTempDir() })
    const claudeSession = store.get().sessions[0]
    expect(claudeSession.claudeSessionId).toBeDefined()
    controller.handleHookEvent({ sessionId: claudeSession.id, event: 'AgentSession', message: OC_ID })
    expect(store.get().sessions[0].opencodeSessionId).toBeUndefined()
    expect(store.get().sessions[0].claudeSessionId).toBe(claudeSession.claudeSessionId)
  })
})

describe('opencode sessions: exit code', () => {
  it('records the pty exit code like a Claude session, so Exited (N) can be shown for every agent', () => {
    const { controller, pty, stateOf } = setupOpencode()
    const created = controller.createSession({ cwd: ocTempDir(), agent: 'opencode' })

    pty.fireExit(created.id, 42)

    expect(stateOf(created.id)?.run).toBe('exited')
    expect(stateOf(created.id)?.exitCode).toBe(42)
  })
})

describe('opencode sessions: sleep + wake and close/reopen', () => {
  it('sleeping and reactivating an opencode session resumes with -s when the id is known', () => {
    const { controller, pty, stateOf } = setupOpencode()
    const created = controller.createSession({ cwd: ocTempDir(), agent: 'opencode', model: 'p/m' })
    controller.handleHookEvent({ sessionId: created.id, event: 'AgentSession', message: OC_ID })

    controller.sleepSession(created.id)
    expect(stateOf(created.id)?.sleeping).toBe(true)

    controller.setActiveSession(created.id)
    const opts = pty.getLastStartOpts(created.id)!
    expect(opts.command).toBe('opencode')
    expect(opts.internalArgs).toEqual(['--standalone', '-s', OC_ID])
    expect(JSON.parse(opts.env.OPENCODE_CONFIG_CONTENT).model).toBe('p/m')
    expect(opts.claudeArgs).toEqual([])
  })

  it('close + reopen of an opencode session with a used conversation id uses -s', () => {
    const { controller, store, pty } = setupOpencode()
    const created = controller.createSession({ cwd: ocTempDir(), agent: 'opencode' })
    controller.handleHookEvent({ sessionId: created.id, event: 'AgentSession', message: OC_ID })

    controller.closeSession(created.id)
    controller.reopenSession(created.id)

    const opts = pty.getLastStartOpts(created.id)!
    expect(opts.internalArgs).toEqual(['--standalone', '-s', OC_ID])
    expect(store.get().sessions.find((s) => s.id === created.id)!.closedAt).toBeUndefined()
  })
})

describe('opencode sessions: close/reopen starts a fresh opencode when the id is unknown', () => {
  it('reopen of an opencode session whose id was never reported starts a fresh opencode', () => {
    const { controller, pty } = setupOpencode()
    const created = controller.createSession({ cwd: ocTempDir(), agent: 'opencode' })

    controller.closeSession(created.id)
    controller.reopenSession(created.id)

    expect(pty.getLastStartOpts(created.id)!.internalArgs).toEqual(['--standalone'])
  })
})
