// Office mode (D119): the long briefs — over 4000 characters go to a file and the session gets its path.

import { describe, expect, it } from 'vitest'

import {
  HUB_ROOT,
  IPC,
  USER_DATA,
  handOffToTechLead,
  invoke,
  join,
  readTasks,
  session,
  setup
} from './testHelpers'

describe('createOfficeWiring D119 long briefs', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const pm = session({ id: 'pm-1', name: 'Project Manager', officeRole: 'pm' })
  const architect = session({ id: 'sa-1', name: 'Solution Architect', officeRole: 'sa' })
  const MEMORY_PATH = join(HUB_ROOT, 'techlead', 'project-memory.md')

  it('writes an over-long brief to briefs/ and records the full text as the last step', async () => {
    const harness = setup({ sessions: [pm, techLead] })
    const { wiring, files, toolCalls } = harness
    const lessons = Array.from(
      { length: 15 },
      (_, index) => `- 2026-11-01 [general] ${String(index).padStart(2, '0')} brief ${'x'.repeat(500)}`
    )
    files.set(MEMORY_PATH, ['# Project memory (lessons from finished tasks)', ...lessons, ''].join('\n'))
    await wiring.start()

    await wiring.submitTask({ title: 'Long brief', description: 'Do it.' })
    const taskId = readTasks(files)[0]?.id ?? ''
    await handOffToTechLead(harness, taskId)

    const sent = toolCalls.find((call) => call.name === 'send_prompt' && call.args.session === 'tl-1')
    const prompt = String(sent?.args.text)
    const path = join(USER_DATA, 'office', 'briefs', `${taskId}-1000.md`)
    expect(prompt.startsWith(`[Office] Your full brief is in this file; read it completely before you act: ${path}`)).toBe(
      true
    )
    const stored = files.get(path) ?? ''
    expect(stored.length).toBeGreaterThan(3500)
    // The pointer names the brief's first line, not the whole text.
    expect(prompt.split('\n')[1]).toBe(stored.split('\n')[0])
    expect(prompt.length).toBeLessThan(500)
    // Retry must resend the full brief (through a file again), not the pointer.
    expect(readTasks(files)[0]?.lastStep?.prompt).toBe(stored.replace(/\n$/, ''))

    await invoke(IPC.officeTaskAction, taskId, 'retry')
    const retrySend = [...toolCalls].reverse().find((call) => call.name === 'send_prompt' && call.args.session === 'tl-1')
    expect(String(retrySend?.args.text).startsWith('[Office] Your full brief is in this file; read it completely')).toBe(
      true
    )
    // The retry sends the original step again, so a second Retry does not resend the retry itself.
    expect(readTasks(files)[0]?.lastStep?.prompt).toBe(stored.replace(/\n$/, ''))
  })

  it('writes a long ask to briefs/ before sending it to the adviser', async () => {
    const harness = setup({ sessions: [techLead, architect] })
    const { wiring, files, callTool, toolCalls } = harness
    await wiring.start()

    const long = 'q'.repeat(3500)
    const text = await callTool('techlead', 'tl-1', 'office_ask', { role: 'sa', question: long })

    expect(text).toContain('answers: the answer')
    const path = join(USER_DATA, 'office', 'briefs', 'sa-1-1000.md')
    expect(files.get(path)).toContain(long)
    const sent = [...toolCalls].reverse().find((call) => call.name === 'send_prompt' && call.args.session === 'sa-1')
    const prompt = String(sent?.args.text)
    expect(prompt.split('\n')[0]).toBe(
      `[Office] Your full brief is in this file; read it completely before you act: ${path}`
    )
    // The first line of a one-line ask is all of it, but the send itself stays under the 4000-character cap.
    expect(prompt.length).toBeLessThan(4000)
  })
})
