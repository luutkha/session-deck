// The Jarvis tools that change the life of a session (D53/D79/D88): the model of a session, the fork and the move
// into Code mode.
import { describe, expect, it } from 'vitest'
import { lifecycleTools } from './lifecycleTools'
import { running, session, setupWith } from './testHelpers'

const setup = setupWith(lifecycleTools)

describe('Jarvis set_session_model (D79)', () => {
  const MODEL = 'opencode/deepseek-v4.1-flash-free'

  it('changes the model of a running OpenCode session and undoes it with the old model', async () => {
    const { call, controller } = setup(
      [session('o', 'Open', { agent: 'opencode', model: 'p/old' })],
      [running('o')]
    )
    expect(await call('set_session_model', { session: 'open', model: MODEL })).toBe(
      `"Open" now runs ${MODEL}; its conversation was restarted on it.`
    )
    expect(controller.setOpencodeModel).toHaveBeenCalledWith('o', MODEL)
    expect(await call('undo_last_action')).toContain('Undone: change the model of "Open"')
    expect(controller.setOpencodeModel).toHaveBeenLastCalledWith('o', 'p/old')
  })

  it('says when the new model only applies at the next start (sleeping, stopped, closed or no conversation)', async () => {
    const t = setup([session('o', 'Open', { agent: 'opencode', closedAt: 3 })])
    t.controller.setOpencodeModel.mockReturnValueOnce('next-start')
    expect(await t.call('set_session_model', { session: 'open', model: MODEL })).toContain('it starts on it the next time')
  })

  it('reports a session that was not restarted (model stored, asleep)', async () => {
    const t = setup([session('o', 'Open', { agent: 'opencode' })], [running('o')])
    t.controller.setOpencodeModel.mockReturnValueOnce('restart-failed')
    const text = await t.call('set_session_model', { session: 'open', model: MODEL })
    expect(text).toContain(`now uses ${MODEL}`)
    expect(text).toContain('could not be started again')
    expect(text).toContain('wake_session')
  })

  it('refuses Claude and shell sessions with a clear message and changes nothing', async () => {
    const { call, controller } = setup([session('a', 'API'), session('s', 'Shell', { agent: 'shell' })])
    await expect(call('set_session_model', { session: 'api', model: MODEL })).rejects.toThrow('"API" is a Claude session')
    await expect(call('set_session_model', { session: 'api', model: MODEL })).rejects.toThrow('Only OpenCode and Cursor sessions can change model here.')
    await expect(call('set_session_model', { session: 'shell', model: MODEL })).rejects.toThrow('"Shell" is a shell session')
    expect(controller.setOpencodeModel).not.toHaveBeenCalled()
  })

  it('changes a Cursor session\'s model with a plain name and undoes it with the old one (D81)', async () => {
    const { call, controller } = setup(
      [session('c', 'Cursor', { agent: 'cursor', model: 'gpt-5', cursorChatId: 'chat_12345678' })],
      [running('c')]
    )
    expect(await call('set_session_model', { session: 'cursor', model: 'sonnet-4-thinking' })).toBe(
      '"Cursor" now runs sonnet-4-thinking; its conversation was restarted on it.'
    )
    expect(controller.setOpencodeModel).toHaveBeenCalledWith('c', 'sonnet-4-thinking')
    expect(await call('undo_last_action')).toContain('Undone: change the model of "Cursor"')
    expect(controller.setOpencodeModel).toHaveBeenLastCalledWith('c', 'gpt-5')
  })

  it('an empty model puts a Cursor or OpenCode session back on the agent default (D81)', async () => {
    const { call, controller } = setup(
      [session('c', 'Cursor', { agent: 'cursor', model: 'gpt-5', cursorChatId: 'chat_12345678' }), session('o', 'Open', { agent: 'opencode', model: 'p/old' })],
      [running('c'), running('o')]
    )
    expect(await call('set_session_model', { session: 'cursor', model: '' })).toBe("\"Cursor\" now runs the agent's default model; its conversation was restarted on it.")
    expect(controller.setOpencodeModel).toHaveBeenLastCalledWith('c', undefined)
    await call('set_session_model', { session: 'open', model: '   ' })
    expect(controller.setOpencodeModel).toHaveBeenLastCalledWith('o', undefined)
    expect(await call('undo_last_action')).toContain('Undone: change the model of "Open"')
    expect(controller.setOpencodeModel).toHaveBeenLastCalledWith('o', 'p/old')
  })

  it('reopening a session closed a moment ago waits for its old process to exit (D81)', async () => {
    const { call, controller } = setup([session('c', 'C', { agent: 'cursor', closedAt: 5 })])
    const real = controller.reopenSession.getMockImplementation()
    let attempts = 0
    controller.reopenSession.mockImplementation((id: string) => {
      attempts += 1
      if (attempts < 3) throw new Error(`Session is still stopping: ${id}`)
      real?.(id)
    })
    expect(await call('wake_session', { session: 'C' })).toBe('"C" was reopened.')
    expect(attempts).toBe(3)
  })

  it('refuses a bad Cursor model name before touching the session', async () => {
    const { call, controller } = setup([session('c', 'Cursor', { agent: 'cursor' })])
    await expect(call('set_session_model', { session: 'cursor', model: 'not a model!' })).rejects.toThrow(
      '"not a model!" is not a Cursor model name: use letters, digits and . _ : / @ - only, like gpt-5 or sonnet-4-thinking.'
    )
    expect(controller.setOpencodeModel).not.toHaveBeenCalled()
  })

  it('refuses a flag-looking, malformed or over-long model before touching the session', async () => {
    const { call, controller } = setup([session('o', 'Open', { agent: 'opencode' })])
    await expect(call('set_session_model', { session: 'open', model: '-rf' })).rejects.toThrow('looks like a command flag')
    await expect(call('set_session_model', { session: 'open', model: 'provider model' })).rejects.toThrow('is not a model id')
    await expect(call('set_session_model', { session: 'open', model: `p/${'x'.repeat(120)}` })).rejects.toThrow('too long')
    await expect(call('set_session_model', { session: 'open' })).rejects.toThrow('"model" is required')
    expect(controller.setOpencodeModel).not.toHaveBeenCalled()
  })
})

