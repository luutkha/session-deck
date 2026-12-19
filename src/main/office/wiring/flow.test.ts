// Office mode (D119): only what is needed starts — the work the person asked for and no more.

import { describe, expect, it } from 'vitest'

import {
  readTasks,
  setup
} from './testHelpers'

describe('createOfficeWiring D119 start only what is needed', () => {
  it('skips the PM entirely for a test-only task and keeps the Tester brief as the last step', async () => {
    const harness = setup()
    await harness.wiring.start()

    await harness.wiring.submitTask({
      title: 'Test SHGHL-9',
      description: 'Run the suite.',
      intent: 'test',
      options: { intent: 'test' }
    })

    expect(harness.created.map((input) => input.officeRole)).toEqual(['tester'])
    const sends = harness.toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sends).toHaveLength(1)
    expect(sends[0]?.args.session).toBe('created-1')
    expect(readTasks(harness.files)[0]?.lastStep).toMatchObject({ label: 'Handoff to Tester (test)' })
  })

  it('starts only the PM for a build task and sends it the brief', async () => {
    const harness = setup()
    await harness.wiring.start()

    await harness.wiring.submitTask({ title: 'Build it', description: 'Do the work.' })

    expect(harness.created.map((input) => input.officeRole)).toEqual(['pm'])
    const sends = harness.toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sends).toHaveLength(1)
    expect(readTasks(harness.files)[0]?.lastStep).toMatchObject({ label: 'Brief to PM' })
  })
})
