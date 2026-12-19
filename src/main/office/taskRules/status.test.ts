// Office task rules: the statuses a task may have and the tasks the board may pick up (D101, D104).
// A finished task never comes back to work and a backlog task waits for the person to start it.

import { describe, expect, it } from 'vitest'
import { activeTasks, blockedBy, isTaskStatus } from './status'
import { task } from './testHelpers'

describe('isTaskStatus', () => {
  it('accepts only the Office task statuses', () => {
    for (const status of ['backlog', 'planning', 'assigned', 'in-progress', 'pending-question', 'review', 'done', 'cancelled']) {
      expect(isTaskStatus(status)).toBe(true)
    }
    for (const value of ['blocked', 'DONE', '', null, 3, undefined]) {
      expect(isTaskStatus(value)).toBe(false)
    }
  })
})

describe('blockedBy', () => {
  it('lists the dependencies that are not done, counting a missing one as blocking', () => {
    const list = [task({ id: 'done', status: 'done' }), task({ id: 'working', status: 'in-progress' })]
    expect(blockedBy(task({ id: 't1', dependsOn: ['done', 'working', 'missing'] }), list)).toEqual(['working', 'missing'])
    expect(blockedBy(task({ dependsOn: ['done'] }), list)).toEqual([])
    expect(blockedBy(task(), list)).toEqual([])
  })
})

describe('activeTasks', () => {
  it('keeps everything that is not done, cancelled or saved for later in the backlog', () => {
    const list = [
      task({ id: 'saved', status: 'backlog' }),
      task({ id: 'planning', status: 'planning' }),
      task({ id: 'assigned', status: 'assigned' }),
      task({ id: 'working', status: 'in-progress' }),
      task({ id: 'waiting', status: 'pending-question' }),
      task({ id: 'reviewing', status: 'review' }),
      task({ id: 'done', status: 'done' }),
      task({ id: 'cancelled', status: 'cancelled' })
    ]
    expect(activeTasks(list).map((item) => item.id)).toEqual(['planning', 'assigned', 'working', 'waiting', 'reviewing'])
  })
})