describe('Jarvis fork_session (D79)', () => {
  it('calls an OpenCode result a copy, not a true fork', async () => {
    const t = setup([session('o', 'Open', { agent: 'opencode', opencodeSessionId: 'ses_abc12345678' })])
    t.controller.forkSession.mockReturnValueOnce(Promise.resolve(session('c', 'Open (fork)', { agent: 'opencode' })))
    expect(await t.call('fork_session', { session: 'open' })).toBe(
      'Copied "Open" into "Open (fork)" (id c). OpenCode has no true fork: this is a copy of its conversation, so the two now move apart.'
    )
  })

  it('still forks a Claude session and reports what the controller refused', async () => {
    const t = setup([session('a', 'API'), session('w', 'Web')])
    expect(await t.call('fork_session', { session: 'api' })).toBe('Forked "API" into "a (fork)" (id fork).')
    t.controller.forkSession.mockRejectedValueOnce(new Error('Nothing to fork yet: this session has no saved conversation.'))
    await expect(t.call('fork_session', { session: 'web' })).rejects.toThrow('Nothing to fork yet')
  })
})

describe('Jarvis move_session_to_code (D88)', () => {
  it('asks first, then moves the Ops session into the named worktree', async () => {
    const t = setup([session('a', 'Docs')], [], { confirm: true })
    expect(await t.call('move_session_to_code', { session: 'docs', worktree: 'checkout' })).toContain('Moved "Docs" into worktree "checkout"')
    expect(t.deps.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Jarvis: move session to Code mode', confirmLabel: 'Move' }))
    expect(t.controller.moveToWorktree).toHaveBeenCalledWith('a', 'w1')
  })

  it('registers an undo that puts the session back in its old folder and group', async () => {
    const t = setup([session('a', 'Docs', { cwd: 'C:/notes', groupId: 'g1' })], [], { confirm: true })
    await t.call('move_session_to_code', { session: 'docs', worktree: 'checkout' })
    expect(await t.call('undo_last_action', {})).toContain('move "Docs" back to Ops')
    expect(t.controller.moveToOps).toHaveBeenCalledWith('a', 'C:/notes', 'g1')
  })

  it('does nothing when the user declines', async () => {
    const t = setup([session('a', 'Docs')], [], { confirm: false })
    expect(await t.call('move_session_to_code', { session: 'docs', worktree: 'checkout' })).toContain('declined')
    expect(t.controller.moveToWorktree).not.toHaveBeenCalled()
  })

  it('refuses a session that is already in a worktree, without asking', async () => {
    const t = setup([session('a', 'Docs', { worktreeId: 'w1' })], [], { confirm: true })
    await expect(t.call('move_session_to_code', { session: 'docs', worktree: 'checkout' })).rejects.toThrow('already a Code session')
    expect(t.deps.confirm).not.toHaveBeenCalled()
  })
})
