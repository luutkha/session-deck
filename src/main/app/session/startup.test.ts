// The start of a session (D03, D50): the validation, the process exit, the failed restart and the launch of a
// Claude, a shell or a worktree session.

import { describe, it, expect, vi, afterEach } from 'vitest'
import { rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanupTempDirs, mainMakeSession, mainTempDir, readErrorLog, setupController } from './testHelpers'
import { addWorktree, cleanupCodeTempDirs, codeHarness, codeTempDir } from './testHelpers.code'
import { SHELL_ARGS, resolveShellProgram } from '../shellProgram'

afterEach(async () => {
  cleanupTempDirs()
  await cleanupCodeTempDirs()
  vi.restoreAllMocks()
})

  describe('createSession validation', () => {
    it('leaves no session behind when the folder does not exist', () => {
      const cwd = mainTempDir()
      rmSync(cwd, { recursive: true, force: true })
      const { controller, store, runtime } = setupController()
      const runtimeBefore = runtime.snapshot().length

      expect(() => controller.createSession({ cwd })).toThrow(`Directory not found: ${cwd}`)

      expect(store.get().sessions).toHaveLength(0)
      expect(runtime.snapshot()).toHaveLength(runtimeBefore)
    })
  })

  describe('process exit handling', () => {
    it('ignores an exit for a session that was removed from the store', () => {
      const session = mainMakeSession({ id: 'gone', name: 'Gone', cwd: mainTempDir() })
      const { controller, pty, runtime } = setupController([session])
      controller.initializeRestoredSessions()
      controller.setActiveSession('gone')
      controller.removeSession('gone')
      const listener = vi.fn()
      runtime.subscribe(listener)

      expect(() => pty.fireExit('gone', 1)).not.toThrow()

      expect(listener).not.toHaveBeenCalled()
      expect(runtime.snapshot().find((s) => s.sessionId === 'gone')).toBeUndefined()
    })

    it('a failing automatic fallback restart marks the session exited, logs, and does not throw', () => {
      const session = mainMakeSession({ id: 'fallback-fail', name: 'FallbackFail', cwd: mainTempDir() })
      const { controller, pty, runtime, userDataDir } = setupController([session])
      controller.initializeRestoredSessions()
      controller.setActiveSession('fallback-fail')
      vi.spyOn(pty, 'restart').mockImplementation(() => {
        throw new Error('restart boom')
      })

      pty.fireData('fallback-fail', 'Error: No conversation found for session')
      expect(() => pty.fireExit('fallback-fail', 1)).not.toThrow()

      const state = runtime.snapshot().find((s) => s.sessionId === 'fallback-fail')
      expect(state?.run).toBe('exited')
      expect(state?.exitCode).toBeNull()
      expect(readErrorLog(userDataDir)).toContain('restart boom')
    })
  })

  describe('restartSession failure', () => {
    it('restores the previous start state when pty.restart throws, so a later start is not blocked', async () => {
      const session = mainMakeSession({ id: 'restart-fail', name: 'RestartFail', cwd: mainTempDir() })
      const { controller, pty, runtime } = setupController([session])
      controller.initializeRestoredSessions()
      vi.spyOn(pty, 'restart').mockImplementation(() => {
        throw new Error('spawn denied')
      })

      await expect(controller.restartSession('restart-fail')).rejects.toThrow('spawn denied')
      expect(runtime.snapshot().find((s) => s.sessionId === 'restart-fail')?.run).not.toBe('running')

      vi.restoreAllMocks()
      controller.setActiveSession('restart-fail')

      const opts = pty.getLastStartOpts('restart-fail')
      expect(opts?.internalArgs).toContain('--resume')
      expect(pty.isRunning('restart-fail')).toBe(true)
    })
  })

describe('createSession in a worktree', () => {
  it('runs in the worktree path even when input.cwd points elsewhere', async () => {
    const h = codeHarness()
    const wt = await addWorktree(h.store, 'feature')
    const session = h.controller.createSession({ cwd: resolve('/somewhere/else'), worktreeId: wt.worktreeId, agent: 'shell' })
    expect(session.cwd).toBe(wt.path)
    expect(h.pty.starts[0].cwd).toBe(wt.path)
  })

  it('an unknown worktreeId throws and stores and starts nothing', async () => {
    const h = codeHarness()
    const folder = await codeTempDir()
    expect(() => h.controller.createSession({ cwd: folder, worktreeId: 'missing' })).toThrow('Worktree not found')
    expect(h.store.get().sessions).toEqual([])
    expect(h.pty.starts).toEqual([])
  })
})

