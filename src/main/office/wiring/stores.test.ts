// Office mode (D105): the safe files — a file the Office cannot use is copied aside.

import { describe, expect, it } from 'vitest'

import {
  TASKS_PATH,
  setup
} from './testHelpers'

describe('createOfficeWiring D105 safe files', () => {
  it('reports an unreadable Office file in the person\'s banner', async () => {
    const { wiring, files } = setup()
    files.set(TASKS_PATH, '{ not json')
    await wiring.start()

    const snapshot = await wiring.snapshot()
    expect(snapshot.errors[0]).toMatchObject({ where: 'Office files' })
    expect(snapshot.errors[0]?.message).toContain('Office tasks file was unreadable')
    // The office still opens with an empty board rather than not opening.
    expect(snapshot.tasks).toEqual([])
  })
})
