import { describe, expect, it } from 'vitest'
import { appendLessons, parseLessons, reportSummary } from './lessons'

describe('appendLessons / parseLessons', () => {
  it('writes a new file with the header and one "- " line per lesson', () => {
    const text = appendLessons(null, ['2026-11-29 [shop] Run the tests first.'], 200)
    expect(text).toBe('# Project memory (lessons from finished tasks)\n- 2026-11-29 [shop] Run the tests first.\n')
    expect(parseLessons(text)).toEqual(['2026-11-29 [shop] Run the tests first.'])
  })

  it('appends to the lessons of an existing file and reads them oldest first', () => {
    const first = appendLessons(null, ['first'], 200)
    const second = appendLessons(first, ['second'], 200)
    expect(parseLessons(second)).toEqual(['first', 'second'])
  })

  it('keeps one line per lesson and drops blank ones', () => {
    const text = appendLessons(null, ['  a\nlesson  with\nlines ', '   '], 200)
    expect(parseLessons(text)).toEqual(['a lesson with lines'])
  })

  it('keeps only the newest lessons and never duplicates the header', () => {
    const text = appendLessons(null, ['one', 'two', 'three'], 2)
    expect(text.split('\n').filter((line) => line.startsWith('# '))).toHaveLength(1)
    expect(parseLessons(text)).toEqual(['two', 'three'])
  })

  it('rebuilds the file from its lessons, so a hand edit cannot add a second header', () => {
    const handEdited = '# My own header\n- old lesson\n\nsome stray note\n- another lesson\n'
    const text = appendLessons(handEdited, ['new lesson'], 200)
    expect(text).toBe(
      '# Project memory (lessons from finished tasks)\n- old lesson\n- another lesson\n- new lesson\n'
    )
  })

  it('reads a missing or empty file as no lessons, and ignores lines that are not lessons', () => {
    expect(parseLessons(null)).toEqual([])
    expect(parseLessons('')).toEqual([])
    expect(parseLessons('# Header\n\nplain text\n* not a lesson\n- real one\n')).toEqual(['real one'])
  })
})

describe('reportSummary', () => {
  it('uses the first non-empty, non-heading lines as one plain line', () => {
    const markdown = [
      '# Report',
      '',
      '## What changed',
      '- Added the dark theme.',
      '- **Fixed** the settings toggle.',
      '',
      '## Tests',
      '48 unit tests pass.'
    ].join('\n')
    expect(reportSummary(markdown)).toBe(
      'Added the dark theme. Fixed the settings toggle. 48 unit tests pass.'
    )
  })

  it('is empty when the report is only headings, and capped at 300 characters', () => {
    expect(reportSummary('# Only\n## Headings')).toBe('')
    expect(reportSummary('x'.repeat(1000))).toHaveLength(300)
  })
})
