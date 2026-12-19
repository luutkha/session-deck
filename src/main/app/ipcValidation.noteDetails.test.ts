import { describe, expect, it } from 'vitest'
import { asNextStep, asNoteLinks, asStatusUrls } from './ipcValidation'

const link = (extra: Record<string, unknown> = {}) => ({
  id: 'a',
  kind: 'ticket',
  label: 'JIRA-142',
  url: 'https://acme.atlassian.net/browse/JIRA-142',
  ...extra
})

describe('asNextStep', () => {
  it('cleans a line and accepts empty (clear)', () => {
    expect(asNextStep('  next\n step ')).toBe('next step')
    expect(asNextStep('')).toBe('')
  })

  it('rejects a non-string and an over-long line', () => {
    expect(() => asNextStep(null)).toThrow('Next step must be a string')
    expect(() => asNextStep('x'.repeat(301))).toThrow('Next step too long')
  })
})

describe('asNoteLinks', () => {
  it('returns normalized links', () => {
    expect(asNoteLinks([link({ label: ' JIRA-142 ' })])).toEqual([link()])
    expect(asNoteLinks([])).toEqual([])
  })

  it('rejects malformed payloads', () => {
    expect(() => asNoteLinks('x')).toThrow('Invalid links: must be an array')
    expect(() => asNoteLinks([link({ kind: 'nope' })])).toThrow('item 0 kind')
    expect(() => asNoteLinks([link({ url: 'javascript:alert(1)' })])).toThrow('URL must start with http')
  })
})

describe('asStatusUrls', () => {
  it('trims and returns http(s) URLs', () => {
    expect(asStatusUrls([' https://github.com/a/b/pull/1 ', 'https://gitlab.com/a/b/-/merge_requests/2'])).toEqual([
      'https://github.com/a/b/pull/1',
      'https://gitlab.com/a/b/-/merge_requests/2'
    ])
    expect(asStatusUrls([])).toEqual([])
  })

  it('rejects malformed payloads', () => {
    expect(() => asStatusUrls('x')).toThrow('Invalid urls: must be an array')
    expect(() => asStatusUrls(Array.from({ length: 21 }, (_, i) => `https://github.com/a/b/pull/${String(i + 1)}`))).toThrow('at most 20')
    expect(() => asStatusUrls([1])).toThrow('item 0 must be a string')
    expect(() => asStatusUrls([''])).toThrow('item 0 has a bad length')
    expect(() => asStatusUrls(['javascript:alert(1)'])).toThrow('item 0 must start with http')
  })
})
