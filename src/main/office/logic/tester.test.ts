import { describe, expect, it } from 'vitest'
import {
  isBareOfficeTesterName,
  isTesterSessionForTask,
  officeTesterSessionName,
  officeTesterTaskSessionName,
  testerTestRefLine
} from './tester'

describe('officeTesterSessionName / isBareOfficeTesterName (D118)', () => {
  it('builds Tester · <suffix> names and rejects empty suffixes', () => {
    expect(officeTesterSessionName('SHGHL-4231')).toBe('Tester · SHGHL-4231')
    expect(officeTesterSessionName('  task-id  ')).toBe('Tester · task-id')
    expect(() => officeTesterSessionName('')).toThrow(/ticket or task id/)
  })

  it('treats bare Tester (and missing suffix) as forbidden', () => {
    expect(isBareOfficeTesterName('Tester')).toBe(true)
    expect(isBareOfficeTesterName('Tester · ')).toBe(true)
    expect(isBareOfficeTesterName('QA')).toBe(true)
    expect(isBareOfficeTesterName('Tester · SHGHL-4231')).toBe(false)
  })
})

describe('D119 Tester names and reclaim', () => {
  it('adds the first 6 task-id characters to a ticket name, and uses the id when there is no ticket', () => {
    expect(officeTesterTaskSessionName({ id: 'abcdef1234', ticketId: 'SHGHL-42' })).toBe('Tester · SHGHL-42 · abcdef')
    expect(officeTesterTaskSessionName({ id: 'abc', ticketId: '  ' })).toBe('Tester · abc')
  })

  it('finds an older ticket-named Tester and the new one, but never another task', () => {
    const task = { id: 'abcdef1234', ticketId: 'SHGHL-42' }
    expect(isTesterSessionForTask('Tester · SHGHL-42', task)).toBe(true)
    expect(isTesterSessionForTask('Tester · SHGHL-42 · abcdef', task)).toBe(true)
    expect(isTesterSessionForTask('Tester · SHGHL-43 · abcdef', task)).toBe(false)
    expect(isTesterSessionForTask('Tester · abcdef1234', task)).toBe(false)
    expect(isTesterSessionForTask('Tester · abcdef1234', { id: 'abcdef1234' })).toBe(true)
  })

  it('adds the checkout line to a Tester brief only when a ref is given', () => {
    expect(testerTestRefLine('release/1.2')).toBe(
      'Check out release/1.2 in your folder before testing (git fetch && git checkout release/1.2).'
    )
    expect(testerTestRefLine('  ')).toBeUndefined()
    expect(testerTestRefLine(undefined)).toBeUndefined()
  })
})
