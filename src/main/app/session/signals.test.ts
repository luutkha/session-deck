// The output signals of a running session (D79, D143): the usage limit on the screen, a temporary API failure and
// the Remote Control footer.

import { describe, it, expect, afterEach } from 'vitest'
import { cleanupTempDirs, hookSession, setupHooks } from './testHelpers'
import { cleanupRuntimeTempDirs, LIMIT_LINE, quotaErrorLog, quotaHook, quotaMakeSession, setupQuota } from './testHelpers.runtime'

afterEach(async () => {
  cleanupTempDirs()
  cleanupRuntimeTempDirs()
})

describe('sessionController temporary agent errors (D143)', () => {
  const OVERLOADED = '  ⎿  API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'

  it('reports a Claude API failure once per submitted turn, with the screen line', () => {
    const { controller, fake, onAgentError } = setupQuota([quotaMakeSession({ id: 's1' })])
    controller.handleHookEvent(quotaHook('s1', 'UserPromptSubmit'))
    fake.fireData('s1', OVERLOADED)
    fake.fireData('s1', OVERLOADED)
    expect(onAgentError).toHaveBeenCalledTimes(1)
    expect(onAgentError.mock.calls[0]?.[0]).toBe('s1')
    expect(String(onAgentError.mock.calls[0]?.[1])).toContain('API Error: 529')

    controller.handleHookEvent(quotaHook('s1', 'UserPromptSubmit'))
    fake.fireData('s1', OVERLOADED)
    expect(onAgentError).toHaveBeenCalledTimes(2)
  })

  it('ignores an error redrawn without a prompt in this process, and a usage limit', () => {
    const { controller, fake, onAgentError, onUsageLimit } = setupQuota([quotaMakeSession({ id: 's1' })])
    fake.fireData('s1', OVERLOADED)
    expect(onAgentError).not.toHaveBeenCalled()
    controller.handleHookEvent(quotaHook('s1', 'UserPromptSubmit'))
    fake.fireData('s1', LIMIT_LINE)
    expect(onAgentError).not.toHaveBeenCalled()
    expect(onUsageLimit).toHaveBeenCalledTimes(1)
  })

  it('reports each distinct OpenCode failure line once per turn', () => {
    const { controller, fake, onAgentError } = setupQuota([quotaMakeSession({ id: 'o1', agent: 'opencode' })])
    controller.handleHookEvent(quotaHook('o1', 'UserPromptSubmit'))
    fake.fireData('o1', 'AI_APICallError: Service Unavailable\r\n')
    fake.fireData('o1', 'still on screen\r\n')
    expect(onAgentError).toHaveBeenCalledTimes(1)
    controller.handleHookEvent(quotaHook('o1', 'UserPromptSubmit'))
    fake.fireData('o1', 'AI_APICallError: Service Unavailable\r\n')
    expect(onAgentError).toHaveBeenCalledTimes(2)
  })
})

