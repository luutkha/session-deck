// The model of a session (D79, D81): which model id an agent accepts, and what a model change does to a running
// conversation (it is put to sleep and woken on the new model).

import { describe, it, expect, afterEach } from 'vitest'
import { CHAT_ID, cleanupAgentTempDirs, cursorTempDir, OC_ID, ocTempDir, resetCursorCommand, setupCursor, setupOpencode } from './testHelpers.agents'

afterEach(async () => {
  cleanupAgentTempDirs()
  resetCursorCommand()
})

describe('opencode sessions: setOpencodeModel (D79)', () => {
  const NEW_MODEL = 'opencode/deepseek-v4.1-flash-free'

  it('restarts a running conversation on the new model and resumes it with -s', () => {
    const { controller, store, pty, stateOf } = setupOpencode()
    const created = controller.createSession({ cwd: ocTempDir(), agent: 'opencode', model: 'p/old' })
    controller.handleHookEvent({ sessionId: created.id, event: 'AgentSession', message: OC_ID })

    expect(controller.setOpencodeModel(created.id, NEW_MODEL)).toBe('restarted')

    const stored = store.get().sessions.find((s) => s.id === created.id)!
    expect(stored.model).toBe(NEW_MODEL)
    const opts = pty.getLastStartOpts(created.id)!
    expect(opts.internalArgs).toEqual(['--standalone', '-s', OC_ID])
    expect(JSON.parse(opts.env.OPENCODE_CONFIG_CONTENT).model).toBe(NEW_MODEL)
    expect(stateOf(created.id)?.sleeping).not.toBe(true)
    expect(stateOf(created.id)?.run).toBe('running')
  })

  it('only stores the model for a session with no conversation id (a restart would lose the conversation)', () => {
    const { controller, store, pty, stateOf } = setupOpencode()
    const created = controller.createSession({ cwd: ocTempDir(), agent: 'opencode', model: 'p/old' })
    const before = pty.getLastStartOpts(created.id)

    expect(controller.setOpencodeModel(created.id, NEW_MODEL)).toBe('next-start')

    expect(store.get().sessions.find((s) => s.id === created.id)!.model).toBe(NEW_MODEL)
    expect(pty.getLastStartOpts(created.id)).toBe(before)
    expect(stateOf(created.id)?.sleeping).not.toBe(true)
  })

  it('only stores the model for a sleeping session, which starts on it when woken', () => {
    const { controller, store, pty } = setupOpencode()
    const created = controller.createSession({ cwd: ocTempDir(), agent: 'opencode', model: 'p/old' })
    controller.handleHookEvent({ sessionId: created.id, event: 'AgentSession', message: OC_ID })
    controller.sleepSession(created.id)

    expect(controller.setOpencodeModel(created.id, NEW_MODEL)).toBe('next-start')
    expect(store.get().sessions.find((s) => s.id === created.id)!.model).toBe(NEW_MODEL)

    controller.setActiveSession(created.id)
    const opts = pty.getLastStartOpts(created.id)!
    expect(opts.internalArgs).toEqual(['--standalone', '-s', OC_ID])
    expect(JSON.parse(opts.env.OPENCODE_CONFIG_CONTENT).model).toBe(NEW_MODEL)
  })

  it('only stores the model for a stopped or closed session', () => {
    const { controller, store, pty } = setupOpencode()
    const stopped = controller.createSession({ cwd: ocTempDir(), agent: 'opencode', model: 'p/old' })
    pty.fireExit(stopped.id, 0)
    expect(controller.setOpencodeModel(stopped.id, NEW_MODEL)).toBe('next-start')

    const closed = controller.createSession({ cwd: ocTempDir(), agent: 'opencode', model: 'p/old' })
    controller.closeSession(closed.id)
    expect(controller.setOpencodeModel(closed.id, NEW_MODEL)).toBe('next-start')

    expect(store.get().sessions.find((s) => s.id === closed.id)!.model).toBe(NEW_MODEL)
  })

  it('clears the model with undefined (OpenCode default) and does not restart for the same value', () => {
    const { controller, store, pty } = setupOpencode()
    const created = controller.createSession({ cwd: ocTempDir(), agent: 'opencode', model: 'p/old' })
    controller.handleHookEvent({ sessionId: created.id, event: 'AgentSession', message: OC_ID })

    const before = pty.getLastStartOpts(created.id)
    expect(controller.setOpencodeModel(created.id, 'p/old')).toBe('next-start')
    expect(pty.getLastStartOpts(created.id)).toBe(before)

    expect(controller.setOpencodeModel(created.id, undefined)).toBe('restarted')
    expect(store.get().sessions.find((s) => s.id === created.id)!.model).toBeUndefined()
    expect('model' in JSON.parse(pty.getLastStartOpts(created.id)!.env.OPENCODE_CONFIG_CONTENT)).toBe(false)
  })

  it('refuses Claude and shell sessions and validates the model id', () => {
    const { controller, store } = setupOpencode()
    const claude = controller.createSession({ cwd: ocTempDir() })
    const shell = controller.createSession({ cwd: ocTempDir(), agent: 'shell' })
    const opencode = controller.createSession({ cwd: ocTempDir(), agent: 'opencode' })

    expect(() => controller.setOpencodeModel(claude.id, NEW_MODEL)).toThrow('is a Claude session')
    expect(() => controller.setOpencodeModel(shell.id, NEW_MODEL)).toThrow('shell session')
    expect(() => controller.setOpencodeModel('nope', NEW_MODEL)).toThrow('Unknown session')
    expect(() => controller.setOpencodeModel(opencode.id, '-rf')).toThrow('looks like a command flag')
    expect(() => controller.setOpencodeModel(opencode.id, 'provider model')).toThrow('is not a model id')
    expect(() => controller.setOpencodeModel(opencode.id, `p/${'x'.repeat(99)}`)).toThrow('too long')
    expect(() => controller.setOpencodeModel(opencode.id, 'p/m@latest')).toThrow('is not a model id')
    expect(store.get().sessions.find((s) => s.id === opencode.id)!.model).toBeUndefined()
  })
})

