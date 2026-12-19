// Office mode (D104): the failures of the Office reach the banner, not only the log.

import { describe, expect, it } from 'vitest'

import {
  IPC,
  invoke,
  session,
  setup
} from './testHelpers'
import type {
  OfficeSnapshot
} from './testHelpers'

describe('createOfficeWiring errors', () => {
  it('keeps the Office failures newest first and clears them on dismiss', async () => {
    const { wiring } = setup()
    // Not started: the host has no arguments, so the session would run without a single Office tool.
    for (let index = 1; index <= 21; index += 1) {
      wiring.launchExtrasFor(session({ id: `s-${index}`, name: `Session ${index}`, officeRole: 'techlead' }))
    }

    const snapshot = await wiring.snapshot()
    expect(snapshot.errors).toHaveLength(20)
    expect(snapshot.errors[0]).toMatchObject({ id: 'generated-id', at: 1_000, where: 'Office MCP server' })
    expect(snapshot.errors[0]?.message).toBe(
      'Session 21 started without the Office tools: the Office MCP server is not running.'
    )
    // Newest first: the first failure of the 21 is the one that fell off.
    expect(snapshot.errors.some((entry) => entry.message.startsWith('Session 1 '))).toBe(false)

    const dismissed = (await invoke(IPC.officeDismissErrors)) as OfficeSnapshot
    expect(dismissed.errors).toEqual([])
  })

  it('puts a team that could not start in the banner, not only in the log', async () => {
    const { wiring } = setup({ failCreateSession: 'claude is not installed' })
    await wiring.start()

    await expect(invoke(IPC.officeStartAdvisors)).resolves.toBeDefined()

    const snapshot = await wiring.snapshot()
    expect(snapshot.errors[0]).toMatchObject({ where: 'Start team' })
    expect(snapshot.errors[0]?.message).toContain('claude is not installed')
  })
})