describe('sessionController usage-limit signal', () => {
  it('reports the usage limit once for a turn, even when the message arrives in several chunks', () => {
    const { controller, fake, onUsageLimit } = setupQuota([quotaMakeSession({ id: 's1' })])
    controller.handleHookEvent(quotaHook('s1', 'UserPromptSubmit'))
    fake.fireData('s1', 'Claude usage ')
    fake.fireData('s1', 'limit reached. Your limit will reset')
    fake.fireData('s1', ' at 5pm')
    fake.fireData('s1', LIMIT_LINE)
    expect(onUsageLimit).toHaveBeenCalledTimes(1)
    expect(onUsageLimit).toHaveBeenCalledWith('s1')
  })

  it('re-arms the signal for the next turn after a UserPromptSubmit hook event', () => {
    const { controller, fake, onUsageLimit } = setupQuota([quotaMakeSession({ id: 's1' })])
    controller.handleHookEvent(quotaHook('s1', 'UserPromptSubmit'))
    fake.fireData('s1', LIMIT_LINE)
    controller.handleHookEvent(quotaHook('s1', 'UserPromptSubmit'))
    fake.fireData('s1', LIMIT_LINE)
    expect(onUsageLimit).toHaveBeenCalledTimes(2)
  })

  it('ignores an old limit message redrawn by a restarted (resumed) session until a new prompt is sent', async () => {
    const { controller, fake, onUsageLimit } = setupQuota([quotaMakeSession({ id: 's1' })])
    controller.initializeRestoredSessions()
    controller.handleHookEvent(quotaHook('s1', 'UserPromptSubmit'))
    await controller.restartSession('s1')
    fake.fireData('s1', LIMIT_LINE)
    expect(onUsageLimit).not.toHaveBeenCalled()
    controller.handleHookEvent(quotaHook('s1', 'UserPromptSubmit'))
    fake.fireData('s1', LIMIT_LINE)
    expect(onUsageLimit).toHaveBeenCalledTimes(1)
  })

  it('ignores a limit message when no prompt was sent in this process', () => {
    const { fake, onUsageLimit } = setupQuota([quotaMakeSession({ id: 's1' })])
    fake.fireData('s1', LIMIT_LINE)
    expect(onUsageLimit).not.toHaveBeenCalled()
  })

  it('reports a limit message of an OpenCode session through the same hook (D79)', () => {
    const { controller, fake, onUsageLimit } = setupQuota([quotaMakeSession({ id: 'o1', agent: 'opencode' })])
    controller.handleHookEvent(quotaHook('o1', 'UserPromptSubmit'))
    fake.fireData('o1', LIMIT_LINE)
    expect(onUsageLimit).toHaveBeenCalledTimes(1)
  })

  it('ignores ordinary output', () => {
    const { fake, onUsageLimit } = setupQuota([quotaMakeSession({ id: 's1' })])
    fake.fireData('s1', 'Reading src/app.ts\r\nDone.')
    expect(onUsageLimit).not.toHaveBeenCalled()
  })

  it('keeps working without an onUsageLimit dependency', () => {
    const { fake } = setupQuota([quotaMakeSession({ id: 's1' })], false)
    expect(() => fake.fireData('s1', LIMIT_LINE)).not.toThrow()
  })

  it('captures the real wording in main-errors.log once per process', () => {
    const { controller, fake, userDataDir } = setupQuota([quotaMakeSession({ id: 's1' }), quotaMakeSession({ id: 's2' })])
    controller.handleHookEvent(quotaHook('s1', 'UserPromptSubmit'))
    fake.fireData('s1', LIMIT_LINE)
    expect(quotaErrorLog(userDataDir)).toContain(LIMIT_LINE)

    // A second session hitting its limit must not append the same kind of line again.
    controller.handleHookEvent(quotaHook('s2', 'UserPromptSubmit'))
    fake.fireData('s2', "You've hit your limit · resets 7pm")
    const log = quotaErrorLog(userDataDir)
    expect(log).toContain(LIMIT_LINE)
    expect(log).not.toContain("You've hit your limit")
  })

  it('captures nothing for a limit message of a session with no armed turn', () => {
    const { fake, userDataDir } = setupQuota([quotaMakeSession({ id: 's1' })])
    fake.fireData('s1', LIMIT_LINE)
    expect(quotaErrorLog(userDataDir)).not.toContain(LIMIT_LINE)
  })
})

describe('sessionController screen signals', () => {
  it('marks Remote Control when the footer says it is active', () => {
    const { runtime, output } = setupHooks([hookSession({ id: 's1' })])
    runtime.markRunning('s1')

    output('s1', '[2m/rc active[0m')

    expect(runtime.get('s1')?.remoteControl).toBe(true)
  })

  it('pins a Remote Control session awake once, and respects the user clearing it afterwards', () => {
    const { runtime, store, output } = setupHooks([hookSession({ id: 's1' })])
    runtime.markRunning('s1')

    output('s1', '/rc active')
    expect(store.get().sessions[0].keepAwake).toBe(true)

    store.setKeepAwake('s1', false)
    output('s1', '/rc active')
    expect(store.get().sessions[0].keepAwake).toBeUndefined()
  })

  it('a question answered remotely goes back to working when the spinner reappears', () => {
    const { controller, runtime, attention, output } = setupHooks([hookSession({ id: 's1' })])
    runtime.markRunning('s1')
    controller.handleHookEvent({ sessionId: 's1', event: 'Notification', message: 'Which one?' })
    expect(runtime.get('s1')?.activity).toBe('needs-input')

    output('s1', 'Pondering… (4s · ↓ 120 tokens)')

    expect(runtime.get('s1')?.activity).toBe('working')
    expect(attention.clear).toHaveBeenCalledWith('s1')
  })

  it('the spinner alone never overrides a finished turn', () => {
    const { controller, runtime, output } = setupHooks([hookSession({ id: 's1' })])
    runtime.markRunning('s1')
    controller.handleHookEvent({ sessionId: 's1', event: 'Stop' })

    output('s1', 'Pondering… (4s · ↓ 120 tokens)')

    expect(runtime.get('s1')?.activity).toBe('finished')
  })

  it('ignores OpenCode sessions', () => {
    const { runtime, output } = setupHooks([hookSession({ id: 'o1', agent: 'opencode' })])
    runtime.markRunning('o1')

    output('o1', '/rc active')

    expect(runtime.get('o1')?.remoteControl).toBeUndefined()
  })
})
