// The session controller as a whole: creating a session, activating it, the resume fallback and the
// per-window on-screen map. The capabilities themselves have their own suites next to this file.

import { describe, it, expect, vi, afterEach } from 'vitest'
import { rmSync } from 'node:fs'
import { cleanupTempDirs, mainMakeSession, mainTempDir, setupController } from './testHelpers'

afterEach(async () => {
  cleanupTempDirs()
})

describe('sessionController', () => {
  it('removeSession clears the per-window on-screen entry of the removed session', () => {
    const { controller, activeSessions } = setupController()
    const session = controller.createSession({ cwd: mainTempDir() })
    activeSessions.set('main', session.id)
    activeSessions.set('code', session.id)

    controller.removeSession(session.id)

    expect(activeSessions.all()).toEqual([])
  })

  it('removeSession leaves other sessions on screen', () => {
    const { controller, activeSessions } = setupController()
    const one = controller.createSession({ cwd: mainTempDir() })
    const two = controller.createSession({ cwd: mainTempDir() })
    activeSessions.set('main', one.id)
    activeSessions.set('code', two.id)

    controller.removeSession(one.id)

    expect(activeSessions.get('main')).toBeNull()
    expect(activeSessions.get('code')).toBe(two.id)
  })

  it('removeSession frees the removed session replay state', () => {
    const { controller, pty } = setupController()
    const session = controller.createSession({ cwd: mainTempDir() })
    pty.fireData(session.id, 'last output')

    controller.removeSession(session.id)

    expect(pty.forgetCalls).toEqual([session.id])
    expect(pty.replay(session.id)).toEqual({ data: '', seq: 0 })
  })

  it('createSession uses --session-id for new sessions', () => {
    const { controller, pty } = setupController()
    const session = controller.createSession({ cwd: mainTempDir() })

    expect(session.claudeSessionId).toBeDefined()
    const opts = pty.getLastStartOpts(session.id)
    expect(opts?.internalArgs).toContain('--session-id')
    expect(opts?.internalArgs).toContain(session.claudeSessionId)
    expect(opts?.internalArgs).not.toContain('--resume')
  })

  it('createSession starts the session and marks it running', () => {
    const { controller, pty, runtime } = setupController()
    const session = controller.createSession({ cwd: mainTempDir() })

    expect(pty.isRunning(session.id)).toBe(true)
    const state = runtime.snapshot().find((s: { sessionId: string }) => s.sessionId === session.id)
    expect(state?.run).toBe('running')
  })

  it('createSession cleans up on start failure', () => {
    const { controller, pty } = setupController()
    const originalStart = pty.start.bind(pty)
    pty.start = vi.fn().mockImplementation(() => { throw new Error('spawn failed') })

    expect(() => controller.createSession({ cwd: mainTempDir() })).toThrow('spawn failed')
    pty.start = originalStart
  })

  it('restored session without claudeSessionId gets one and starts with --session-id on first activation', () => {
    const cwd = mainTempDir()
    const session = mainMakeSession({ id: 'restored-1', name: 'Restored', cwd, claudeSessionId: undefined })
    const { controller, pty, store } = setupController([session])

    controller.initializeRestoredSessions()
    controller.setActiveSession('restored-1')

    const updated = store.get().sessions.find((s) => s.id === 'restored-1')
    expect(updated?.claudeSessionId).toBeDefined()

    const opts = pty.getLastStartOpts('restored-1')
    expect(opts?.internalArgs).toContain('--session-id')
    expect(opts?.internalArgs).toContain(updated!.claudeSessionId!)
    expect(opts?.internalArgs).not.toContain('--resume')
  })

  it('restored session with claudeSessionId resumes on first activation', () => {
    const cwd = mainTempDir()
    const session = mainMakeSession({ id: 'restored-2', name: 'Restored', cwd })
    const { controller, pty } = setupController([session])

    controller.initializeRestoredSessions()
    controller.setActiveSession('restored-2')

    const opts = pty.getLastStartOpts('restored-2')
    expect(opts?.internalArgs).toContain('--resume')
    expect(opts?.internalArgs).toContain(session.claudeSessionId)
    expect(opts?.internalArgs).not.toContain('--session-id')
  })

  it('restartSession uses --resume for existing conversation', () => {
    const cwd = mainTempDir()
    const session = mainMakeSession({ id: 'restart-test', name: 'Restart', cwd })
    const { controller, pty } = setupController([session])

    controller.initializeRestoredSessions()
    controller.setActiveSession('restart-test')
    controller.restartSession('restart-test')

    const opts = pty.getLastStartOpts('restart-test')
    expect(opts?.internalArgs).toContain('--resume')
    expect(opts?.internalArgs).toContain(session.claudeSessionId)
  })

  it('fallback after fast failed resume restarts with --session-id', () => {
    const cwd = mainTempDir()
    const session = mainMakeSession({ id: 'fallback-test', name: 'Fallback', cwd })
    const { controller, pty, runtime } = setupController([session])

    controller.initializeRestoredSessions()
    controller.setActiveSession('fallback-test')

    pty.fireData('fallback-test', 'Error: No conversation found for session')
    pty.fireExit('fallback-test', 1)

    const opts = pty.getLastStartOpts('fallback-test')
    expect(opts?.internalArgs).toContain('--session-id')
    expect(opts?.internalArgs).not.toContain('--resume')
    expect(runtime.snapshot().find((s) => s.sessionId === 'fallback-test')?.run).toBe('running')
  })

  it('no fallback for slow resume exit', () => {
    const cwd = mainTempDir()
    const session = mainMakeSession({ id: 'slow-exit', name: 'Slow', cwd })
    const { controller, pty, runtime } = setupController([session])

    controller.initializeRestoredSessions()
    controller.setActiveSession('slow-exit')

    vi.useFakeTimers()
    vi.advanceTimersByTime(9000)
    pty.fireExit('slow-exit', 1)
    vi.useRealTimers()

    const opts = pty.getLastStartOpts('slow-exit')
    expect(opts?.internalArgs).toContain('--resume')
    expect(runtime.snapshot().find((s) => s.sessionId === 'slow-exit')?.run).toBe('exited')
  })

  it('no fallback for successful resume exit (code 0)', () => {
    const cwd = mainTempDir()
    const session = mainMakeSession({ id: 'success-exit', name: 'Success', cwd })
    const { controller, pty, runtime } = setupController([session])

    controller.initializeRestoredSessions()
    controller.setActiveSession('success-exit')

    pty.fireExit('success-exit', 0)

    const opts = pty.getLastStartOpts('success-exit')
    expect(opts?.internalArgs).toContain('--resume')
    expect(runtime.snapshot().find((s) => s.sessionId === 'success-exit')?.run).toBe('exited')
  })

  it('no fallback for non-matching error output', () => {
    const cwd = mainTempDir()
    const session = mainMakeSession({ id: 'other-error', name: 'OtherError', cwd })
    const { controller, pty, runtime } = setupController([session])

    controller.initializeRestoredSessions()
    controller.setActiveSession('other-error')

    pty.fireData('other-error', 'Some unrelated error message')
    pty.fireExit('other-error', 1)

    const opts = pty.getLastStartOpts('other-error')
    expect(opts?.internalArgs).toContain('--resume')
    expect(runtime.snapshot().find((s) => s.sessionId === 'other-error')?.run).toBe('exited')
  })

  it('never auto-starts at launch (only on setActiveSession)', () => {
    const cwd = mainTempDir()
    const session = mainMakeSession({ id: 'no-auto', name: 'NoAuto', cwd })
    const { controller, pty } = setupController([session])

    controller.initializeRestoredSessions()

    expect(pty.isRunning('no-auto')).toBe(false)
  })

  it('does not start session whose cwd no longer exists', () => {
    const cwd = mainTempDir()
    rmSync(cwd, { recursive: true, force: true })
    const session = mainMakeSession({ id: 'bad-cwd', name: 'BadCwd', cwd })
    const { controller, pty, runtime } = setupController([session])

    controller.initializeRestoredSessions()
    controller.setActiveSession('bad-cwd')

    expect(pty.isRunning('bad-cwd')).toBe(false)
    const state = runtime.snapshot().find((s) => s.sessionId === 'bad-cwd')
    expect(state?.run).toBe('exited')
    expect(state?.exitCode).toBeNull()
  })

  it('removed session cleanup clears startState', () => {
    const cwd = mainTempDir()
    const session = mainMakeSession({ id: 'remove-me', name: 'RemoveMe', cwd })
    const { controller, pty, store } = setupController([session])

    controller.initializeRestoredSessions()
    controller.setActiveSession('remove-me')
    controller.removeSession('remove-me')

    expect(store.get().sessions).toHaveLength(0)
    expect(pty.isRunning('remove-me')).toBe(false)
  })

  it('internalArgs include attention.claudeArgs before chosen args', () => {
    const { controller, pty } = setupController()
    const session = controller.createSession({ cwd: mainTempDir() })

    const opts = pty.getLastStartOpts(session.id)
    const settingsIdx = opts?.internalArgs.indexOf('--settings') ?? -1
    const sessionIdIdx = opts?.internalArgs.indexOf('--session-id') ?? -1
    expect(settingsIdx).toBeGreaterThan(-1)
    expect(sessionIdIdx).toBeGreaterThan(settingsIdx)
  })

  it('fallback happens at most once per start attempt', () => {
    const cwd = mainTempDir()
    const session = mainMakeSession({ id: 'fallback-once', name: 'FallbackOnce', cwd })
    const { controller, pty, runtime } = setupController([session])

    controller.initializeRestoredSessions()
    controller.setActiveSession('fallback-once')

    pty.fireData('fallback-once', 'Error: No conversation found for session')
    pty.fireExit('fallback-once', 1)

    const opts1 = pty.getLastStartOpts('fallback-once')
    expect(opts1?.internalArgs).toContain('--session-id')

    pty.fireData('fallback-once', 'Error: No conversation found for session')
    pty.fireExit('fallback-once', 1)

    const opts2 = pty.getLastStartOpts('fallback-once')
    expect(opts2?.internalArgs).toContain('--session-id')
    expect(runtime.snapshot().find((s) => s.sessionId === 'fallback-once')?.run).toBe('exited')
  })

})
