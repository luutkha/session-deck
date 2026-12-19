// The OpenCode plugin health (D79): the window in which the injected plugin must report, the recovery of a
// conversation id it never reported, and the conservative usage-limit scan of the last screen lines.

import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanupAgentTempDirs, listRow, ocTempDir, OC_ID, setupOpencode } from './testHelpers.agents'

afterEach(async () => {
  cleanupAgentTempDirs()
})

describe('opencode sessions: session-id recovery (D79)', () => {
  it('a resume without an id lists sessions and adopts the single match (same setter as the plugin)', async () => {
    const cwd = ocTempDir()
    let output = '[]'
    const run = vi.fn(async (args: string[]) => {
      expect(args).toEqual(['session', 'list', '--format', 'json', '--max-count', '300'])
      return output
    })
    const { controller, store } = setupOpencode([], { runOpencode: run })
    const created = controller.createSession({ cwd, agent: 'opencode' })
    expect(run).not.toHaveBeenCalled()

    controller.sleepSession(created.id)
    output = listRow(OC_ID, cwd, Date.now())
    controller.setActiveSession(created.id)

    await vi.waitFor(() => {
      expect(store.get().sessions.find((s) => s.id === created.id)!.opencodeSessionId).toBe(OC_ID)
    })
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('several matches are not guessed: nothing is stored and one notice is shown', async () => {
    const cwd = ocTempDir()
    let output = '[]'
    const run = vi.fn(async () => output)
    const { controller, store, notice } = setupOpencode([], { runOpencode: run })
    const created = controller.createSession({ cwd, agent: 'opencode' })

    controller.sleepSession(created.id)
    const at = Date.now()
    output = JSON.stringify([
      { id: OC_ID, directory: cwd, created: at, updated: at },
      { id: 'ses_second12345678', directory: cwd, created: at, updated: at }
    ])
    controller.setActiveSession(created.id)

    await vi.waitFor(() => expect(notice).toHaveBeenCalledTimes(1))
    expect(String(notice.mock.calls[0][0])).toContain('several conversations match this launch')
    expect(store.get().sessions.find((s) => s.id === created.id)!.opencodeSessionId).toBeUndefined()
  })

  it('a plugin-health "missing" with no id also recovers through the list', async () => {
    vi.useFakeTimers()
    try {
      const cwd = ocTempDir()
      const run = vi.fn(async () => listRow(OC_ID, cwd, Date.now()))
      const { controller, store, stateOf } = setupOpencode([], { runOpencode: run, opencodeHealthGraceMs: 1000 })
      const created = controller.createSession({ cwd, agent: 'opencode' })

      await vi.advanceTimersByTimeAsync(1000)

      expect(stateOf(created.id)?.opencodePlugin).toBe('missing')
      await vi.waitFor(() => {
        expect(store.get().sessions.find((s) => s.id === created.id)!.opencodeSessionId).toBe(OC_ID)
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('never runs for a Claude session resumed without a conversation id', async () => {
    const run = vi.fn(async () => '[]')
    const { controller } = setupOpencode([], { runOpencode: run })
    const created = controller.createSession({ cwd: ocTempDir() })

    controller.sleepSession(created.id)
    controller.setActiveSession(created.id)
    await Promise.resolve()

    expect(run).not.toHaveBeenCalled()
  })
})

describe('opencode sessions: plugin health (D79)', () => {
  it('is "missing" after the grace window without a plugin event, and "ok" once one arrives', async () => {
    vi.useFakeTimers()
    try {
      const { controller, stateOf } = setupOpencode([], { opencodeHealthGraceMs: 1000 })
      const created = controller.createSession({ cwd: ocTempDir(), agent: 'opencode' })
      expect(stateOf(created.id)?.opencodePlugin).toBeUndefined()

      await vi.advanceTimersByTimeAsync(1000)
      expect(stateOf(created.id)?.opencodePlugin).toBe('missing')

      controller.handleHookEvent({ sessionId: created.id, event: 'AgentSession', message: OC_ID })
      expect(stateOf(created.id)?.opencodePlugin).toBe('ok')
    } finally {
      vi.useRealTimers()
    }
  })

  it('an event inside the window marks it "ok" at once and the window never fires later', async () => {
    vi.useFakeTimers()
    try {
      const { controller, stateOf } = setupOpencode([], { opencodeHealthGraceMs: 1000 })
      const created = controller.createSession({ cwd: ocTempDir(), agent: 'opencode' })
      controller.handleHookEvent({ sessionId: created.id, event: 'Stop' })
      expect(stateOf(created.id)?.opencodePlugin).toBe('ok')

      await vi.advanceTimersByTimeAsync(5000)
      expect(stateOf(created.id)?.opencodePlugin).toBe('ok')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a fresh process starts unknown again (a previous ok is cleared on restart)', async () => {
    const { controller, stateOf } = setupOpencode()
    const created = controller.createSession({ cwd: ocTempDir(), agent: 'opencode' })
    controller.handleHookEvent({ sessionId: created.id, event: 'AgentSession', message: OC_ID })
    expect(stateOf(created.id)?.opencodePlugin).toBe('ok')

    await controller.restartSession(created.id)
    expect(stateOf(created.id)?.opencodePlugin).toBeUndefined()
  })
})

describe('opencode sessions: usage-limit scan (D79)', () => {
  it('reports a limit once per occurrence and again after a new prompt', () => {
    const onUsageLimit = vi.fn()
    const { controller, pty } = setupOpencode([], { onUsageLimit })
    const created = controller.createSession({ cwd: ocTempDir(), agent: 'opencode' })

    pty.fireData(created.id, 'Reading files...\nFree usage limit reached, resets at 5pm\n')
    expect(onUsageLimit).toHaveBeenCalledTimes(1)

    // The same banner redrawn while the turn is cut off is not a second occurrence.
    pty.fireData(created.id, 'Free usage limit reached, resets at 5pm\n')
    expect(onUsageLimit).toHaveBeenCalledTimes(1)

    controller.handleHookEvent({ sessionId: created.id, event: 'UserPromptSubmit' })
    pty.fireData(created.id, 'Free usage limit reached, resets at 5pm\n')
    expect(onUsageLimit).toHaveBeenCalledTimes(2)
  })

  it('ignores ordinary output and a limit line that scrolled out of the last 25 lines', () => {
    const onUsageLimit = vi.fn()
    const { controller, pty } = setupOpencode([], { onUsageLimit })
    const created = controller.createSession({ cwd: ocTempDir(), agent: 'opencode' })

    pty.fireData(created.id, 'Done.\nChecking src/rate-limit.ts and error handling\n')
    expect(onUsageLimit).not.toHaveBeenCalled()

    pty.fireData(created.id, `Free usage limit reached\n${'plain output line\n'.repeat(30)}`)
    expect(onUsageLimit).not.toHaveBeenCalled()
  })
})

describe('opencode sessions: session-id recovery runs in the session folder (D79)', () => {
  it('passes the session cwd to the listing, so another project cannot hide the conversation', async () => {
    const cwd = ocTempDir()
    const run = vi.fn(async (_args: string[], _cwd?: string): Promise<string> => listRow(OC_ID, cwd, Date.now()))
    const { controller } = setupOpencode([], { runOpencode: run })
    const created = controller.createSession({ cwd, agent: 'opencode' })

    controller.sleepSession(created.id)
    controller.setActiveSession(created.id)

    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    expect(run.mock.calls[0][1]).toBe(cwd)
  })
})
