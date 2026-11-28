import { describe, expect, it } from 'vitest'
import {
  buildReleaseNotes,
  extractSection,
  RELEASE_NOTE_TEXT_MAX,
  type ReleaseNoteTask
} from './officeReleaseNotes'

/** Local midnight, so the date line is the same on every machine. */
const FROM = new Date(2026, 10, 1).getTime()
const TO = new Date(2026, 10, 30, 23, 59, 59).getTime()
const DAY = (dayOfMonth: number): number => new Date(2026, 10, dayOfMonth, 12).getTime()

function note(extra: Partial<ReleaseNoteTask> = {}): ReleaseNoteTask {
  return { id: 't1', title: 'Task', doneAt: DAY(15), report: 'Done.', ...extra }
}

describe('extractSection', () => {
  const markdown = [
    '# Report',
    '',
    '## Summary',
    '',
    'One line.',
    '',
    '### Detail',
    '',
    'More.',
    '',
    '## Next',
    '',
    'Other.'
  ].join('\n')

  it('returns the body up to the next heading of the same or a higher level', () => {
    expect(extractSection(markdown, ['Summary'])).toBe('One line.\n\n### Detail\n\nMore.')
    expect(extractSection(markdown, ['Next'])).toBe('Other.')
  })

  it('matches any heading level, case-insensitively', () => {
    expect(extractSection(markdown, ['summary'])).toBe('One line.\n\n### Detail\n\nMore.')
    expect(extractSection('### WHAT CHANGED\n\n- a', ['what changed'])).toBe('- a')
    expect(extractSection('# Changes\n\n- b\n\n# Later\n\nx', ['Changes'])).toBe('- b')
  })

  it('returns undefined for a missing heading or an empty body', () => {
    expect(extractSection(markdown, ['Nope'])).toBeUndefined()
    expect(extractSection('## Summary\n\n## Next\n\nx', ['Summary'])).toBeUndefined()
    expect(extractSection(markdown, [])).toBeUndefined()
  })
})

describe('buildReleaseNotes', () => {
  it('says so when nothing was finished in the range', () => {
    const text = buildReleaseNotes({ tasks: [], from: FROM, to: TO })
    expect(text).toBe('# Release notes\n\n2026-11-01 – 2026-11-30\n\nNo tasks were finished in this range.\n')
  })

  it('groups by repo, sorts the repos, puts Other last and the newest task first', () => {
    const tasks = [
      note({
        id: 'web-new',
        title: 'Add login',
        repoName: 'web',
        doneAt: DAY(20),
        report: '# Done\n\n## Summary\n\nLogin page shipped.\n\n## What changed\n\n- form\n- tests'
      }),
      note({
        id: 'web-old',
        title: 'Header',
        repoName: 'web',
        doneAt: DAY(10),
        report: '## Changes\n\nLogo.'
      }),
      note({
        id: 'api',
        title: 'Fix API',
        repoName: 'api',
        doneAt: DAY(15),
        report: '## Summary\n\nFaster now.'
      }),
      note({ id: 'other', title: 'Docs', doneAt: DAY(5), report: 'Just notes.' }),
      note({ id: 'late', title: 'Too late', repoName: 'web', doneAt: new Date(2026, 11, 2).getTime() })
    ]

    expect(buildReleaseNotes({ tasks, from: FROM, to: TO })).toBe(
      [
        '# Release notes',
        '',
        '2026-11-01 – 2026-11-30',
        '',
        '## api',
        '',
        '### Fix API',
        '',
        'Faster now.',
        '',
        '## web',
        '',
        '### Add login',
        '',
        'Login page shipped.',
        '',
        '#### What changed',
        '',
        '- form',
        '- tests',
        '',
        '### Header',
        '',
        'Logo.',
        '',
        '#### What changed',
        '',
        'Logo.',
        '',
        '## Other',
        '',
        '### Docs',
        '',
        'Just notes.',
        ''
      ].join('\n')
    )
  })

  it('sorts repo names without caring about case', () => {
    const tasks = [
      note({ id: 'w', repoName: 'web' }),
      note({ id: 'a', repoName: 'API' }),
      note({ id: 'b', repoName: 'beta' })
    ]
    const text = buildReleaseNotes({ tasks, from: FROM, to: TO })
    expect(text.indexOf('## API')).toBeLessThan(text.indexOf('## beta'))
    expect(text.indexOf('## beta')).toBeLessThan(text.indexOf('## web'))
  })

  it('takes the first paragraph outside a heading when there is no Summary section', () => {
    const tasks = [note({ report: '# Report\n\n## Notes\n\nFirst line\nstill the same paragraph.\n\nSecond one.' })]
    expect(buildReleaseNotes({ tasks, from: FROM, to: TO })).toContain(
      '### Task\n\nFirst line still the same paragraph.\n'
    )
  })

  it('caps one task’s text at RELEASE_NOTE_TEXT_MAX', () => {
    const tasks = [note({ report: 'x'.repeat(5000) })]
    const text = buildReleaseNotes({ tasks, from: FROM, to: TO })
    expect(text).toContain('x'.repeat(RELEASE_NOTE_TEXT_MAX))
    expect(text).not.toContain('x'.repeat(RELEASE_NOTE_TEXT_MAX + 1))
  })

  it('includes the range bounds and skips tasks just outside them', () => {
    const tasks = [
      note({ id: 'first', doneAt: FROM }),
      note({ id: 'last', doneAt: TO }),
      note({ id: 'before', doneAt: FROM - 1 }),
      note({ id: 'after', doneAt: TO + 1 })
    ]
    const text = buildReleaseNotes({ tasks, from: FROM, to: TO })
    expect(text).toContain('### Task\n\nDone.')
    expect(text.split('### ')).toHaveLength(3)
  })
})