// D151: the default shell is this system's own (PowerShell on Windows, the login shell elsewhere).
const DEFAULT_SHELL = resolveShellProgram('system', process.platform, process.env.SHELL)
const DEFAULT_ARGS = [...SHELL_ARGS[DEFAULT_SHELL]]

describe('shell sessions', () => {
  it('start the system shell (PowerShell with -NoLogo on Windows), no hook env and no Claude session id', async () => {
    const h = codeHarness()
    const wt = await addWorktree(h.store, 'shell')
    const session = h.controller.createSession({ cwd: wt.path, worktreeId: wt.worktreeId, agent: 'shell' })
    expect(session.claudeSessionId).toBeUndefined()
    expect(h.store.get().sessions[0].claudeSessionId).toBeUndefined()
    const opts = h.pty.starts[0]
    expect(opts.command).toBe(DEFAULT_SHELL)
    expect(opts.internalArgs).toEqual(DEFAULT_ARGS)
    expect(opts.env).not.toHaveProperty('SESSIONDECK_SESSION_ID')
  })

  it('uses the shell chosen in settings (pwsh, which every system has)', async () => {
    const h = codeHarness()
    h.store.updateSettings({ code: { shell: 'pwsh' } })
    const wt = await addWorktree(h.store, 'pwsh')
    h.controller.createSession({ cwd: wt.path, worktreeId: wt.worktreeId, agent: 'shell' })
    expect(h.pty.starts[0]).toMatchObject({ command: 'pwsh', internalArgs: ['-NoLogo'] })
  })

  it('restart after the shell exited starts a fresh shell and never resumes', async () => {
    const h = codeHarness()
    const wt = await addWorktree(h.store, 'restart')
    const session = h.controller.createSession({ cwd: wt.path, worktreeId: wt.worktreeId, agent: 'shell' })
    h.pty.fireExit(session.id, 0)
    expect(h.pty.starts).toHaveLength(1)
    await h.controller.restartSession(session.id)
    expect(h.pty.starts).toHaveLength(2)
    const restarted = h.pty.starts[1]
    expect(restarted.command).toBe(DEFAULT_SHELL)
    expect(restarted.internalArgs).toEqual(DEFAULT_ARGS)
    expect(JSON.stringify(restarted.internalArgs)).not.toContain('--resume')
  })

  it('an exit does not trigger a Claude-style resume fallback', async () => {
    const h = codeHarness()
    const wt = await addWorktree(h.store, 'exit')
    const session = h.controller.createSession({ cwd: wt.path, worktreeId: wt.worktreeId, agent: 'shell' })
    h.pty.fireExit(session.id, 1)
    expect(h.pty.starts).toHaveLength(1)
    expect(h.runtime.get(session.id)?.run).toBe('exited')
  })

  it('waking a sleeping shell starts a fresh shell', async () => {
    const h = codeHarness()
    const wt = await addWorktree(h.store, 'sleep')
    const session = h.controller.createSession({ cwd: wt.path, worktreeId: wt.worktreeId, agent: 'shell' })
    h.controller.sleepSession(session.id)
    expect(h.runtime.get(session.id)?.sleeping).toBe(true)
    expect(h.controller.wakeSession(session.id)).toBe(true)
    expect(h.pty.starts.at(-1)).toMatchObject({ command: DEFAULT_SHELL, internalArgs: DEFAULT_ARGS })
  })

  it('restored shell sessions are left without a Claude session id', async () => {
    const h = codeHarness()
    const wt = await addWorktree(h.store, 'restored')
    const session = h.controller.createSession({ cwd: wt.path, worktreeId: wt.worktreeId, agent: 'shell' })
    h.controller.initializeRestoredSessions()
    expect(h.store.get().sessions.find((s) => s.id === session.id)?.claudeSessionId).toBeUndefined()
  })
})
