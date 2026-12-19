// Office mode (D145): unit tests for the Reports inbox.

import { describe, expect, it } from 'vitest'
import { reportsList, unreadReports } from './reports'
import { makeTask, withReport } from './testHelpers'

describe('reportsList and unreadReports', () => {
  it('lists every report newest first and ignores tasks without one', () => {
    const tasks = [
      withReport(makeTask({ id: 'old' }), 10, true),
      makeTask({ id: 'none' }),
      withReport(makeTask({ id: 'new' }), 30, false),
      withReport(makeTask({ id: 'mid' }), 20, true)
    ]
    expect(reportsList(tasks).map((task) => task.id)).toEqual(['new', 'mid', 'old'])
  })

  it('lists only unread reports of user tasks, newest first', () => {
    const tasks = [
      withReport(makeTask({ id: 'read', origin: 'user' }), 40, true),
      withReport(makeTask({ id: 'unread-old', origin: 'user' }), 10, false),
      withReport(makeTask({ id: 'sub', origin: 'techlead' }), 50, false),
      withReport(makeTask({ id: 'unread-new', origin: 'user' }), 30, false)
    ]
    expect(unreadReports(tasks).map((task) => task.id)).toEqual(['unread-new', 'unread-old'])
  })

  it('breaks equal report times by id', () => {
    const tasks = [
      withReport(makeTask({ id: 'b' }), 10, false),
      withReport(makeTask({ id: 'a' }), 10, false)
    ]
    expect(reportsList(tasks).map((task) => task.id)).toEqual(['a', 'b'])
  })

  it('never mutates the input array', () => {
    const first = withReport(makeTask({ id: 'first' }), 1, false)
    const second = withReport(makeTask({ id: 'second' }), 2, false)
    const tasks = [first, second]
    reportsList(tasks)
    expect(tasks).toEqual([first, second])
  })
})
