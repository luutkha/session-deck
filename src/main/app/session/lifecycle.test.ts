// The life of a running session (D04, D81): closing and reopening it, the terminal of a session and the launch
// of a Cursor session (its hooks are installed before the process starts).

import { describe, it, expect, vi, afterEach } from 'vitest'
import { rmSync } from 'node:fs'
import type { Id, Session } from '../../../shared/types'
import { cleanupTempDirs, mainMakeSession, mainTempDir, setupController } from './testHelpers'
import { CHAT_ID, cleanupAgentTempDirs, cursorTempDir, resetCursorCommand, setupCursor } from './testHelpers.agents'

afterEach(async () => {
  cleanupTempDirs()
  cleanupAgentTempDirs()
  resetCursorCommand()
})

  describe('closeSession / reopenSession', () => {
    function startedController(sessions: Session[]) {
      const setup = setupController(sessions)
      setup.controller.initializeRestoredSessions()
      return setup
    }

    it('closeSession kills the running process and stores closedAt', () => {
      const session = mainMakeSession({ id: 'close-kill', name: 'CloseKill', cwd: mainTempDir() })
      const { controller, pty, store, runtime } = startedController([session])
      controller.setActiveSession('close-kill')
      const killSpy = vi.spyOn(pty, 'kill')

      controller.closeSession('close-kill')

      expect(killSpy).toHaveBeenCalledWith('close-kill')
      expect(pty.isRunning('close-kill')).toBe(false)
      expect(store.get().sessions[0].closedAt).toEqual(expect.any(Number))
      const state = runtime.snapshot().find((s) => s.sessionId === 'close-kill')
      expect(state?.run).toBe('exited')
      expect(state?.exitCode).toBeNull()
    })

    it('closeSession keeps name, folder, group, status and claude conversation id', () => {
      const session = mainMakeSession({
        id: 'close-keep',
        name: 'Keep',
        cwd: mainTempDir(),
        groupId: 'g1',
        statusId: 'working'
      })
      const { controller, store } = startedController([session])

      controller.closeSession('close-keep')

      const closed = store.get().sessions[0]
      expect(closed.name).toBe('Keep')
      expect(closed.cwd).toBe(session.cwd)
      expect(closed.groupId).toBe('g1')
      expect(closed.statusId).toBe('working')
      expect(closed.claudeSessionId).toBe(session.claudeSessionId)
    })

    it('closeSession clears the active session and forgets attention', () => {
      const session = mainMakeSession({ id: 'close-active', name: 'Active', cwd: mainTempDir() })
      const { controller, attention } = startedController([session])
      controller.setActiveSession('close-active')
      const forgetSpy = vi.spyOn(attention, 'forget')

      controller.closeSession('close-active')

      expect(controller.getActiveSessionId()).toBeNull()
      expect(forgetSpy).toHaveBeenCalledWith('close-active')
    })

    it('closeSession does not change the active session when another session is active', () => {
      const a = mainMakeSession({ id: 'a', name: 'A', cwd: mainTempDir() })
      const b = mainMakeSession({ id: 'b', name: 'B', cwd: mainTempDir() })
      const { controller } = startedController([a, b])
      controller.setActiveSession('a')

      controller.closeSession('b')

      expect(controller.getActiveSessionId()).toBe('a')
    })

    it('closeSession does not call kill when the process is not running', () => {
      const session = mainMakeSession({ id: 'close-idle', name: 'Idle', cwd: mainTempDir() })
      const { controller, pty } = startedController([session])
      const killSpy = vi.spyOn(pty, 'kill')

      controller.closeSession('close-idle')

      expect(killSpy).not.toHaveBeenCalled()
    })

    it('closeSession throws for an unknown id and kills nothing', () => {
      const session = mainMakeSession({ id: 'known', name: 'Known', cwd: mainTempDir() })
      const { controller, pty } = startedController([session])
      controller.setActiveSession('known')
      const killSpy = vi.spyOn(pty, 'kill')

      expect(() => controller.closeSession('nope')).toThrow('Unknown session: nope')
      expect(killSpy).not.toHaveBeenCalled()
      expect(pty.isRunning('known')).toBe(true)
    })

    it('a process exit after close keeps the exit code null and does not fall back', () => {
      const session = mainMakeSession({ id: 'close-exit', name: 'CloseExit', cwd: mainTempDir() })
      const { controller, pty, runtime } = startedController([session])
      controller.setActiveSession('close-exit')
      controller.closeSession('close-exit')

      pty.fireData('close-exit', 'Error: No conversation found for session')
      pty.fireExit('close-exit', 1)

      const state = runtime.snapshot().find((s) => s.sessionId === 'close-exit')
      expect(state?.run).toBe('exited')
      expect(state?.exitCode).toBeNull()
      expect(pty.isRunning('close-exit')).toBe(false)
    })

    it('a closed session is not auto-started by setActiveSession', () => {
      const session = mainMakeSession({ id: 'closed-no-start', name: 'Closed', cwd: mainTempDir(), closedAt: 100 })
      const { controller, pty } = startedController([session])

      controller.setActiveSession('closed-no-start')

      expect(pty.isRunning('closed-no-start')).toBe(false)
      expect(pty.getLastStartOpts('closed-no-start')).toBeUndefined()
      expect(controller.getActiveSessionId()).toBeNull()
    })

    it('reopenSession clears closedAt and starts with --resume and the same conversation', () => {
      const session = mainMakeSession({ id: 'reopen-resume', name: 'Reopen', cwd: mainTempDir() })
      const { controller, pty, store, runtime } = startedController([session])
      controller.setActiveSession('reopen-resume')
      controller.closeSession('reopen-resume')

      controller.reopenSession('reopen-resume')

      expect(store.get().sessions[0].closedAt).toBeUndefined()
      const opts = pty.getLastStartOpts('reopen-resume')
      expect(opts?.internalArgs).toContain('--resume')
      expect(opts?.internalArgs).toContain(session.claudeSessionId)
      expect(opts?.internalArgs).not.toContain('--session-id')
      expect(pty.isRunning('reopen-resume')).toBe(true)
      expect(runtime.snapshot().find((s) => s.sessionId === 'reopen-resume')?.run).toBe('running')
    })

    it('reopenSession of a previously closed (never started this run) session starts it with --resume', () => {
      const session = mainMakeSession({ id: 'reopen-cold', name: 'Cold', cwd: mainTempDir(), closedAt: 100 })
      const { controller, pty } = startedController([session])

      controller.reopenSession('reopen-cold')

      const opts = pty.getLastStartOpts('reopen-cold')
      expect(opts?.internalArgs).toContain('--resume')
      expect(pty.isRunning('reopen-cold')).toBe(true)
    })

    it('reopenSession falls back to a fresh start when the conversation does not exist', () => {
      const session = mainMakeSession({ id: 'reopen-fallback', name: 'Fallback', cwd: mainTempDir(), closedAt: 100 })
      const { controller, pty } = startedController([session])
      controller.reopenSession('reopen-fallback')

      pty.fireData('reopen-fallback', 'Error: No conversation found for session')
      pty.fireExit('reopen-fallback', 1)

      const opts = pty.getLastStartOpts('reopen-fallback')
      expect(opts?.internalArgs).toContain('--session-id')
      expect(opts?.internalArgs).not.toContain('--resume')
    })

    it('reopenSession with a missing folder reopens the session, marks it exited and throws', () => {
      const cwd = mainTempDir()
      const session = mainMakeSession({ id: 'reopen-missing', name: 'Missing', cwd, closedAt: 100 })
      const { controller, pty, store, runtime } = startedController([session])
      rmSync(cwd, { recursive: true, force: true })

      expect(() => controller.reopenSession('reopen-missing')).toThrow(`Directory not found: ${cwd}`)

      expect(store.get().sessions[0].closedAt).toBeUndefined()
      expect(pty.isRunning('reopen-missing')).toBe(false)
      const state = runtime.snapshot().find((s) => s.sessionId === 'reopen-missing')
      expect(state?.run).toBe('exited')
      expect(state?.exitCode).toBeNull()
    })

    it('reopenSession with an unknown id throws', () => {
      const { controller } = startedController([])
      expect(() => controller.reopenSession('nope')).toThrow('Unknown session: nope')
    })

    it('reopenSession refuses while the old process is still stopping and keeps the session closed', () => {
      const session = mainMakeSession({ id: 'reopen-busy', name: 'Busy', cwd: mainTempDir() })
      const { controller, pty, store } = startedController([session])
      controller.setActiveSession('reopen-busy')
      const realIsRunning = pty.isRunning.bind(pty)
      controller.closeSession('reopen-busy')
      vi.spyOn(pty, 'isRunning').mockImplementation((id: Id) => (id === 'reopen-busy' ? true : realIsRunning(id)))

      expect(() => controller.reopenSession('reopen-busy')).toThrow('Session is still stopping: reopen-busy')
      expect(store.get().sessions[0].closedAt).toEqual(expect.any(Number))
    })

    it('removeSession on a closed session works and does not kill a process that is not running', () => {
      const session = mainMakeSession({ id: 'remove-closed', name: 'RemoveClosed', cwd: mainTempDir(), closedAt: 100 })
      const { controller, pty, store } = startedController([session])
      const killSpy = vi.spyOn(pty, 'kill')

      controller.removeSession('remove-closed')

      expect(killSpy).not.toHaveBeenCalled()
      expect(store.get().sessions).toHaveLength(0)
    })

    it('restartSession rejects a closed session', async () => {
      const session = mainMakeSession({ id: 'restart-closed', name: 'RestartClosed', cwd: mainTempDir(), closedAt: 100 })
      const { controller, pty } = startedController([session])

      await expect(controller.restartSession('restart-closed')).rejects.toThrow('Session is closed: restart-closed')
      expect(pty.isRunning('restart-closed')).toBe(false)
    })
  })

  describe('writeToPty / resizePty', () => {
    it('writeToPty for an unknown session is a no-op and records no input', () => {
      const { controller, pty, attention } = setupController()
      const noteSpy = vi.spyOn(attention, 'noteInput')
      const writeSpy = vi.spyOn(pty, 'write')

      expect(() => controller.writeToPty('ghost', 'ls\r')).not.toThrow()
      expect(noteSpy).not.toHaveBeenCalled()
      expect(writeSpy).not.toHaveBeenCalled()
    })

    it('writeToPty for a known but exited session does not throw and records the input for attention', () => {
      const session = mainMakeSession({ id: 'exited-write', name: 'Exited', cwd: mainTempDir() })
      const { controller, pty, attention } = setupController([session])
      controller.initializeRestoredSessions()
      const noteSpy = vi.spyOn(attention, 'noteInput')
      const writeSpy = vi.spyOn(pty, 'write')

      expect(() => controller.writeToPty('exited-write', 'hello')).not.toThrow()
      expect(noteSpy).toHaveBeenCalledWith('exited-write')
      expect(writeSpy).not.toHaveBeenCalled()
    })

    it('writeToPty forwards data to a running session', () => {
      const session = mainMakeSession({ id: 'running-write', name: 'Running', cwd: mainTempDir() })
      const { controller, pty } = setupController([session])
      controller.initializeRestoredSessions()
      controller.setActiveSession('running-write')

      controller.writeToPty('running-write', 'ls\r')

      expect(pty.getLastStartOpts('running-write')).toBeDefined()
      const writeSpy = vi.spyOn(pty, 'write')
      controller.writeToPty('running-write', 'pwd\r')
      expect(writeSpy).toHaveBeenCalledWith('running-write', 'pwd\r')
    })

    it('resizePty for an unknown or non-running session is a no-op', () => {
      const session = mainMakeSession({ id: 'idle-resize', name: 'Idle', cwd: mainTempDir() })
      const { controller, pty } = setupController([session])
      controller.initializeRestoredSessions()
      const resizeSpy = vi.spyOn(pty, 'resize')

      expect(() => controller.resizePty('ghost', 80, 24)).not.toThrow()
      expect(() => controller.resizePty('idle-resize', 80, 24)).not.toThrow()
      expect(resizeSpy).not.toHaveBeenCalled()
    })
  })

