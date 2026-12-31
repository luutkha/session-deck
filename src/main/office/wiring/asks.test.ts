// Office mode (D104): asking an adviser — one ask at a time and never a wrong answer (D119).

import { describe, expect, it } from 'vitest'

import {
  CONFIG_PATH,
  session,
  settingsText,
  setup,
  tick
} from './testHelpers'

describe('createOfficeWiring askRole', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const architect = session({ id: 'sa-1', name: 'Architect', officeRole: 'sa' })

  function asksTo(toolCalls: readonly { readonly name: string; readonly args: Readonly<Record<string, unknown>> }[]): number {
    return toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === 'sa-1').length
  }

  it('fails an ask that did not finish in time instead of reading the previous answer', async () => {
    const { wiring, callTool, toolCalls } = setup({
      sessions: [techLead, architect],
      waitResult: '"Architect" is still working after 300 s. Call wait_for_session again to keep waiting.'
    })
    await wiring.start()

    // D119: the asker hears "busy", never a previous turn's answer. The tool turns it into one line for the asker.
    const text = await callTool('techlead', 'tl-1', 'office_ask', { role: 'sa', question: 'Which stack?' })
    expect(text).toContain('Solution Architect is busy and did not answer within the wait')

    // The stale answer must never be read: that is how a previous question's answer leaked into a new one.
    expect(toolCalls.some((call) => call.name === 'get_last_answer')).toBe(false)
  })

  it('runs the asks to one adviser one at a time', async () => {
    const { wiring, files, callTool, toolCalls, releaseWait } = setup({
      sessions: [techLead, architect, session({ id: 'qa-1', name: 'QA', officeRole: 'custom-qa' })],
      holdFirstWait: true
    })
    files.set(
      CONFIG_PATH,
      settingsText({
        customRoles: [{ id: 'custom-qa', title: 'QA', summary: '', systemPrompt: '', hubFolder: 'qa', mayAsk: ['sa'] }]
      })
    )
    await wiring.start()

    const first = callTool('techlead', 'tl-1', 'office_ask', { role: 'sa', question: 'Which stack?' })
    await tick()
    const second = callTool('custom-qa', 'qa-1', 'office_ask', { role: 'sa', question: 'Which index?' })
    await tick()

    // The first ask still waits for its answer: the second must not be typed into the same turn.
    expect(asksTo(toolCalls)).toBe(1)

    releaseWait()
    await Promise.all([first, second])
    expect(asksTo(toolCalls)).toBe(2)
  })

  it('refuses an ask back to the role that is waiting for the caller', async () => {
    const { wiring, callTool, releaseWait } = setup({ sessions: [techLead, architect], holdFirstWait: true })
    await wiring.start()

    const first = callTool('techlead', 'tl-1', 'office_ask', { role: 'sa', question: 'Which stack?' })
    await tick()

    await expect(callTool('sa', 'sa-1', 'office_ask', { role: 'techlead', question: 'Which version?' })).rejects.toThrow(
      'techlead is waiting for your answer; answer it without asking it back.'
    )

    releaseWait()
    await expect(first).resolves.toContain('answers: the answer')
  })
})

describe('createOfficeWiring D119 asks never return a wrong answer', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const architect = session({ id: 'sa-1', name: 'Solution Architect', officeRole: 'sa' })

  it('turns a queued ask into "busy" and never waits for the previous answer', async () => {
    const harness = setup({
      sessions: [techLead, architect],
      sendPromptResult: 'Queued for "Solution Architect" (position 1); it is typed in when the current turn finishes.'
    })
    await harness.wiring.start()

    const text = await harness.callTool('techlead', 'tl-1', 'office_ask', {
      role: 'sa',
      question: 'Which stack?'
    })

    expect(text).toContain('Solution Architect is busy and did not answer within the wait')
    expect(harness.toolCalls.some((call) => call.name === 'wait_for_session')).toBe(false)
    expect(harness.toolCalls.some((call) => call.name === 'get_last_answer')).toBe(false)
  })

  it('refuses an answer screen with no reply instead of returning it as the answer', async () => {
    const harness = setup({
      sessions: [techLead, architect],
      lastAnswer: 'The last prompt has no reply yet; "Solution Architect" is working. Its screen:\n----- screen -----'
    })
    await harness.wiring.start()

    await expect(
      harness.callTool('techlead', 'tl-1', 'office_ask', { role: 'sa', question: 'Which stack?' })
    ).rejects.toThrow(/gave no readable answer/)
    expect(harness.toolCalls.some((call) => call.name === 'get_last_answer')).toBe(true)
  })

  it('reads again when a just-started adviser has no conversation yet (D122)', async () => {
    const harness = setup({
      sessions: [techLead, architect],
      lastAnswers: ['No saved conversation to read for "Solution Architect". Its screen:', 'Use Postgres.']
    })
    await harness.wiring.start()

    const text = await harness.callTool('techlead', 'tl-1', 'office_ask', { role: 'sa', question: 'Which stack?' })

    expect(text).toContain('Use Postgres.')
    expect(harness.toolCalls.filter((call) => call.name === 'get_last_answer')).toHaveLength(2)
  })
})
