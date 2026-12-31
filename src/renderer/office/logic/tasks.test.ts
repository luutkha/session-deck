// Office mode (D101): unit tests for the task tree.

import { describe, expect, it } from 'vitest'
import { childTasks, topLevelTasks } from './tasks'
import { makeTask } from './testHelpers'

describe('childTasks and topLevelTasks', () => {
  it('splits sub-tasks from the tasks the person submitted', () => {
    const tasks = [
      makeTask({ id: 'parent', origin: 'user' }),
      makeTask({ id: 'sub-1', origin: 'techlead', parentId: 'parent' }),
      makeTask({ id: 'sub-2', origin: 'techlead', parentId: 'parent' }),
      makeTask({ id: 'other', origin: 'user' })
    ]
    expect(childTasks(tasks, 'parent').map((task) => task.id)).toEqual(['sub-1', 'sub-2'])
    expect(childTasks(tasks, 'missing')).toEqual([])
    expect(topLevelTasks(tasks).map((task) => task.id)).toEqual(['parent', 'other'])
  })
})
