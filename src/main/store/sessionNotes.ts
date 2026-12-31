import type { ChecklistItem, Id, NoteAuthor, NoteLink, QueuedPrompt, StoreData } from '../../shared/types'
import { QUEUE_MAX_ITEMS, QUEUE_TEXT_MAX } from '../../shared/types'
import { validateNextStep, validateNoteLinks } from '../../shared/noteDetails'
import { findSessionIndex } from './reducers'

/** D148: who wrote the notes and when (stamped by the store on every notes / next step / links write). */
export interface NoteMeta {
  readonly at: number
  readonly by: NoteAuthor
}

function freshnessFields(meta: NoteMeta | undefined): { readonly notesUpdatedAt?: number; readonly notesUpdatedBy?: NoteAuthor } {
  return meta === undefined ? {} : { notesUpdatedAt: meta.at, notesUpdatedBy: meta.by }
}

export const MAX_NOTES_LENGTH = 20000
export const MAX_CHECKLIST_ITEMS = 100
export const MAX_CHECKLIST_ID_LENGTH = 64
export const MAX_CHECKLIST_TEXT_LENGTH = 300

/** Returns the notes unchanged when valid; throws otherwise. Empty string is valid (it clears the notes). */
export function validateNotes(notes: unknown): string {
  if (typeof notes !== 'string') {
    throw new Error('Notes must be a string')
  }
  if (notes.length > MAX_NOTES_LENGTH) {
    throw new Error('Notes too long')
  }
  return notes
}

function invalidChecklist(reason: string): Error {
  return new Error(`Invalid checklist: ${reason}`)
}

/** Returns normalized items ({ id, text trimmed, done }) when valid; throws `Invalid checklist: <reason>` otherwise. */
export function validateChecklist(items: unknown): ChecklistItem[] {
  if (!Array.isArray(items)) {
    throw invalidChecklist('must be an array')
  }
  const list: unknown[] = items
  if (list.length > MAX_CHECKLIST_ITEMS) {
    throw invalidChecklist(`at most ${MAX_CHECKLIST_ITEMS} items`)
  }

  const seen = new Set<string>()
  return list.map((raw, index): ChecklistItem => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw invalidChecklist(`item ${index} must be an object`)
    }
    const obj = raw as Record<string, unknown>

    const id = obj.id
    if (typeof id !== 'string' || id.length === 0 || id.length > MAX_CHECKLIST_ID_LENGTH) {
      throw invalidChecklist(`item ${index} id must be a non-empty string up to ${MAX_CHECKLIST_ID_LENGTH} characters`)
    }
    if (seen.has(id)) {
      throw invalidChecklist(`duplicate id "${id}"`)
    }
    seen.add(id)

    if (typeof obj.text !== 'string') {
      throw invalidChecklist(`item ${index} text must be a string`)
    }
    const text = obj.text.trim()
    if (text.length < 1 || text.length > MAX_CHECKLIST_TEXT_LENGTH) {
      throw invalidChecklist(`item ${index} text must be 1 to ${MAX_CHECKLIST_TEXT_LENGTH} characters`)
    }

    if (typeof obj.done !== 'boolean') {
      throw invalidChecklist(`item ${index} done must be a boolean`)
    }

    return { id, text, done: obj.done }
  })
}

/** Sets (or, for an empty string, removes) the session's notes. Unknown session throws. meta records who wrote it and when (D148). */
export function setSessionNotes(data: StoreData, id: Id, notes: string, meta?: NoteMeta): StoreData {
  const index = findSessionIndex(data, id)
  const value = validateNotes(notes)
  const stamp = freshnessFields(meta)
  const sessions = data.sessions.map((s, i) => {
    if (i !== index) return s
    const { notes: _notes, ...rest } = s
    return value === '' ? { ...rest, ...stamp } : { ...rest, notes: value, ...stamp }
  })
  return { ...data, sessions }
}

