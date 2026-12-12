// D141: drafts that outlive a closed dialog. The New task form and the Setup draft used to live in always-mounted
// panels; in a dialog they unmount on close, so their state is kept here (module memory, this window only) and
// restored when the dialog opens again. Not persisted: an app restart starts clean, as before.

import { useCallback, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'

const kept = new Map<string, unknown>()

function read<T>(key: string, initial: T | (() => T)): T {
  if (kept.has(key)) return kept.get(key) as T
  const value = typeof initial === 'function' ? (initial as () => T)() : initial
  kept.set(key, value)
  return value
}

/** useState whose value survives unmounting; one key per field. */
export function useKeptState<T>(key: string, initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => read(key, initial))
  const set = useCallback<Dispatch<SetStateAction<T>>>(
    (next) => {
      setValue((previous) => {
        const resolved = typeof next === 'function' ? (next as (prev: T) => T)(previous) : next
        kept.set(key, resolved)
        return resolved
      })
    },
    [key]
  )
  return [value, set]
}

/** useRef whose `.current` survives unmounting (written through on every assignment). */
export function useKeptRef<T>(key: string, initial: T): MutableRefObject<T> {
  const ref = useRef<MutableRefObject<T> | null>(null)
  if (ref.current === null) {
    read(key, initial)
    ref.current = {
      get current(): T {
        return kept.get(key) as T
      },
      set current(value: T) {
        kept.set(key, value)
      }
    }
  }
  return ref.current
}

/** Forgets every kept draft (tests only). */
export function resetKeptStateForTests(): void {
  kept.clear()
}
