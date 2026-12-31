import { describe, expect, it } from 'vitest'
import { deliverQuickPrompt, deliveryRoute, ENTER_AFTER_PASTE_MS, type DeliverDeps } from './quickPromptSend'
import type { WheelTerminal } from './wheelBus'

const claude = { name: 'api', agent: 'claude' as const }
const shell = { name: 'sh', agent: 'shell' as const }
const jarvis = { name: 'Jarvis', agent: 'claude' as const, role: 'jarvis' as const }

function fakeTerminal(): { terminal: WheelTerminal; log: string[] } {
  const log: string[] = []
  return {
    log,
    terminal: {
      paste: (text): void => { log.push(`paste:${text}`) },
      input: (data): void => { log.push(`input:${JSON.stringify(data)}`) },
      focus: (): void => { log.push('focus') }
    }
  }
}

describe('quick prompt delivery (D156)', () => {
  it('run on an agent session uses send-prompt, whatever its state (it wakes / queues)', () => {
    expect(deliveryRoute(claude, 'running', true, 'run')).toEqual({ kind: 'send-prompt' })
    expect(deliveryRoute(claude, 'sleeping' as never, false, 'run')).toEqual({ kind: 'send-prompt' })
    expect(deliveryRoute({ name: 'oc', agent: 'opencode' }, undefined, false, 'run')).toEqual({ kind: 'send-prompt' })
  })

  it('run on Shell or Jarvis types it into the running terminal and presses Enter', () => {
    expect(deliveryRoute(shell, 'running', true, 'run')).toEqual({ kind: 'paste', enter: true })
    expect(deliveryRoute(jarvis, 'running', true, 'run')).toEqual({ kind: 'paste', enter: true })
    expect(deliveryRoute(shell, 'exited' as never, true, 'run').kind).toBe('refused')
  })

  it('insert needs a running terminal; a gone session is refused', () => {
    expect(deliveryRoute(claude, 'running', true, 'insert')).toEqual({ kind: 'paste', enter: false })
    const off = deliveryRoute(claude, 'exited' as never, true, 'insert')
    expect(off.kind).toBe('refused')
    expect(off.kind === 'refused' && off.reason).toContain('not running')
    expect(deliveryRoute(claude, 'running', false, 'insert').kind).toBe('refused')
    expect(deliveryRoute(undefined, 'running', true, 'run')).toEqual({ kind: 'refused', reason: 'That session no longer exists.' })
  })

  it('insert pastes without Enter and gives that terminal the keyboard', async () => {
    const { terminal, log } = fakeTerminal()
    const deps: DeliverDeps = { session: claude, run: 'running', terminal, sendPrompt: async () => 'x', later: () => { throw new Error('no Enter') } }
    const result = await deliverQuickPrompt('s1', 'Commit this', 'insert', deps)
    expect(result.ok).toBe(true)
    expect(log).toEqual(['paste:Commit this', 'focus'])
  })

  it('run on a Shell pastes, then Enter a moment later', async () => {
    const { terminal, log } = fakeTerminal()
    const later: [() => void, number][] = []
    const result = await deliverQuickPrompt('s1', 'npm test', 'run', { session: shell, run: 'running', terminal, sendPrompt: async () => 'x', later: (fn, ms) => { later.push([fn, ms]) } })
    expect(result.ok).toBe(true)
    expect(log).toEqual(['paste:npm test'])
    expect(later[0]?.[1]).toBe(ENTER_AFTER_PASTE_MS)
    later[0]?.[0]()
    expect(log).toEqual(['paste:npm test', 'input:"\\r"'])
  })

  it('run on Claude goes through send-prompt and reports its answer or its error', async () => {
    const sent: string[] = []
    const ok = await deliverQuickPrompt('s1', 'Continue.', 'run', { session: claude, run: 'running', terminal: undefined, sendPrompt: async (id, text) => { sent.push(`${id}:${text}`); return 'Typed into "api".' }, later: () => {} })
    expect(sent).toEqual(['s1:Continue.'])
    expect(ok).toEqual({ ok: true, message: 'Typed into "api".' })
    const failed = await deliverQuickPrompt('s1', 'Continue.', 'run', { session: claude, run: 'running', terminal: undefined, sendPrompt: async () => { throw new Error("Error invoking remote method 'session:sendPrompt': Error: The queue is full.") }, later: () => {} })
    expect(failed).toEqual({ ok: false, message: 'The queue is full.' })
  })
})
