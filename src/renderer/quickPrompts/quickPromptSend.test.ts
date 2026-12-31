import { describe, expect, it } from 'vitest'
import { bracketed, deliverQuickPrompt, deliveryRoute, ENTER_AFTER_PASTE_MS, sendQuickPick, type DeliverDeps, type PickDeps } from './quickPromptSend'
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
      focus: (): void => { log.push('focus') },
      getSelection: (): string => ''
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

describe('a pick with placeholders and several sessions (D156)', () => {
  const sessions = [
    { id: 'a', name: 'api', cwd: 'C:/w/api', agent: 'claude' as const },
    { id: 'b', name: 'web', cwd: 'C:/w/web', agent: 'opencode' as const },
    { id: 'c', name: 'sh', cwd: 'C:/w', agent: 'shell' as const },
    { id: 'd', name: 'idle', cwd: 'C:/w/idle', agent: 'claude' as const }
  ]
  const runtime = new Map([['a', { run: 'running' as const }], ['b', { run: 'running' as const }], ['c', { run: 'running' as const }]])
  function deps(overrides: Partial<PickDeps> = {}): { deps: PickDeps; sent: string[]; writes: string[]; pastes: string[] } {
    const sent: string[] = []
    const writes: string[] = []
    const pastes: string[] = []
    return {
      sent, writes, pastes,
      deps: {
        sessions,
        runtime,
        terminal: (id) => (id === 'a' ? { paste: (t) => { pastes.push(`${id}:${t}`) }, input: () => {}, focus: () => {}, getSelection: () => '' } : undefined),
        sendPrompt: async (id, text) => { sent.push(`${id}:${text}`); return `Typed into ${id}.` },
        ptyWrite: (id, data) => { writes.push(`${id}:${data}`) },
        readClipboard: async () => 'CLIP',
        later: () => {},
        ...overrides
      }
    }
  }

  it('one session: placeholders are filled with its name, folder, the selection and the clipboard', async () => {
    const d = deps()
    const result = await sendQuickPick({ label: 'Fix', text: 'In {session} ({folder}): {selection} / {clipboard}' }, 'run', { targets: ['a'], multi: false, selectionText: '  TypeError: x  ' }, d.deps)
    expect(result.ok).toBe(true)
    expect(d.sent).toEqual(['a:In api (C:/w/api): TypeError: x / CLIP'])
  })

  it('a missing selection refuses the pick and says what to do; the clipboard is only read when used', async () => {
    let reads = 0
    const d = deps({ readClipboard: async () => { reads++; return '' } })
    const result = await sendQuickPick({ label: 'Explain', text: 'Explain {selection}' }, 'run', { targets: ['a'], multi: false, selectionText: '' }, d.deps)
    expect(result).toEqual({ ok: false, message: '"Explain" uses {selection}: select some text in the terminal first.' })
    expect(reads).toBe(0)
    expect(d.sent).toEqual([])
    const clip = await sendQuickPick({ label: 'Paste', text: 'Look: {clipboard}' }, 'run', { targets: ['a'], multi: false, selectionText: '' }, d.deps)
    expect(reads).toBe(1)
    expect(clip.ok).toBe(false)
  })

  it('several sessions, run: every agent session gets it (filled per session), Shell is skipped', async () => {
    const d = deps()
    const result = await sendQuickPick({ label: 'Go', text: 'Continue in {session}.' }, 'run', { targets: ['a', 'b', 'c', 'd'], multi: true, selectionText: '' }, d.deps)
    expect(d.sent.sort()).toEqual(['a:Continue in api.', 'b:Continue in web.', 'd:Continue in idle.'])
    expect(result).toEqual({ ok: true, message: 'Sent to 3 sessions; skipped 1 (Shell or Jarvis).' })
  })

  it('several sessions, insert: an open pane gets a paste, a closed pane a bracketed pty paste, not running is skipped', async () => {
    const d = deps()
    const result = await sendQuickPick({ label: 'Note', text: 'line one\nline two' }, 'insert', { targets: ['a', 'b', 'c', 'd'], multi: true, selectionText: '' }, d.deps)
    expect(d.pastes).toEqual(['a:line one\nline two'])
    expect(d.writes).toEqual([`b:${bracketed('line one\nline two')}`])
    expect(d.sent).toEqual([])
    expect(result).toEqual({ ok: true, message: 'Put in the input of 2 sessions; skipped 2 (Shell, Jarvis or not running).' })
  })

  it('several sessions: a missing shared value refuses once; a failed send is reported', async () => {
    const d = deps()
    const refused = await sendQuickPick({ label: 'Explain', text: '{selection} in {session}' }, 'run', { targets: ['a', 'b'], multi: true, selectionText: '' }, d.deps)
    expect(refused).toEqual({ ok: false, message: '"Explain" uses {selection}: select some text in the terminal first.' })
    const failing = deps({ sendPrompt: async (id) => { if (id === 'b') throw new Error("Error invoking remote method 'session:sendPrompt': Error: The queue is full."); return 'ok' } })
    const partly = await sendQuickPick({ label: 'Go', text: 'Go.' }, 'run', { targets: ['a', 'b'], multi: true, selectionText: '' }, failing.deps)
    expect(partly).toEqual({ ok: true, message: 'Sent to 1 session; 1 failed: "web": The queue is full.' })
  })
})
