// Office mode (D103): unit tests for the knowledge hub.

import { describe, expect, it } from 'vitest'
import { consultedLabel, knowledgeFor } from './knowledge'
import { makeKnowledge } from './testHelpers'

describe('knowledgeFor', () => {
  it('finds the build of a repo folder', () => {
    const entries = [makeKnowledge({ folder: 'C:\\work\\app' }), makeKnowledge({ folder: 'D:\\other' })]
    expect(knowledgeFor(entries, 'C:\\work\\app')?.folder).toBe('C:\\work\\app')
  })

  it('matches the way Windows compares folders: case and a trailing separator do not matter', () => {
    const entries = [makeKnowledge({ folder: 'C:\\Work\\App\\' })]
    expect(knowledgeFor(entries, 'c:\\work\\app')).toBe(entries[0])
    expect(knowledgeFor(entries, 'C:\\WORK\\APP\\\\')).toBe(entries[0])
  })

  it('is undefined when the folder was never built', () => {
    expect(knowledgeFor([makeKnowledge()], 'D:\\other')).toBeUndefined()
    expect(knowledgeFor([], 'C:\\work\\app')).toBeUndefined()
    expect(knowledgeFor([makeKnowledge({ folder: '  ' })], '   ')).toBeUndefined()
  })
})

describe('consultedLabel', () => {
  it('is null when nobody was asked, so the card stays small', () => {
    expect(consultedLabel(undefined)).toBeNull()
    expect(consultedLabel([])).toBeNull()
  })

  it('upper-cases the role ids when the office has no titles to pass', () => {
    expect(consultedLabel(['ba', 'sa'])).toBe('Asked: BA, SA')
    expect(consultedLabel(['tester'])).toBe('Asked: TESTER')
    expect(consultedLabel(['custom-ux'])).toBe('Asked: CUSTOM-UX')
  })

  it('prefers the titles passed in, and falls back per role', () => {
    expect(consultedLabel(['ba', 'custom-ux'], { ba: 'Business Analyst', 'custom-ux': 'UX Expert' })).toBe(
      'Asked: Business Analyst, UX Expert'
    )
    expect(consultedLabel(['ba', 'sa'], { ba: ' Business Analyst ' })).toBe('Asked: Business Analyst, SA')
    expect(consultedLabel(['ba'], { ba: '   ' })).toBe('Asked: BA')
  })
})
