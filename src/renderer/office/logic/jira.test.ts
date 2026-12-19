// Office mode (D120): unit tests for the Jira ticket id parsing.

import { describe, expect, it } from 'vitest'
import { jiraImportTooLarge, parseJiraTicketIds } from './jira'

describe('D120: Jira ticket parsing', () => {
  it('splits on commas, spaces and newlines and keeps valid unique ids', () => {
    const parsed = parseJiraTicketIds('ABC-1, ABC-2\nABC-1  XYZ-9')
    expect(parsed.ids).toEqual(['ABC-1', 'ABC-2', 'XYZ-9'])
    expect(parsed.invalid).toEqual([])
  })

  it('reports the bad tokens', () => {
    const parsed = parseJiraTicketIds('ABC-1 nope abc-2 ABC-0')
    expect(parsed.ids).toEqual(['ABC-1'])
    expect(parsed.invalid).toEqual(['nope', 'abc-2', 'ABC-0'])
  })

  it('flags more than 50 tickets', () => {
    expect(jiraImportTooLarge(50)).toBe(false)
    expect(jiraImportTooLarge(51)).toBe(true)
  })
})
