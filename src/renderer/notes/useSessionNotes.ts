import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChecklistItem, NoteLink, Session } from '../../shared/types'
import type { NoteLinkKind } from '../../shared/noteDetails'
import { cleanNextStep } from '../../shared/noteDetails'
import type { SessionActions } from '../state/useSessionStore'
import {
  addItem as addChecklistItem,
  clearDone as clearDoneItems,
  deleteItem as deleteChecklistItem,
  editItem as editChecklistItem,
  makeItemId,
  moveItem as moveChecklistItem,
  normalizeNotes,
  toggleItem as toggleChecklistItem,
  type MoveDirection
} from './checklistLogic'
import { createDebouncedSaver, type DebouncedSaver } from './debounce'
import { errorMessage } from '../../shared/guards'

/** Notes are saved this long after the last keystroke; blur / switch / unmount flush immediately. */
const NOTES_SAVE_DELAY_MS = 600

type NoteActions = Pick<SessionActions, 'setSessionNotes' | 'setSessionChecklist' | 'setSessionNextStep' | 'setSessionNoteLinks'>

/** D148: what Add link collects from the form; the hook assigns the id. */
export interface NewNoteLink {
  readonly kind: NoteLinkKind
  readonly label: string
  readonly url: string
}

export interface UseSessionNotesResult {
  readonly notes: string
  readonly checklist: readonly ChecklistItem[]
  readonly setNotes: (text: string) => void
  /** D148: the one-line Next step (debounced save like the notes text). */
  readonly nextStep: string
  readonly setNextStep: (text: string) => void
  /** D148: link chips; mutations save immediately like the checklist. */
  readonly links: readonly NoteLink[]
  readonly addLink: (input: NewNoteLink) => void
  readonly removeLink: (id: string) => void
  readonly addItem: (text: string) => void
  readonly toggle: (id: string) => void
  readonly edit: (id: string, text: string) => void
  readonly remove: (id: string) => void
  readonly move: (id: string, direction: MoveDirection) => void
  readonly clearDone: () => void
  readonly error: string | null
  readonly flush: () => Promise<void>
}

/**
 * Owns the local mirror of a session's notes, Next step, link chips and checklist. Text edits are debounced;
 * checklist and link mutations save immediately. Local state re-syncs when the session id changes or when the
 * stored value changes from outside (e.g. another window or the MCP agent). A failed save surfaces `error` and
 * keeps the local value so the user can retry.
 */
