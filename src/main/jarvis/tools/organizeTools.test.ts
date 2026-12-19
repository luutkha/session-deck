// The Jarvis tools that organise a session (D53/D148): the next step, the link chips and the notes.
import { describe, expect, it } from 'vitest'
import { organizeTools } from './organizeTools'
import { session, setupWith } from './testHelpers'

const setup = setupWith(organizeTools)

describe('note details tools (D148)', () => {
  it('set_next_step sets and clears the line as the agent; undo restores the previous one', async () => {
    const { call, store } = setup([session('a', 'API', { nextStep: 'old step' })])
    expect(await call('set_next_step', { session: 'API', text: '  Fix the\n token  ' })).toBe('Next step of "API": Fix the token')
    expect(store.setSessionNextStep).toHaveBeenCalledWith('a', '  Fix the\n token  ', 'agent')
    expect(await call('get_session_notes', { session: 'API' })).toContain('Next step: Fix the token')
    await call('undo_last_action', {})
    expect(store.setSessionNextStep).toHaveBeenLastCalledWith('a', 'old step', 'agent')
    expect(await call('set_next_step', { session: 'API', text: '   ' })).toBe('Cleared the next step of "API".')
    await expect(call('set_next_step', { session: 'API', text: 'x'.repeat(301) })).rejects.toThrow('Next step too long')
    await expect(call('set_next_step', { session: 'API', text: 5 })).rejects.toThrow('"text" must be a string')
  })

  it('set_note_links guesses kinds, stores links as the agent, clears them and refuses bad input', async () => {
    const { call, store } = setup([session('a', 'API')])
    const links = [
      { label: 'JIRA-142', url: 'https://acme.atlassian.net/browse/JIRA-142' },
      { label: 'MR !87', url: 'https://gitlab.com/g/p/-/merge_requests/87' },
      { label: 'src/index.ts:12', url: 'src/index.ts:12' }
    ]
    expect(await call('set_note_links', { session: 'API', links })).toBe('Set 3 link(s) on "API": JIRA-142 (ticket), MR !87 (mr), src/index.ts:12 (file).')
    const saved = store.setSessionNoteLinks.mock.calls[0][1]
    expect(saved.map((link) => link.kind)).toEqual(['ticket', 'mr', 'file'])
    expect(store.setSessionNoteLinks).toHaveBeenCalledWith('a', saved, 'agent')
    const text = await call('get_session_notes', { session: 'API' })
    expect(text).toContain('- [ticket] JIRA-142: https://acme.atlassian.net/browse/JIRA-142')
    expect(text).toContain('- [mr] MR !87: https://gitlab.com/g/p/-/merge_requests/87')
    expect(await call('set_note_links', { session: 'API', links: [] })).toBe('Cleared the links of "API".')
    await expect(call('set_note_links', { session: 'API', links: [{ label: 'X', url: 'not-a-url', kind: 'doc' }] })).rejects.toThrow('item 0 URL must start with http')
    await expect(call('set_note_links', { session: 'API', links: 'x' })).rejects.toThrow('"links" must be a list')
    await expect(call('set_note_links', { session: 'API', links: [{ label: 'T', url: 'https://x.test/a', kind: 'nope' }] })).rejects.toThrow('item 0 kind')
  })

  it('get_session_notes lists next step, links, checklist, notes and freshness', async () => {
    const { call } = setup([
      session('a', 'API', {
        nextStep: 'Rotate the token',
        noteLinks: [{ id: 'l1', kind: 'ticket', label: 'JIRA-142', url: 'https://acme.atlassian.net/browse/JIRA-142' }],
        checklist: [
          { id: 'c1', text: 'tests', done: true },
          { id: 'c2', text: 'docs', done: false }
        ],
        notes: 'line one',
        notesUpdatedAt: 100_000 - 5 * 60_000,
        notesUpdatedBy: 'agent'
      })
    ])
    const text = await call('get_session_notes', { session: 'API' })
    expect(text).toContain('Next step: Rotate the token')
    expect(text).toContain('Links (1):')
    expect(text).toContain('- [ticket] JIRA-142: https://acme.atlassian.net/browse/JIRA-142')
    expect(text).toContain('Checklist (1/2 done):')
    expect(text).toContain('1. [x] tests')
    expect(text).toContain('2. [ ] docs')
    expect(text).toContain('Notes: line one')
    expect(text).toContain('Updated by agent 5 min ago.')
    const empty = setup([session('b', 'Web')])
    expect(await empty.call('get_session_notes', { session: 'Web' })).toContain('Next step: (none)')
    expect(await empty.call('get_session_notes', { session: 'Web' })).toContain('Links: (none)')
  })

  it('list_sessions shows the next step preview (D148)', async () => {
    const { call } = setup([session('a', 'API', { nextStep: 'Fix the token' })])
    expect(await call('list_sessions')).toContain('next step: "Fix the token"')
  })
})
