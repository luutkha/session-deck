import { useEffect, useRef } from 'react'
import { decideAppShortcut, type AppShortcutAction } from './appShortcuts'
import { readShortcutContext, toShortcutKeyEvent } from './useTabShortcuts'

export type AppShortcutHandlers = Readonly<Record<AppShortcutAction, () => void>>

/** Window-level capture hotkeys for layout / search / mode / session actions (D132). */
export function useAppShortcuts(handlers: AppShortcutHandlers): void {
  const handlersRef = useRef(handlers)
  useEffect((): void => {
    handlersRef.current = handlers
  })

  useEffect((): (() => void) => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const action = decideAppShortcut(toShortcutKeyEvent(event), readShortcutContext())
      if (action === null) return
      event.preventDefault()
      event.stopPropagation()
      handlersRef.current[action]()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return (): void => {
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [])
}
