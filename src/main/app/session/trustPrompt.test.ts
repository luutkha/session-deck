// Claude's folder-trust menu (W6, D101) and the "--add-dir" question of an Office session (D122): the answers
// are typed one key at a time, and only for a session this process may answer.

import { describe, it, expect, vi, afterEach } from 'vitest'
import { DEFAULT_APP_SETTINGS, type Id } from '../../../shared/types'
import { cleanupTempDirs, mainMakeSession, mainTempDir, setupController } from './testHelpers'

afterEach(async () => {
  cleanupTempDirs()
})

  describe('trust prompt auto-answer (W6)', () => {
    const MENU = 'Do you trust the files in this folder?\r\n  Yes, I trust this folder\r\n  No, exit\r\n'

    /** Default settings with the auto-status refs pointed at this test store's statuses, plus the trust flag. */
    function trustSettings(enabled: boolean) {
      return {
        ...DEFAULT_APP_SETTINGS,
        autoStatus: { ...DEFAULT_APP_SETTINGS.autoStatus, working: 'working' as Id, needsInput: null, finished: null },
        code: { ...DEFAULT_APP_SETTINGS.code, autoTrustWorktrees: enabled }
      }
    }

    function codeSessionSetup(enabled: boolean) {
      const worktreePath = mainTempDir()
      const worktree = {
        id: 'wt-1',
        repoId: 'repo-1',
        name: 'trust-wt',
        branch: 'trust-wt',
        path: worktreePath,
        baseBranch: 'main',
        baseCommit: '0'.repeat(40),
        createdAt: 1,
        collapsed: false
      }
      const repo = { id: 'repo-1', name: 'repo', path: worktreePath, createdAt: 1, collapsed: false }
      const setup = setupController([], { repos: [repo], worktrees: [worktree], settings: trustSettings(enabled) })
      const session = setup.controller.createSession({ cwd: worktreePath, worktreeId: worktree.id })
      return { ...setup, session }
    }

    it('types Down, then Enter separately, into a fresh Claude worktree session when the setting is on', () => {
      vi.useFakeTimers()
      try {
        const { pty, session } = codeSessionSetup(true)
        pty.fireData(session.id, MENU)
        expect(pty.writesOf(session.id)).toEqual([])
        vi.advanceTimersByTime(1000)
        expect(pty.writesOf(session.id)).toEqual(['\x1b[B', '\r'])
      } finally {
        vi.useRealTimers()
      }
    })

    it('answers only once per process', () => {
      vi.useFakeTimers()
      try {
        const { pty, session } = codeSessionSetup(true)
        pty.fireData(session.id, MENU)
        pty.fireData(session.id, MENU)
        vi.advanceTimersByTime(2000)
        expect(pty.writesOf(session.id)).toEqual(['\x1b[B', '\r'])
      } finally {
        vi.useRealTimers()
      }
    })

    it('always answers the Jarvis session (D53), even with the setting off', () => {
      vi.useFakeTimers()
      try {
        const { controller, pty } = setupController([], { settings: trustSettings(false) })
        const session = controller.createSession({ cwd: mainTempDir(), role: 'jarvis' })
        pty.fireData(session.id, MENU)
        vi.advanceTimersByTime(1000)
        expect(pty.writesOf(session.id)).toEqual(['\x1b[B', '\r'])
      } finally {
        vi.useRealTimers()
      }
    })

    it('does nothing while the setting is off (default)', () => {
      const { pty, session } = codeSessionSetup(false)
      pty.fireData(session.id, MENU)
      expect(pty.writesOf(session.id)).toEqual([])
    })

    it('never answers an Ops session', () => {
      const { controller, pty } = setupController([], { settings: trustSettings(true) })
      const session = controller.createSession({ cwd: mainTempDir() })
      pty.fireData(session.id, MENU)
      expect(pty.writesOf(session.id)).toEqual([])
    })

    it('answers an Office session that is RESUMED (D101: its folder may never have been trusted)', () => {
      vi.useFakeTimers()
      try {
        const session = mainMakeSession({ id: 'office-lead', name: 'Tech Lead', cwd: mainTempDir(), officeRole: 'techlead' })
        const { controller, pty } = setupController([session], { settings: trustSettings(false) })
        controller.initializeRestoredSessions()
        controller.setActiveSession('office-lead')
        expect(pty.getLastStartOpts('office-lead')?.internalArgs).toContain('--resume')
        pty.fireData('office-lead', MENU)
        vi.advanceTimersByTime(1000)
        expect(pty.writesOf('office-lead')).toEqual(['\x1b[B', '\r'])
      } finally {
        vi.useRealTimers()
      }
    })

    // D122: Claude Code 2.1.337 asks for every --add-dir folder it has not worked in; Office passes its repos that way.
    const ADD_DIR =
      'Adding a new directory:\r\nC:\\repo\r\nThis session hasn\'t worked here before.\r\n❯ No, start without it\r\n  Yes, add it\r\n'

    it('accepts each new --add-dir folder of an Office session (trust first, then every folder question)', () => {
      vi.useFakeTimers()
      try {
        const session = mainMakeSession({ id: 'office-pm', name: 'Project Manager', cwd: mainTempDir(), officeRole: 'pm' })
        const { controller, pty } = setupController([session], { settings: trustSettings(false) })
        controller.initializeRestoredSessions()
        controller.setActiveSession('office-pm')
        pty.fireData('office-pm', MENU)
        vi.advanceTimersByTime(1000)
        pty.fireData('office-pm', ADD_DIR)
        vi.advanceTimersByTime(1000)
        // A second repo asks again with fresh output; the first question's text is never answered twice.
        pty.fireData('office-pm', ADD_DIR)
        vi.advanceTimersByTime(1000)
        expect(pty.writesOf('office-pm')).toEqual(['\x1b[B', '\r', '\x1b[B', '\r', '\x1b[B', '\r'])
      } finally {
        vi.useRealTimers()
      }
    })

    it('never answers the --add-dir question of a plain session', () => {
      vi.useFakeTimers()
      try {
        const { pty, session } = codeSessionSetup(true)
        pty.fireData(session.id, ADD_DIR)
        vi.advanceTimersByTime(1000)
        expect(pty.writesOf(session.id)).toEqual([])
      } finally {
        vi.useRealTimers()
      }
    })

    it('still never answers a resumed plain session', () => {
      vi.useFakeTimers()
      try {
        const session = mainMakeSession({ id: 'plain-resume', name: 'Plain', cwd: mainTempDir() })
        const { controller, pty } = setupController([session], { settings: trustSettings(true) })
        controller.initializeRestoredSessions()
        controller.setActiveSession('plain-resume')
        pty.fireData('plain-resume', MENU)
        vi.advanceTimersByTime(1000)
        expect(pty.writesOf('plain-resume')).toEqual([])
      } finally {
        vi.useRealTimers()
      }
    })
  })