describe('cursor sessions: launch and lifecycle', () => {
  it('installs the Cursor hooks before the start and resumes with the known chat id', () => {
    const { controller, store, pty, attention } = setupCursor()
    const created = controller.createSession({ cwd: cursorTempDir(), agent: 'cursor' })
    expect(attention.prepareCursor).toHaveBeenCalled()
    expect(pty.getLastStartOpts(created.id)!.command).toBe('cursor-agent')
    expect(pty.getLastStartOpts(created.id)!.internalArgs).toEqual(['--yolo', '--trust'])

    controller.handleHookEvent({ sessionId: created.id, event: 'UserPromptSubmit', chatId: CHAT_ID })
    controller.sleepSession(created.id)
    controller.setActiveSession(created.id)

    expect(pty.getLastStartOpts(created.id)!.internalArgs).toEqual(['--yolo', '--trust', '--resume', CHAT_ID])
    expect(store.get().sessions.find((s) => s.id === created.id)!.claudeSessionId).toBeUndefined()
  })

  it('starts the session even when installing the hooks throws', () => {
    const { controller, pty } = setupCursor([], { prepareCursorThrows: true })
    const created = controller.createSession({ cwd: cursorTempDir(), agent: 'cursor' })
    expect(pty.getLastStartOpts(created.id)).toBeDefined()
  })

  it('never creates a Claude conversation id for a restored Cursor session', () => {
    const { controller, store } = setupCursor([{ id: 'c1', name: 'C', cwd: cursorTempDir(), groupId: null, statusId: 'todo', order: 0, createdAt: 1, claudeArgs: [], agent: 'cursor' }])
    controller.initializeRestoredSessions()
    expect(store.get().sessions[0].claudeSessionId).toBeUndefined()
  })

  it('refuses to fork a Cursor session with a clear message', async () => {
    const { controller } = setupCursor([{ id: 'c1', name: 'C', cwd: cursorTempDir(), groupId: null, statusId: 'todo', order: 0, createdAt: 1, claudeArgs: [], agent: 'cursor', cursorChatId: CHAT_ID }])
    await expect(controller.forkSession('c1')).rejects.toThrow('Forking a Cursor session is not supported yet')
  })
})
