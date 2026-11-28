// Office mode (D101): the Office screen's data hook. Loads the snapshot once, follows main's pushes and runs the
// screen's six actions with ONE busy flag and ONE plain error message. No state is set after unmount.

import { useCallback, useEffect, useRef, useState } from 'react'
import type { OfficeSettingsFile, OfficeSnapshot } from '../../shared/officeTypes'
import { errorMessage } from '../../shared/guards'

export interface UseOfficeResult {
  readonly snapshot: OfficeSnapshot | null
  readonly error: string | null
  readonly busy: boolean
  readonly startAdvisors: () => Promise<void>
  readonly createDeveloper: (name: string, worktreeId: string | null) => Promise<void>
  readonly answerQuestion: (id: string, answer: string) => Promise<void>
  readonly saveSettings: (settings: OfficeSettingsFile) => Promise<void>
  readonly submitTask: (title: string, description: string) => Promise<void>
}

/** A thrown value must always read as a sentence in the banner, even when it carried no message. */
function plainError(error: unknown): string {
  const message = errorMessage(error).trim()
  return message.length > 0 ? message : 'The office action failed.'
}

export function useOffice(): UseOfficeResult {
  const [snapshot, setSnapshot] = useState<OfficeSnapshot | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<boolean>(false)
  // A ref, not state: the async callbacks must see the current value without being recreated on every change.
  const mounted = useRef<boolean>(false)
  // Actions can overlap (click plus a push); count them so busy only drops when the last one settles.
  const pending = useRef<number>(0)

  useEffect((): (() => void) => {
    mounted.current = true
    let unsubscribe: (() => void) | undefined

    void window.api.officeState().then(
      (next: OfficeSnapshot): void => {
        if (mounted.current) setSnapshot(next)
      },
      (err: unknown): void => {
        if (mounted.current) setError(plainError(err))
      }
    )

    try {
      unsubscribe = window.api.onOfficeChanged((next: OfficeSnapshot): void => {
        if (!mounted.current) return
        setSnapshot(next)
        // A push means main could complete the last action or another window did: the error is stale now.
        setError(null)
      })
    } catch (err: unknown) {
      if (mounted.current) setError(plainError(err))
    }

    return (): void => {
      mounted.current = false
      if (unsubscribe !== undefined) unsubscribe()
    }
  }, [])

  const run = useCallback(async (call: () => Promise<OfficeSnapshot>): Promise<void> => {
    pending.current += 1
    if (mounted.current) setBusy(true)
    try {
      const next = await call()
      if (mounted.current) {
        setSnapshot(next)
        setError(null)
      }
    } catch (err: unknown) {
      if (mounted.current) setError(plainError(err))
    } finally {
      pending.current -= 1
      if (mounted.current) setBusy(pending.current > 0)
    }
  }, [])

  const startAdvisors = useCallback(
    (): Promise<void> => run(() => window.api.officeStartAdvisors()),
    [run]
  )
  const createDeveloper = useCallback(
    (name: string, worktreeId: string | null): Promise<void> =>
      run(() => window.api.officeCreateDeveloper(name, worktreeId)),
    [run]
  )
  const answerQuestion = useCallback(
    (id: string, answer: string): Promise<void> =>
      run(() => window.api.officeAnswerQuestion(id, answer)),
    [run]
  )
  const saveSettings = useCallback(
    (settings: OfficeSettingsFile): Promise<void> =>
      run(() => window.api.officeSetSettings(settings)),
    [run]
  )
  const submitTask = useCallback(
    (title: string, description: string): Promise<void> =>
      run(() => window.api.officeSubmitTask(title, description)),
    [run]
  )

  return {
    snapshot,
    error,
    busy,
    startAdvisors,
    createDeveloper,
    answerQuestion,
    saveSettings,
    submitTask
  }
}
