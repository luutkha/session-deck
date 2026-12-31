// The sleep of a session (D14, D50): putting it to sleep, waking it again and the resume in the background.
// The bell stays, so the user sees what finished while the session was away.

import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanupRuntimeTempDirs, quotaMakeSession, setupQuota, setupSleep, sleepMakeSession, sleepStateOf } from './testHelpers.runtime'

afterEach(async () => {
  cleanupRuntimeTempDirs()
})

describe('sessionController.sleepSession', () => {
  it('kills the process, suspends (not forgets) attention and marks the runtime sleeping', () => {
    const session = sleepMakeSession({ id: 's1' })
    const { controller, pty, runtime, attention } = setupSleep([session])
    controller.initializeRestoredSessions()
    controller.setActiveSession('s1')
    const suspendSpy = vi.spyOn(attention, 'suspend')
    const forgetSpy = vi.spyOn(attention, 'forget')

    controller.sleepSession('s1')

    expect(pty.killCount('s1')).toBe(1)
    expect(pty.isRunning('s1')).toBe(false)
    expect(suspendSpy).toHaveBeenCalledWith('s1')
    expect(forgetSpy).not.toHaveBeenCalled()
    const state = sleepStateOf(runtime, 's1')!
    expect(state.run).toBe('exited')
    expect(state.exitCode).toBeNull()
    expect(state.sleeping).toBe(true)
  })

  it('is a no-op for an unknown session', () => {
    const { controller, pty } = setupSleep([])
    expect(() => controller.sleepSession('ghost')).not.toThrow()
    expect(pty.killCount('ghost')).toBe(0)
  })

  it('is a no-op for a closed session', () => {
    const session = sleepMakeSession({ id: 'closed', closedAt: 5 })
    const { controller, pty, runtime } = setupSleep([session])

    controller.sleepSession('closed')

    expect(pty.killCount('closed')).toBe(0)
    expect(sleepStateOf(runtime, 'closed')?.sleeping).toBeUndefined()
  })

  it('is a no-op for a session that is not running', () => {
    const session = sleepMakeSession({ id: 'idle' })
    const { controller, pty, runtime } = setupSleep([session])
    controller.initializeRestoredSessions()

    controller.sleepSession('idle')

    expect(pty.killCount('idle')).toBe(0)
    expect(sleepStateOf(runtime, 'idle')).toBeUndefined()
  })

  it('never puts a sleeping session to sleep twice', () => {
    const session = sleepMakeSession({ id: 's1' })
    const { controller, pty } = setupSleep([session])
    controller.initializeRestoredSessions()
    controller.setActiveSession('s1')

    controller.sleepSession('s1')
    controller.sleepSession('s1')

    expect(pty.killCount('s1')).toBe(1)
  })

  it('does not treat the kill as a crash: an exit after sleep keeps the sleeping state and does not fall back', () => {
    const session = sleepMakeSession({ id: 's1' })
    const { controller, pty, runtime } = setupSleep([session])
    controller.initializeRestoredSessions()
    controller.setActiveSession('s1')

    controller.sleepSession('s1')
    const startsBefore = pty.getLastStartOpts('s1')
    pty.fireExit('s1', 1)

    const state = sleepStateOf(runtime, 's1')!
    expect(state.sleeping).toBe(true)
    expect(state.run).toBe('exited')
    expect(state.exitCode).toBeNull()
    expect(pty.getLastStartOpts('s1')).toBe(startsBefore)
  })

  it('activating a sleeping session resumes the SAME conversation with --resume and clears sleeping', () => {
    const session = sleepMakeSession({ id: 's1', claudeSessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' })
    const { controller, pty, runtime } = setupSleep([session])
    controller.initializeRestoredSessions()
    controller.setActiveSession('s1')
    controller.sleepSession('s1')

    controller.setActiveSession('s1')

    const opts = pty.getLastStartOpts('s1')!
    expect(opts.internalArgs).toContain('--resume')
    expect(opts.internalArgs).toContain(session.claudeSessionId)
    expect(opts.internalArgs).not.toContain('--session-id')
    const state = sleepStateOf(runtime, 's1')!
    expect(state.run).toBe('running')
    expect(state).not.toHaveProperty('sleeping')
  })

  it('reopenSession clears sleeping', () => {
    const session = sleepMakeSession({ id: 's1' })
    const { controller, runtime } = setupSleep([session])
    controller.initializeRestoredSessions()
    controller.setActiveSession('s1')
    controller.sleepSession('s1')

    controller.reopenSession('s1')

    const state = sleepStateOf(runtime, 's1')!
    expect(state.run).toBe('running')
    expect(state).not.toHaveProperty('sleeping')
  })

  it('restartSession clears sleeping', async () => {
    const session = sleepMakeSession({ id: 's1' })
    const { controller, runtime } = setupSleep([session])
    controller.initializeRestoredSessions()
    controller.setActiveSession('s1')
    controller.sleepSession('s1')

    await controller.restartSession('s1')

    const state = sleepStateOf(runtime, 's1')!
    expect(state.run).toBe('running')
    expect(state).not.toHaveProperty('sleeping')
  })

  it('closing a sleeping session clears sleeping and closes it as before', () => {
    const session = sleepMakeSession({ id: 's1' })
    const { controller, store, runtime } = setupSleep([session])
    controller.initializeRestoredSessions()
    controller.setActiveSession('s1')
    controller.sleepSession('s1')

    controller.closeSession('s1')

    expect(store.get().sessions[0].closedAt).toEqual(expect.any(Number))
    const state = sleepStateOf(runtime, 's1')!
    expect(state).not.toHaveProperty('sleeping')
  })

  it('removing a sleeping session works as before', () => {
    const session = sleepMakeSession({ id: 's1' })
    const { controller, store, runtime } = setupSleep([session])
    controller.initializeRestoredSessions()
    controller.setActiveSession('s1')
    controller.sleepSession('s1')

    controller.removeSession('s1')

    expect(store.get().sessions).toHaveLength(0)
    expect(runtime.get('s1')).toBeUndefined()
  })
})

describe('sessionController.resumeInBackground (D50)', () => {
  it('starts a stopped session with --resume without changing the active session', () => {
    const { controller, pty, runtime } = setupSleep([sleepMakeSession({ id: 'a' }), sleepMakeSession({ id: 'b' })])
    controller.setActiveSession('b')
    expect(controller.resumeInBackground('a')).toBe(true)
    expect(pty.isRunning('a')).toBe(true)
    expect(pty.getLastStartOpts('a')?.internalArgs).toContain('--resume')
    expect(sleepStateOf(runtime, 'a')?.run).toBe('running')
    expect(controller.getActiveSessionId()).toBe('b')
  })

  it('refuses unknown, closed and already running sessions', () => {
    const { controller, pty } = setupSleep([sleepMakeSession({ id: 'a' }), sleepMakeSession({ id: 'closed', closedAt: 5 })])
    expect(controller.resumeInBackground('nope')).toBe(false)
    expect(controller.resumeInBackground('closed')).toBe(false)
    expect(pty.isRunning('closed')).toBe(false)
    controller.resumeInBackground('a')
    expect(controller.resumeInBackground('a')).toBe(false)
  })

  it('does not start a second process when the user opens the session right after', () => {
    const { controller, pty } = setupSleep([sleepMakeSession({ id: 'a' })])
    controller.resumeInBackground('a')
    const first = pty.getLastStartOpts('a')
    controller.setActiveSession('a')
    expect(pty.getLastStartOpts('a')).toBe(first)
  })
})

describe('sessionController.wakeSession', () => {
  it('resumes a sleeping session and returns true, without changing the active session', () => {
    const { controller, fake, runtime } = setupQuota([quotaMakeSession({ id: 's1' }), quotaMakeSession({ id: 's2' })])
    controller.initializeRestoredSessions()
    controller.setActiveSession('s2')
    fake.setRunning('s1')
    runtime.markRunning('s1')
    controller.sleepSession('s1')
    expect(runtime.get('s1')?.sleeping).toBe(true)

    expect(controller.wakeSession('s1')).toBe(true)

    const last = fake.starts[fake.starts.length - 1]
    expect(last.sessionId).toBe('s1')
    expect(last.claudeArgs.join(' ') + last.internalArgs.join(' ')).toContain('--resume')
    expect(runtime.get('s1')?.run).toBe('running')
    expect(runtime.get('s1')?.sleeping).toBeUndefined()
    expect(controller.getActiveSessionId()).toBe('s2')
  })

  it('returns false for a session that is not sleeping', () => {
    const { controller, fake, runtime } = setupQuota([quotaMakeSession({ id: 's1' })])
    fake.setRunning('s1')
    runtime.markRunning('s1')
    expect(controller.wakeSession('s1')).toBe(false)
    expect(fake.starts).toHaveLength(0)
  })

  it('returns false for an unknown session', () => {
    const { controller } = setupQuota([])
    expect(controller.wakeSession('missing')).toBe(false)
  })

  it('returns false for a closed session even if it was asleep', () => {
    const { controller, fake, runtime } = setupQuota([quotaMakeSession({ id: 's1', closedAt: 5 })])
    runtime.markSleeping('s1')
    expect(controller.wakeSession('s1')).toBe(false)
    expect(fake.starts).toHaveLength(0)
  })

  it('returns false and leaves the session exited when the process cannot start', () => {
    const { controller, fake, runtime } = setupQuota([quotaMakeSession({ id: 's1' })])
    fake.setRunning('s1')
    runtime.markRunning('s1')
    controller.sleepSession('s1')
    fake.failNextStart = true
    expect(controller.wakeSession('s1')).toBe(false)
    expect(runtime.get('s1')?.run).toBe('exited')
  })
})
