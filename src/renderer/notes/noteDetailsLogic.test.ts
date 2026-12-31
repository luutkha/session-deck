import { describe, expect, it } from 'vitest'
import type { NoteLink, Session } from '../../shared/types'
import {
  agoLabel,
  handoffMarkdown,
  hasHandoffContent,
  isNotesStale,
  noteDetailsMatchQuery,
  noteFreshnessText,
  repoLabelFor,
  sameNoteChipData
} from './noteDetailsLogic'

const base: Session = { id: 's1', name: 'API', cwd: 'C:/work/api', groupId: null, statusId: null, order: 0, createdAt: 0, claudeArgs: [] }
const link = (id: string, extra: Partial<NoteLink> = {}): NoteLink => ({ id, kind: 'ticket', label: 'JIRA-142', url: 'https://acme.atlassian.net/browse/JIRA-142', ...extra })

describe('sameNoteChipData', () => {
  it('compares next step and every link field by value', () => {
    const a = { nextStep: 'Fix it', noteLinks: [link('a')] }
    expect(sameNoteChipData(a, { nextStep: 'Fix it', noteLinks: [link('a')] })).toBe(true)
    expect(sameNoteChipData(a, { nextStep: 'Other', noteLinks: [link('a')] })).toBe(false)
    expect(sameNoteChipData(a, { nextStep: 'Fix it', noteLinks: [link('a', { label: 'X' })] })).toBe(false)
    expect(sameNoteChipData(a, { nextStep: 'Fix it', noteLinks: [link('a'), link('b')] })).toBe(false)
    expect(sameNoteChipData({}, { nextStep: undefined, noteLinks: [] })).toBe(true)
  })
})

describe('freshness', () => {
  it('formats just now, minutes, hours and days with who wrote it', () => {
    expect(agoLabel(1000, 990)).toBe('just now')
    expect(agoLabel(1000_000, 1000_000 - 12 * 60_000)).toBe('12m ago')
    expect(agoLabel(1000_000, 1000_000 - 3 * 3600_000)).toBe('3h ago')
    expect(noteFreshnessText({ notesUpdatedAt: 1000_000 - 12 * 60_000, notesUpdatedBy: 'agent' }, 1000_000)).toBe('Updated by agent 12m ago')
    expect(noteFreshnessText({ notesUpdatedAt: 1000_000 - 1000, notesUpdatedBy: 'user' }, 1000_000)).toBe('Updated by you just now')
    expect(noteFreshnessText({ notesUpdatedAt: 1000_000, notesUpdatedBy: undefined }, 1000_000)).toBe('Updated by someone just now')
    expect(noteFreshnessText({ notesUpdatedBy: 'agent' }, 1000_000)).toBeNull()
  })

  it('marks notes stale when the session was active long after the notes were written', () => {
    expect(isNotesStale({ notesUpdatedAt: 1000, lastActiveAt: 1000 + 599_999 })).toBe(false)
    expect(isNotesStale({ notesUpdatedAt: 1000, lastActiveAt: 1000 + 600_000 })).toBe(true)
    expect(isNotesStale({ notesUpdatedAt: 1000, lastActiveAt: 1000 })).toBe(false)
    expect(isNotesStale({ lastActiveAt: 5000 })).toBe(false)
    expect(isNotesStale({ notesUpdatedAt: 1000 })).toBe(false)
  })
})

describe('noteDetailsMatchQuery', () => {
  it('matches next step, notes text, link labels, URLs, kinds and the ticket key', () => {
    const session = { nextStep: 'Rotate the MCP token', notes: 'Talked about cache warmup', noteLinks: [link('a', { label: 'JIRA-142' }), link('b', { kind: 'mr' as const, label: 'MR !87', url: 'https://gitlab.com/g/p/-/merge_requests/87' })] }
    expect(noteDetailsMatchQuery(session, 'mcp token')).toBe(true)
    expect(noteDetailsMatchQuery(session, 'CACHE')).toBe(true)
    expect(noteDetailsMatchQuery(session, 'jira-142')).toBe(true)
    expect(noteDetailsMatchQuery(session, 'merge_requests')).toBe(true)
    expect(noteDetailsMatchQuery(session, 'mr / pr')).toBe(true)
    expect(noteDetailsMatchQuery(session, 'missing')).toBe(false)
    expect(noteDetailsMatchQuery(session, '  ')).toBe(false)
  })
})

describe('handoff', () => {
  it('includes only the sections that have content', () => {
    const session: Session = {
      ...base,
      nextStep: 'Rotate the token',
      noteLinks: [link('a')],
      checklist: [{ id: 'c1', text: 'tests', done: true }, { id: 'c2', text: 'docs', done: false }],
      notes: 'line one'
    }
    expect(handoffMarkdown(session, 'feat/notes')).toBe([
      '# API',
      '',
      'Branch: feat/notes',
      'Folder: C:/work/api',
      'Next step: Rotate the token',
      '',
      '## Links',
      '- [Ticket] JIRA-142: https://acme.atlassian.net/browse/JIRA-142',
      '',
      '## Todo',
      '- [x] tests',
      '- [ ] docs',
      '',
      '## Notes',
      'line one',
      ''
    ].join('\n'))
    expect(handoffMarkdown(base, null)).toBe('# API\n\nFolder: C:/work/api\n')
  })

  it('knows when there is nothing to hand off', () => {
    expect(hasHandoffContent(base)).toBe(false)
    expect(hasHandoffContent({ ...base, nextStep: 'next' })).toBe(true)
    expect(hasHandoffContent({ ...base, noteLinks: [link('a')] })).toBe(true)
    expect(hasHandoffContent({ ...base, checklist: [{}] })).toBe(true)
    expect(hasHandoffContent({ ...base, notes: ' x ' })).toBe(true)
  })
})

describe('repoLabelFor', () => {
  const data = { repos: [{ id: 'r1', name: 'session-deck' }], worktrees: [{ id: 'w1', repoId: 'r1' }] }
  it('uses the repo name for a worktree session and the folder name otherwise', () => {
    expect(repoLabelFor({ cwd: 'C:/wt/feat', worktreeId: 'w1' }, data)).toBe('session-deck')
    expect(repoLabelFor({ cwd: 'C:/work/api' }, data)).toBe('api')
    expect(repoLabelFor({ cwd: 'C:/wt/feat', worktreeId: 'gone' }, data)).toBe('feat')
    expect(repoLabelFor({ cwd: 'C:/work/api' }, null)).toBe('api')
  })
})