/** D148: sets (or, for an empty line, removes) the session's Next step. Unknown session throws. */
export function setSessionNextStep(data: StoreData, id: Id, nextStep: string, meta?: NoteMeta): StoreData {
  const index = findSessionIndex(data, id)
  const value = validateNextStep(nextStep)
  const stamp = freshnessFields(meta)
  const sessions = data.sessions.map((s, i) => {
    if (i !== index) return s
    const { nextStep: _next, ...rest } = s
    return value === '' ? { ...rest, ...stamp } : { ...rest, nextStep: value, ...stamp }
  })
  return { ...data, sessions }
}

/** D148: sets (or, for an empty list, removes) the session's notes link chips. Unknown session throws. */
export function setSessionNoteLinks(data: StoreData, id: Id, links: unknown, meta?: NoteMeta): StoreData {
  const index = findSessionIndex(data, id)
  const normalized = validateNoteLinks(links) as readonly NoteLink[]
  const stamp = freshnessFields(meta)
  const sessions = data.sessions.map((s, i) => {
    if (i !== index) return s
    const { noteLinks: _links, ...rest } = s
    return normalized.length === 0 ? { ...rest, ...stamp } : { ...rest, noteLinks: normalized, ...stamp }
  })
  return { ...data, sessions }
}

function invalidQueue(reason: string): Error {
  return new Error(`Invalid queue: ${reason}`)
}

/** Returns normalized prompts ({ id, text trimmed, addedAt }) when valid; throws `Invalid queue: <reason>` otherwise. */
export function validateQueue(items: unknown): QueuedPrompt[] {
  if (!Array.isArray(items)) {
    throw invalidQueue('must be an array')
  }
  const list: unknown[] = items
  if (list.length > QUEUE_MAX_ITEMS) {
    throw invalidQueue(`at most ${QUEUE_MAX_ITEMS} prompts`)
  }
  const seen = new Set<string>()
  return list.map((raw, index): QueuedPrompt => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw invalidQueue(`prompt ${index} must be an object`)
    }
    const obj = raw as Record<string, unknown>
    const id = obj.id
    if (typeof id !== 'string' || id.length === 0 || id.length > MAX_CHECKLIST_ID_LENGTH) {
      throw invalidQueue(`prompt ${index} id must be a non-empty string up to ${MAX_CHECKLIST_ID_LENGTH} characters`)
    }
    if (seen.has(id)) {
      throw invalidQueue(`duplicate id "${id}"`)
    }
    seen.add(id)
    if (typeof obj.text !== 'string') {
      throw invalidQueue(`prompt ${index} text must be a string`)
    }
    const text = obj.text.trim()
    if (text.length < 1 || text.length > QUEUE_TEXT_MAX) {
      throw invalidQueue(`prompt ${index} text must be 1 to ${QUEUE_TEXT_MAX} characters`)
    }
    const addedAt = obj.addedAt
    if (typeof addedAt !== 'number' || !Number.isFinite(addedAt) || addedAt < 0) {
      throw invalidQueue(`prompt ${index} addedAt must be a non-negative number`)
    }
    return { id, text, addedAt }
  })
}

/** Sets (or, for an empty list, removes) the session's prompt queue. Unknown session throws. */
export function setSessionQueue(data: StoreData, id: Id, items: unknown): StoreData {
  const index = findSessionIndex(data, id)
  const normalized = validateQueue(items)
  const sessions = data.sessions.map((s, i) => {
    if (i !== index) return s
    const { queue: _queue, ...rest } = s
    return normalized.length === 0 ? rest : { ...rest, queue: normalized }
  })
  return { ...data, sessions }
}

/** Sets (or, for an empty list, removes) the session's checklist. Unknown session throws. */
export function setSessionChecklist(data: StoreData, id: Id, items: unknown): StoreData {
  const index = findSessionIndex(data, id)
  const normalized = validateChecklist(items)
  const sessions = data.sessions.map((s, i) => {
    if (i !== index) return s
    const { checklist: _checklist, ...rest } = s
    return normalized.length === 0 ? rest : { ...rest, checklist: normalized }
  })
  return { ...data, sessions }
}
