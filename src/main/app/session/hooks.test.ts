// The hook events of a session (D81): the activity of the turn, the auto status that follows it and the Cursor
// chat id with its last reply.

import { describe, it, expect, afterEach } from 'vitest'
import type { RuntimeState } from '../../../shared/types'
import { cleanupTempDirs, hookSession, setupHooks } from './testHelpers'
import { CHAT_ID, cleanupAgentTempDirs, cursorTempDir, resetCursorCommand, setupCursor } from './testHelpers.agents'

afterEach(async () => {
  cleanupTempDirs()
  cleanupAgentTempDirs()
  resetCursorCommand()
})

describe('sessionController.handleHookEvent', () => {
  it('UserPromptSubmit sets working and moves the session to the working status', () => {
    const { controller, store, stateOf } = setupHooks([hookSession({ id: 's1' })])

    controller.handleHookEvent({ sessionId: 's1', event: 'UserPromptSubmit' })

    expect(stateOf('s1')?.activity).toBe('working')
    expect(store.get().sessions[0].statusId).toBe('working')
  })

  it('Notification sets needs-input with the message and moves to the waiting status', () => {
    const { controller, store, stateOf } = setupHooks([hookSession({ id: 's1', statusId: 'working' })])

    controller.handleHookEvent({ sessionId: 's1', event: 'Notification', message: 'Allow rm?' })

    expect(stateOf('s1')?.activity).toBe('needs-input')
    expect(stateOf('s1')?.activityMessage).toBe('Allow rm?')
    expect(store.get().sessions[0].statusId).toBe('waiting')
  })

  it('Stop sets finished and moves to the review status', () => {
    const { controller, store, stateOf } = setupHooks([hookSession({ id: 's1', statusId: 'working' })])

    controller.handleHookEvent({ sessionId: 's1', event: 'Stop' })

    expect(stateOf('s1')?.activity).toBe('finished')
    expect(store.get().sessions[0].statusId).toBe('review')
  })

  it('a repeated event with the same activity does not move a session the user re-placed', () => {
    const { controller, store } = setupHooks([hookSession({ id: 's1', statusId: 'working' })])
    controller.handleHookEvent({ sessionId: 's1', event: 'Stop' })
    // The user moves the session back to Working while it is finished.
    store.setSessionStatus('s1', 'working')

    controller.handleHookEvent({ sessionId: 's1', event: 'Stop' })

    expect(store.get().sessions[0].statusId).toBe('working')
  })

  it('a Notification that repeats needs-input keeps the status even with a new message', () => {
    const { controller, store, stateOf } = setupHooks([hookSession({ id: 's1' })])
    controller.handleHookEvent({ sessionId: 's1', event: 'Notification', message: 'one' })
    store.setSessionStatus('s1', 'todo')

    controller.handleHookEvent({ sessionId: 's1', event: 'Notification', message: 'two' })

    expect(stateOf('s1')?.activityMessage).toBe('two')
    expect(store.get().sessions[0].statusId).toBe('todo')
  })

  it('events for an unknown session are ignored', () => {
    const { controller, runtime } = setupHooks([hookSession({ id: 's1' })])
    controller.handleHookEvent({ sessionId: 'ghost', event: 'Stop' })
    expect(runtime.get('ghost')).toBeUndefined()
  })

  it('emits the runtime change to subscribers (the renderer path)', () => {
    const { controller, runtime } = setupHooks([hookSession({ id: 's1' })])
    const emitted: RuntimeState[] = []
    runtime.subscribe((s) => emitted.push(s))

    controller.handleHookEvent({ sessionId: 's1', event: 'UserPromptSubmit' })

    expect(emitted.at(-1)?.activity).toBe('working')
  })

  it('a closed session keeps its activity but is not moved', () => {
    const { controller, store, stateOf } = setupHooks([hookSession({ id: 's1', closedAt: 5 })])

    controller.handleHookEvent({ sessionId: 's1', event: 'UserPromptSubmit' })

    expect(stateOf('s1')?.activity).toBe('working')
    expect(store.get().sessions[0].statusId).toBe('todo')
  })

  it('a prompt (typed here or sent from Remote Control) clears the pending attention', () => {
    const { controller, attention } = setupHooks([hookSession({ id: 's1' })])

    controller.handleHookEvent({ sessionId: 's1', event: 'UserPromptSubmit' })

    expect(attention.clear).toHaveBeenCalledWith('s1')
  })
})

