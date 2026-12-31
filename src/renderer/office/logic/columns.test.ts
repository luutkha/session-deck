// Office mode (D101, D105, D145): unit tests for the task board's columns, grouping and counts.

import { describe, expect, it } from 'vitest'
import type { OfficeTaskStatus } from '../../../shared/officeTypes'
import { TASK_COLUMNS, groupTasks, taskCounts } from './columns'
import { makeTask } from './testHelpers'

describe('TASK_COLUMNS', () => {
  it('lists the seven board columns with the backlog first', () => {
    expect(TASK_COLUMNS.map((column) => column.status)).toEqual([
      'backlog',
      'planning',
      'assigned',
      'in-progress',
      'pending-question',
      'review',
      'done'
    ])
  })

  it('gives every column its label', () => {
    expect(TASK_COLUMNS.map((column) => column.label)).toEqual([
      'Backlog',
      'Planning',
      'Assigned',
      'In progress',
      'Waiting for you',
      'Review',
      'Done'
    ])
  })
})

describe('groupTasks', () => {
  it('keeps every column, even with no tasks', () => {
    const columns = groupTasks([], false)
    expect(columns).toHaveLength(7)
    expect(columns.every((column) => column.tasks.length === 0)).toBe(true)
  })

  it('buckets each task under its status', () => {
    const columns = groupTasks(
      [
        makeTask({ id: 'a', status: 'planning' }),
        makeTask({ id: 'b', status: 'done' }),
        makeTask({ id: 'c', status: 'done' })
      ],
      false
    )
    expect(columns.find((column) => column.status === 'planning')?.tasks.map((task) => task.id)).toEqual(['a'])
    expect(columns.find((column) => column.status === 'done')?.tasks.map((task) => task.id)).toEqual(['b', 'c'])
  })

  it('sorts each column newest first by updatedAt', () => {
    const columns = groupTasks(
      [
        makeTask({ id: 'old', status: 'review', updatedAt: 10 }),
        makeTask({ id: 'new', status: 'review', updatedAt: 30 }),
        makeTask({ id: 'mid', status: 'review', updatedAt: 20 })
      ],
      false
    )
    expect(columns.find((column) => column.status === 'review')?.tasks.map((task) => task.id)).toEqual([
      'new',
      'mid',
      'old'
    ])
  })

  it('breaks equal timestamps by id so the order is stable', () => {
    const columns = groupTasks(
      [
        makeTask({ id: 'b', status: 'assigned', updatedAt: 5 }),
        makeTask({ id: 'a', status: 'assigned', updatedAt: 5 })
      ],
      false
    )
    expect(columns.find((column) => column.status === 'assigned')?.tasks.map((task) => task.id)).toEqual(['a', 'b'])
  })

  it('hides cancelled tasks unless asked for them', () => {
    const tasks = [makeTask({ id: 'gone', status: 'cancelled' })]
    expect(groupTasks(tasks, false).some((column) => column.status === 'cancelled')).toBe(false)
    const withCancelled = groupTasks(tasks, true)
    expect(withCancelled).toHaveLength(8)
    expect(withCancelled.at(-1)?.status).toBe('cancelled')
    expect(withCancelled.at(-1)?.label).toBe('Cancelled')
    expect(withCancelled.at(-1)?.tasks.map((task) => task.id)).toEqual(['gone'])
  })

  it('D145: sorts the backlog by priority (high first) then oldest createdAt (FIFO)', () => {
    const columns = groupTasks(
      [
        makeTask({ id: 'none-old', status: 'backlog', createdAt: 10, updatedAt: 10 }),
        makeTask({ id: 'low-new', status: 'backlog', priority: 1, createdAt: 50, updatedAt: 50 }),
        makeTask({ id: 'high-old', status: 'backlog', priority: 3, createdAt: 20, updatedAt: 20 }),
        makeTask({ id: 'normal', status: 'backlog', priority: 2, createdAt: 30, updatedAt: 30 }),
        makeTask({ id: 'high-new', status: 'backlog', priority: 3, createdAt: 40, updatedAt: 40 }),
        makeTask({ id: 'none-new', status: 'backlog', createdAt: 60, updatedAt: 60 })
      ],
      false
    )
    expect(columns[0]?.status).toBe('backlog')
    expect(columns[0]?.tasks.map((task) => task.id)).toEqual([
      'high-old',
      'high-new',
      'normal',
      'low-new',
      'none-old',
      'none-new'
    ])
  })

  it('never mutates the input array or its order', () => {
    const first = makeTask({ id: 'first', status: 'planning', updatedAt: 1 })
    const second = makeTask({ id: 'second', status: 'planning', updatedAt: 9 })
    const tasks = [first, second]
    groupTasks(tasks, true)
    expect(tasks).toEqual([first, second])
  })
})

describe('taskCounts', () => {
  it('counts active, waiting for you and done, ignoring cancelled', () => {
    const statuses: readonly OfficeTaskStatus[] = [
      'backlog',
      'planning',
      'assigned',
      'in-progress',
      'pending-question',
      'review',
      'done',
      'cancelled'
    ]
    const counts = taskCounts(statuses.map((status, index) => makeTask({ id: `t-${String(index)}`, status })))
    expect(counts).toEqual({ active: 6, waitingForYou: 1, done: 1 })
  })

  it('is all zeroes for no tasks', () => {
    expect(taskCounts([])).toEqual({ active: 0, waitingForYou: 0, done: 0 })
  })
})
