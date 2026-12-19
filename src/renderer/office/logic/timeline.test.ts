// Office mode (D104): unit tests for the details drawer's timeline.

import { describe, expect, it } from 'vitest'
import { taskTimeline } from './timeline'
import { makeTask } from './testHelpers'

describe('taskTimeline', () => {
  it('uses the events, oldest first', () => {
    const entries = taskTimeline(
      makeTask({
        events: [
          { at: 30, text: 'Done' },
          { at: 10, text: 'Created' },
          { at: 20, text: 'Assigned to Ada' }
        ]
      })
    )
    expect(entries).toEqual([
      { at: 10, text: 'Created' },
      { at: 20, text: 'Assigned to Ada' },
      { at: 30, text: 'Done' }
    ])
  })

  it('falls back to the notes, oldest first as stored, when there are no events', () => {
    expect(taskTimeline(makeTask({ notes: ['One', 'Two'] }))).toEqual([
      { at: null, text: 'One' },
      { at: null, text: 'Two' }
    ])
    expect(taskTimeline(makeTask({ notes: [], events: [] }))).toEqual([])
  })
})