export function useSessionNotes(session: Session, actions: NoteActions): UseSessionNotesResult {
  const [notes, setNotesState] = useState<string>(() => normalizeNotes(session.notes ?? ''))
  const [nextStep, setNextStepState] = useState<string>(() => session.nextStep ?? '')
  const [links, setLinksState] = useState<readonly NoteLink[]>(() => session.noteLinks ?? [])
  const [checklist, setChecklistState] = useState<readonly ChecklistItem[]>(
    () => session.checklist ?? []
  )
  const [error, setError] = useState<string | null>(null)

  const sessionIdRef = useRef<string>(session.id)
  const notesRef = useRef<string>(notes)
  const nextStepRef = useRef<string>(nextStep)
  const linksRef = useRef<readonly NoteLink[]>(links)
  const checklistRef = useRef<readonly ChecklistItem[]>(checklist)
  const actionsRef = useRef<NoteActions>(actions)
  actionsRef.current = actions

  const inFlightRef = useRef<Promise<void>>(Promise.resolve())
  const nextStepInFlightRef = useRef<Promise<void>>(Promise.resolve())

  const saveNotes = useCallback((value: string): Promise<void> => {
    const id = sessionIdRef.current
    const promise = actionsRef.current.setSessionNotes(id, value).then(
      () => {
        setError(null)
      },
      (err: unknown) => {
        setError(errorMessage(err))
      }
    )
    inFlightRef.current = promise
    return promise
  }, [])

  const saveNotesRef = useRef<(value: string) => Promise<void>>(saveNotes)
  saveNotesRef.current = saveNotes

  const saverRef = useRef<DebouncedSaver<string> | null>(null)
  if (saverRef.current === null) {
    saverRef.current = createDebouncedSaver<string>(NOTES_SAVE_DELAY_MS, (value: string): void => {
      void saveNotesRef.current(value)
    })
  }

  const setNotes = useCallback((text: string): void => {
    const normalized = normalizeNotes(text)
    notesRef.current = normalized
    setNotesState(normalized)
    saverRef.current?.schedule(normalized)
  }, [])

  const saveNextStep = useCallback((value: string): Promise<void> => {
    const id = sessionIdRef.current
    const promise = actionsRef.current.setSessionNextStep(id, value).then(
      () => {
        setError(null)
      },
      (err: unknown) => {
        setError(errorMessage(err))
      }
    )
    nextStepInFlightRef.current = promise
    return promise
  }, [])

  const saveNextStepRef = useRef<(value: string) => Promise<void>>(saveNextStep)
  saveNextStepRef.current = saveNextStep

  const nextStepSaverRef = useRef<DebouncedSaver<string> | null>(null)
  if (nextStepSaverRef.current === null) {
    nextStepSaverRef.current = createDebouncedSaver<string>(NOTES_SAVE_DELAY_MS, (value: string): void => {
      void saveNextStepRef.current(value)
    })
  }

  const setNextStep = useCallback((text: string): void => {
    nextStepRef.current = text
    setNextStepState(text)
    nextStepSaverRef.current?.schedule(text)
  }, [])

  const flush = useCallback(async (): Promise<void> => {
    saverRef.current?.flush()
    nextStepSaverRef.current?.flush()
    await Promise.all([inFlightRef.current, nextStepInFlightRef.current])
  }, [])

  const persistChecklist = useCallback(
    (updater: (items: readonly ChecklistItem[]) => readonly ChecklistItem[]): void => {
      const next = updater(checklistRef.current)
      if (next === checklistRef.current) return
      checklistRef.current = next
      setChecklistState(next)
      const id = sessionIdRef.current
      void actionsRef.current.setSessionChecklist(id, next).then(
        () => {
          setError(null)
        },
        (err: unknown) => {
          setError(errorMessage(err))
        }
      )
    },
    []
  )

  const persistLinks = useCallback(
    (updater: (items: readonly NoteLink[]) => readonly NoteLink[]): void => {
      const next = updater(linksRef.current)
      if (next === linksRef.current) return
      linksRef.current = next
      setLinksState(next)
      const id = sessionIdRef.current
      void actionsRef.current.setSessionNoteLinks(id, next).then(
        () => {
          setError(null)
        },
        (err: unknown) => {
          setError(errorMessage(err))
        }
      )
    },
    []
  )

  const addLink = useCallback(
    (input: NewNoteLink): void => {
      persistLinks((items) => [
        ...items,
        { id: makeItemId(), kind: input.kind, label: input.label.trim(), url: input.url.trim() }
      ])
    },
    [persistLinks]
  )
  const removeLink = useCallback(
    (id: string): void => {
      persistLinks((items) => {
        const next = items.filter((link) => link.id !== id)
        return next.length === items.length ? items : next
      })
    },
    [persistLinks]
  )

  const addItem = useCallback(
    (text: string): void => {
      persistChecklist((items) => addChecklistItem(items, text, makeItemId))
    },
    [persistChecklist]
  )
  const toggle = useCallback(
    (id: string): void => {
      persistChecklist((items) => toggleChecklistItem(items, id))
    },
    [persistChecklist]
  )
  const edit = useCallback(
    (id: string, text: string): void => {
      persistChecklist((items) => editChecklistItem(items, id, text))
    },
    [persistChecklist]
  )
  const remove = useCallback(
    (id: string): void => {
      persistChecklist((items) => deleteChecklistItem(items, id))
    },
    [persistChecklist]
  )
  const move = useCallback(
    (id: string, direction: MoveDirection): void => {
      persistChecklist((items) => moveChecklistItem(items, id, direction))
    },
    [persistChecklist]
  )
  const clearDone = useCallback((): void => {
    persistChecklist((items) => clearDoneItems(items))
  }, [persistChecklist])

  // Session switch: flush the outgoing session (its id is still in the ref), then adopt the new one.
  useEffect(() => {
    sessionIdRef.current = session.id
    const nextNotes = normalizeNotes(session.notes ?? '')
    const nextChecklist = session.checklist ?? []
    const nextStepValue = session.nextStep ?? ''
    const nextLinks = session.noteLinks ?? []
    notesRef.current = nextNotes
    checklistRef.current = nextChecklist
    nextStepRef.current = nextStepValue
    linksRef.current = nextLinks
    setNotesState(nextNotes)
    setChecklistState(nextChecklist)
    setNextStepState(nextStepValue)
    setLinksState(nextLinks)
    setError(null)
    return () => {
      saverRef.current?.flush()
      nextStepSaverRef.current?.flush()
    }
  }, [session.id])

  // Adopt stored notes changed from outside (our own save makes the two equal, so this is a no-op).
  useEffect(() => {
    const stored = normalizeNotes(session.notes ?? '')
    if (stored !== notesRef.current) {
      notesRef.current = stored
      setNotesState(stored)
    }
  }, [session.notes])

  // Adopt a stored Next step changed from outside; our own save comes back cleaned, which must not fight the typist.
  useEffect(() => {
    const stored = session.nextStep ?? ''
    if (stored !== nextStepRef.current && cleanNextStep(stored) !== cleanNextStep(nextStepRef.current)) {
      nextStepRef.current = stored
      setNextStepState(stored)
    }
  }, [session.nextStep])

  // Adopt stored links changed from outside.
  useEffect(() => {
    const stored = session.noteLinks ?? []
    if (stored !== linksRef.current) {
      linksRef.current = stored
      setLinksState(stored)
    }
  }, [session.noteLinks])

  // Adopt a stored checklist changed from outside.
  useEffect(() => {
    const stored = session.checklist ?? []
    if (stored !== checklistRef.current) {
      checklistRef.current = stored
      setChecklistState(stored)
    }
  }, [session.checklist])

  return {
    notes,
    checklist,
    setNotes,
    nextStep,
    setNextStep,
    links,
    addLink,
    removeLink,
    addItem,
    toggle,
    edit,
    remove,
    move,
    clearDone,
    error,
    flush
  }
}