describe('cursor sessions: hook events', () => {
  it('stores a new chat id and does not store an invalid one', () => {
    const { controller, store } = setupCursor([{ id: 'c1', name: 'C', cwd: cursorTempDir(), groupId: null, statusId: 'todo', order: 0, createdAt: 1, claudeArgs: [], agent: 'cursor' }])

    controller.handleHookEvent({ sessionId: 'c1', event: 'UserPromptSubmit', chatId: CHAT_ID })
    expect(store.get().sessions[0].cursorChatId).toBe(CHAT_ID)

    controller.handleHookEvent({ sessionId: 'c1', event: 'UserPromptSubmit', chatId: 'not a chat id!' })
    expect(store.get().sessions[0].cursorChatId).toBe(CHAT_ID)
  })

  it('keeps a CursorAnswer in memory and does not touch activity, status or attention', () => {
    const { controller, store, stateOf, attention } = setupCursor([{ id: 'c1', name: 'C', cwd: cursorTempDir(), groupId: null, statusId: 'todo', order: 0, createdAt: 1, claudeArgs: [], agent: 'cursor' }])

    controller.handleHookEvent({ sessionId: 'c1', event: 'CursorAnswer', chatId: CHAT_ID, answer: 'All 42 tests passed.' })

    expect(controller.lastCursorAnswer('c1')).toBe('All 42 tests passed.')
    expect(stateOf('c1')).toBeUndefined()
    expect(store.get().sessions[0].statusId).toBe('todo')
    expect(attention.clear).not.toHaveBeenCalled()
    expect(store.get().sessions[0].cursorChatId).toBe(CHAT_ID)
  })

  it('keeps the latest reply, and forgets it when the session is removed or closed', () => {
    const first = setupCursor([{ id: 'c1', name: 'C', cwd: cursorTempDir(), groupId: null, statusId: 'todo', order: 0, createdAt: 1, claudeArgs: [], agent: 'cursor' }])
    first.controller.handleHookEvent({ sessionId: 'c1', event: 'CursorAnswer', answer: 'one' })
    first.controller.handleHookEvent({ sessionId: 'c1', event: 'CursorAnswer', answer: 'two' })
    expect(first.controller.lastCursorAnswer('c1')).toBe('two')
    first.controller.removeSession('c1')
    expect(first.controller.lastCursorAnswer('c1')).toBeNull()

    const second = setupCursor([{ id: 'c2', name: 'C', cwd: cursorTempDir(), groupId: null, statusId: 'todo', order: 0, createdAt: 1, claudeArgs: [], agent: 'cursor' }])
    second.controller.handleHookEvent({ sessionId: 'c2', event: 'CursorAnswer', answer: 'bye' })
    second.controller.closeSession('c2')
    expect(second.controller.lastCursorAnswer('c2')).toBeNull()
  })

  it('still records activity for a Cursor prompt and Stop', () => {
    const { controller, stateOf } = setupCursor([{ id: 'c1', name: 'C', cwd: cursorTempDir(), groupId: null, statusId: 'todo', order: 0, createdAt: 1, claudeArgs: [], agent: 'cursor' }])

    controller.handleHookEvent({ sessionId: 'c1', event: 'UserPromptSubmit', chatId: CHAT_ID })
    expect(stateOf('c1')?.activity).toBe('working')
    controller.handleHookEvent({ sessionId: 'c1', event: 'Stop', chatId: CHAT_ID })
    expect(stateOf('c1')?.activity).toBe('finished')
  })
})
