import { describe, expect, it } from 'vitest'
import type { StoreData } from '../../shared/types'
import { emptyStore } from './reducers'
import { parseStoreData } from './persistence'
import { setSessionNextStep, setSessionNoteLinks, setSessionNotes } from './sessionNotes'

const BASE_SESSION = {
  id: 's1',
  name: 'A',
  cwd: '/x',
  groupId: null,
  statusId: null,
  order: 0,
  createdAt: 1,
  claudeArgs: []
}

const link = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind: 'ticket',
  label: 'JIRA-142',
  url: 'https://acme.atlassian.net/browse/JIRA-142',
  ...extra
})

function storeWith(extra: Record<string, unknown> = {}): StoreData {
  return { ...emptyStore(), sessions: [{ ...BASE_SESSION, ...extra }] }
}

const META = { at: 5000, by: 'agent' as const }

describe('setSessionNextStep', () => {
  it('sets a cleaned line and stamps who wrote it and when', () => {
    const after = setSessionNextStep(storeWith(), 's1', '  Fix the\n token  ', META)
    expect(after.sessions[0]).toMatchObject({ nextStep: 'Fix the token', notesUpdatedAt: 5000, notesUpdatedBy: 'agent' })
  })

  it('clears the line on an empty string and still stamps the write', () => {
    const after = setSessionNextStep(storeWith({ nextStep: 'old', notesUpdatedAt: 1, notesUpdatedBy: 'user' }), 's1', '   ', META)
    expect(after.sessions[0]).not.toHaveProperty('nextStep')
    expect(after.sessions[0].notesUpdatedAt).toBe(5000)
    expect(after.sessions[0].notesUpdatedBy).toBe('agent')
  })

  it('leaves the freshness fields alone without meta and throws for an unknown session or a long line', () => {
    const after = setSessionNextStep(storeWith(), 's1', 'next')
    expect(after.sessions[0].nextStep).toBe('next')
    expect(after.sessions[0]).not.toHaveProperty('notesUpdatedAt')
    expect(() => setSessionNextStep(storeWith(), 'nope', 'x')).toThrow('Unknown session: nope')
    expect(() => setSessionNextStep(storeWith(), 's1', 'x'.repeat(301))).toThrow('Next step too long')
  })
})

describe('setSessionNoteLinks', () => {
  it('sets normalized links and clears them on an empty list', () => {
    const after = setSessionNoteLinks(storeWith(), 's1', [link('a', { label: ' JIRA-142 ' })], META)
    expect(after.sessions[0].noteLinks).toEqual([link('a')])
    expect(after.sessions[0]).toMatchObject({ notesUpdatedAt: 5000, notesUpdatedBy: 'agent' })
    const cleared = setSessionNoteLinks(after, 's1', [], META)
    expect(cleared.sessions[0]).not.toHaveProperty('noteLinks')
  })

  it('rejects an invalid list and an unknown session', () => {
    expect(() => setSessionNoteLinks(storeWith(), 's1', [link('a', { url: 'nope' })], META)).toThrow('Invalid links: item 0 URL must start with http')
    expect(() => setSessionNoteLinks(storeWith(), 'nope', [], META)).toThrow('Unknown session: nope')
  })
})

describe('setSessionNotes freshness', () => {
  it('stamps the write when meta is given', () => {
    const after = setSessionNotes(storeWith(), 's1', 'hello', META)
    expect(after.sessions[0]).toMatchObject({ notes: 'hello', notesUpdatedAt: 5000, notesUpdatedBy: 'agent' })
  })

  it('keeps the old behaviour when no meta is given', () => {
    const after = setSessionNotes(storeWith(), 's1', 'hello')
    expect(after.sessions[0]).not.toHaveProperty('notesUpdatedAt')
  })
})

describe('persistence: note details', () => {
  it('round trips next step, links and freshness', () => {
    const data = storeWith({
      nextStep: 'Fix the token',
      noteLinks: [link('a'), link('b', { kind: 'mr', label: 'MR !87', url: 'https://gitlab.com/g/p/-/merge_requests/87' })],
      notesUpdatedAt: 5000,
      notesUpdatedBy: 'agent'
    })
    const parsed = parseStoreData(JSON.parse(JSON.stringify(data)))
    expect(parsed.sessions[0]).toMatchObject(data.sessions[0])
  })

  it('drops invalid values without failing the file', () => {
    const file = {
      version: 1,
      sessions: [{
        ...BASE_SESSION,
        name: 'Kept',
        nextStep: 42,
        noteLinks: [link('a'), null, link('a'), link('b', { kind: 'nope' })],
        notesUpdatedAt: -1,
        notesUpdatedBy: 'robot'
      }],
      groups: [],
      statuses: [],
      groupOrder: []
    }
    const parsed = parseStoreData(file)
    expect(parsed.sessions[0].name).toBe('Kept')
    expect(parsed.sessions[0]).not.toHaveProperty('nextStep')
    expect(parsed.sessions[0].noteLinks).toEqual([link('a')])
    expect(parsed.sessions[0]).not.toHaveProperty('notesUpdatedAt')
    expect(parsed.sessions[0]).not.toHaveProperty('notesUpdatedBy')
  })

  it('drops an over-long or blank next step and an empty links list', () => {
    const file = {
      version: 1,
      sessions: [{ ...BASE_SESSION, nextStep: 'x'.repeat(301), noteLinks: [] }],
      groups: [],
      statuses: [],
      groupOrder: []
    }
    const parsed = parseStoreData(file)
    expect(parsed.sessions[0]).not.toHaveProperty('nextStep')
    expect(parsed.sessions[0]).not.toHaveProperty('noteLinks')
  })
})
