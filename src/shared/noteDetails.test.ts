import { describe, expect, it } from 'vitest'
import {
  NOTE_LINKS_MAX,
  NOTE_LINK_LABEL_MAX,
  NOTE_LINK_URL_MAX,
  NOTE_NEXT_STEP_MAX,
  NOTE_STALE_MS,
  cleanNextStep,
  guessLinkKind,
  isHttpUrl,
  isNoteFilePath,
  isNoteLinkKind,
  noteLinkValueProblem,
  parseStoredNoteLinks,
  ticketKeyFromText,
  ticketKeyOf,
  validateNextStep,
  validateNoteLinks
} from './noteDetails'

const link = (id: string, extra: Record<string, unknown> = {}) => ({ id, kind: 'ticket', label: 'JIRA-142', url: 'https://acme.atlassian.net/browse/JIRA-142', ...extra })

describe('cleanNextStep / validateNextStep', () => {
  it('collapses whitespace runs, including newlines, and trims', () => {
    expect(cleanNextStep('  Fix the\r\n token\t rotation  ')).toBe('Fix the token rotation')
  })

  it('accepts an empty line (clears) and refuses an over-long one', () => {
    expect(validateNextStep('')).toBe('')
    expect(validateNextStep('  next  ')).toBe('next')
    expect(() => validateNextStep('x'.repeat(NOTE_NEXT_STEP_MAX + 1))).toThrow(`max ${NOTE_NEXT_STEP_MAX}`)
    expect(() => validateNextStep(42)).toThrow('must be a string')
  })
})

describe('isHttpUrl / isNoteFilePath / noteLinkValueProblem', () => {
  it('accepts only http(s) URLs with a host and no spaces', () => {
    expect(isHttpUrl('https://github.com/acme/app/pull/12')).toBe(true)
    expect(isHttpUrl('http://localhost:3000/preview')).toBe(true)
    expect(isHttpUrl('ftp://example.com')).toBe(false)
    expect(isHttpUrl('https://')).toBe(false)
    expect(isHttpUrl('https://example.com/a b')).toBe(false)
    expect(isHttpUrl('javascript:alert(1)')).toBe(false)
    expect(isHttpUrl('https://x.test/' + 'a'.repeat(NOTE_LINK_URL_MAX))).toBe(false)
  })

  it('treats a file link as a path, never a URL', () => {
    expect(isNoteFilePath('src/main/index.ts:42')).toBe(true)
    expect(isNoteFilePath('C:\\docs\\My Report.pdf')).toBe(true)
    expect(isNoteFilePath('')).toBe(false)
    expect(isNoteFilePath('https://example.com/x')).toBe(false)
    expect(isNoteFilePath('a\nb')).toBe(false)
  })

  it('checks a value against its kind', () => {
    expect(noteLinkValueProblem('ticket', 'https://acme.atlassian.net/browse/JIRA-142')).toBeNull()
    expect(noteLinkValueProblem('ticket', 'JIRA-142')).toContain('http')
    expect(noteLinkValueProblem('file', 'src/index.ts')).toBeNull()
    expect(noteLinkValueProblem('file', 'https://example.com')).toContain('File path')
  })
})

describe('guessLinkKind', () => {
  it('recognises tickets, MRs/PRs, docs, CI, previews, logs and files', () => {
    expect(guessLinkKind('https://acme.atlassian.net/browse/JIRA-142')).toBe('ticket')
    expect(guessLinkKind('https://acme.atlassian.net/jira/software/projects/X?selectedIssue=ABC-7')).toBe('ticket')
    expect(guessLinkKind('https://linear.app/acme/issue/ENG-12/fix')).toBe('ticket')
    expect(guessLinkKind('https://github.com/acme/app/issues/9')).toBe('ticket')
    expect(guessLinkKind('https://github.com/acme/app/pull/12')).toBe('mr')
    expect(guessLinkKind('https://gitlab.com/group/app/-/merge_requests/87')).toBe('mr')
    expect(guessLinkKind('https://gitlab.com/group/app/-/pipelines/99')).toBe('ci')
    expect(guessLinkKind('https://github.com/acme/app/actions/runs/5')).toBe('ci')
    expect(guessLinkKind('https://acme.atlassian.net/wiki/spaces/ENG/pages/1')).toBe('doc')
    expect(guessLinkKind('https://www.figma.com/file/abc')).toBe('doc')
    expect(guessLinkKind('https://acme.sentry.io/issues/123')).toBe('log')
    expect(guessLinkKind('https://app-xyz.vercel.app/')).toBe('preview')
    expect(guessLinkKind('https://example.com/whatever')).toBe('other')
    expect(guessLinkKind('src/main/index.ts')).toBe('file')
    expect(guessLinkKind('  ')).toBe('other')
  })
})