describe('cursor sessions: setOpencodeModel (D81)', () => {
  const NEW_MODEL = 'sonnet-4-thinking'

  it('restarts a running conversation that has a chat id on the new model (--resume + --model)', () => {
    const { controller, store, pty, stateOf } = setupCursor()
    const created = controller.createSession({ cwd: cursorTempDir(), agent: 'cursor', model: 'gpt-5' })
    controller.handleHookEvent({ sessionId: created.id, event: 'UserPromptSubmit', chatId: CHAT_ID })

    expect(controller.setOpencodeModel(created.id, NEW_MODEL)).toBe('restarted')

    expect(store.get().sessions.find((s) => s.id === created.id)!.model).toBe(NEW_MODEL)
    expect(pty.getLastStartOpts(created.id)!.internalArgs).toEqual([
      '--yolo',
      '--trust',
      '--model',
      NEW_MODEL,
      '--resume',
      CHAT_ID
    ])
    expect(stateOf(created.id)?.sleeping).not.toBe(true)
    expect(stateOf(created.id)?.run).toBe('running')
  })

  it('only stores the model for a running session with no chat id yet; the next start uses it', () => {
    const { controller, store, pty, stateOf } = setupCursor()
    const created = controller.createSession({ cwd: cursorTempDir(), agent: 'cursor', model: 'gpt-5' })
    const before = pty.getLastStartOpts(created.id)

    expect(controller.setOpencodeModel(created.id, NEW_MODEL)).toBe('next-start')

    expect(store.get().sessions.find((s) => s.id === created.id)!.model).toBe(NEW_MODEL)
    expect(pty.getLastStartOpts(created.id)).toBe(before)
    expect(stateOf(created.id)?.sleeping).not.toBe(true)

    controller.sleepSession(created.id)
    controller.setActiveSession(created.id)
    expect(pty.getLastStartOpts(created.id)!.internalArgs).toEqual(['--yolo', '--trust', '--model', NEW_MODEL])
  })

  it('clears the model with undefined, keeps the chat, and does not restart for the same value', () => {
    const { controller, store, pty } = setupCursor()
    const created = controller.createSession({ cwd: cursorTempDir(), agent: 'cursor', model: 'gpt-5' })
    controller.handleHookEvent({ sessionId: created.id, event: 'UserPromptSubmit', chatId: CHAT_ID })

    const before = pty.getLastStartOpts(created.id)
    expect(controller.setOpencodeModel(created.id, 'gpt-5')).toBe('next-start')
    expect(pty.getLastStartOpts(created.id)).toBe(before)

    expect(controller.setOpencodeModel(created.id, undefined)).toBe('restarted')
    expect(store.get().sessions.find((s) => s.id === created.id)!.model).toBeUndefined()
    expect(pty.getLastStartOpts(created.id)!.internalArgs).toEqual(['--yolo', '--trust', '--resume', CHAT_ID])
  })

  it('rejects a bad Cursor model name and accepts what only the Cursor rule allows', () => {
    const { controller, store } = setupCursor()
    const created = controller.createSession({ cwd: cursorTempDir(), agent: 'cursor', model: 'gpt-5' })

    expect(() => controller.setOpencodeModel(created.id, 'gpt 5')).toThrow(
      '"gpt 5" is not a Cursor model name: use letters, digits and . _ : / @ - only, like gpt-5 or sonnet-4-thinking.'
    )
    expect(() => controller.setOpencodeModel(created.id, 'provider model')).toThrow('is not a Cursor model name')
    expect(() => controller.setOpencodeModel(created.id, `g${'x'.repeat(100)}`)).toThrow('is not a Cursor model name')
    expect(store.get().sessions.find((s) => s.id === created.id)!.model).toBe('gpt-5')

    // '@' is refused by the OpenCode rule and allowed by Cursor's: this session used the Cursor rule.
    expect(controller.setOpencodeModel(created.id, 'gpt-5@latest')).toBe('next-start')
    expect(store.get().sessions.find((s) => s.id === created.id)!.model).toBe('gpt-5@latest')
  })
})