describe('ticket keys', () => {
  it('reads a key from /browse/, selectedIssue=, an encoded URL and plain text', () => {
    expect(ticketKeyFromText('https://acme.atlassian.net/browse/JIRA-142')).toBe('JIRA-142')
    expect(ticketKeyFromText('https://acme.atlassian.net/x?selectedIssue=ABC-7')).toBe('ABC-7')
    expect(ticketKeyFromText('https://acme.atlassian.net/browse/SHGHL-4507%20x')).toBe('SHGHL-4507')
    expect(ticketKeyFromText('ticket JIRA-142 follow-up')).toBe('JIRA-142')
    expect(ticketKeyFromText('https://example.com/no-key')).toBeNull()
  })

  it('prefers a ticket-kind link and returns null when there is none', () => {
    expect(ticketKeyOf({ noteLinks: [link('a'), link('b', { label: 'Other', url: 'https://github.com/acme/app/pull/1', kind: 'mr' })] })).toBe('JIRA-142')
    expect(ticketKeyOf({ noteLinks: [link('b', { kind: 'mr', label: 'PR 1', url: 'https://github.com/acme/app/pull/1' })] })).toBeNull()
    expect(ticketKeyOf({})).toBeNull()
  })
})

describe('validateNoteLinks', () => {
  it('returns trimmed links and accepts an empty list', () => {
    expect(validateNoteLinks([link('a', { label: '  JIRA-142 ', url: ' https://acme.atlassian.net/browse/JIRA-142 ' })])).toEqual([link('a')])
    expect(validateNoteLinks([])).toEqual([])
  })

  it('refuses bad shapes, duplicate ids, over-long labels and bad values', () => {
    expect(() => validateNoteLinks('x')).toThrow('Invalid links: must be an array')
    expect(() => validateNoteLinks(Array.from({ length: NOTE_LINKS_MAX + 1 }, (_, i) => link(`l${i}`)))).toThrow(`at most ${NOTE_LINKS_MAX}`)
    expect(() => validateNoteLinks([null])).toThrow('item 0 must be an object')
    expect(() => validateNoteLinks([link('')])).toThrow('item 0 id')
    expect(() => validateNoteLinks([link('a'), link('a')])).toThrow('duplicate id')
    expect(() => validateNoteLinks([link('a', { kind: 'nope' })])).toThrow('item 0 kind must be one of')
    expect(() => validateNoteLinks([link('a', { label: ' ' })])).toThrow(`label must be 1 to ${NOTE_LINK_LABEL_MAX}`)
    expect(() => validateNoteLinks([link('a', { label: 'y'.repeat(NOTE_LINK_LABEL_MAX + 1) })])).toThrow('label must be')
    expect(() => validateNoteLinks([link('a', { url: 'not a url' })])).toThrow('item 0 URL must start with http')
    expect(() => validateNoteLinks([link('a', { kind: 'file', url: 'https://x.test' })])).toThrow('item 0 File path')
    expect(isNoteLinkKind('ticket')).toBe(true)
    expect(isNoteLinkKind('nope')).toBe(false)
  })
})

describe('parseStoredNoteLinks', () => {
  it('keeps valid items and drops bad ones instead of failing', () => {
    expect(parseStoredNoteLinks(undefined)).toBeUndefined()
    expect(parseStoredNoteLinks('x')).toBeUndefined()
    expect(parseStoredNoteLinks([])).toBeUndefined()
    expect(parseStoredNoteLinks([link('a'), null, link('a'), link('b', { kind: 'nope' }), link('c', { url: 'ftp://x' }), link('d', { kind: 'mr', label: 'PR', url: 'https://github.com/a/b/pull/2' })])).toEqual([
      link('a'),
      link('d', { kind: 'mr', label: 'PR', url: 'https://github.com/a/b/pull/2' })
    ])
  })

  it('caps the list at the limit', () => {
    const many = Array.from({ length: NOTE_LINKS_MAX + 5 }, (_, i) => link(`l${i}`))
    expect(parseStoredNoteLinks(many)).toHaveLength(NOTE_LINKS_MAX)
  })
})

describe('NOTE_STALE_MS', () => {
  it('is ten minutes', () => {
    expect(NOTE_STALE_MS).toBe(600_000)
  })
})
