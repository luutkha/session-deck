// D123 (#30): a component that shows a command's key re-renders when the person changes it.
import { useSyncExternalStore } from 'react'
import { formatCombo, hintCombo, subscribeShortcuts, type ShortcutId } from './shortcutRegistry'

export function useShortcutHint(id: ShortcutId): string | null {
  return useSyncExternalStore(subscribeShortcuts, () => hintCombo(id), () => hintCombo(id))
}

/** "Cmd+Shift+N" split into its keys for the key-cap chips. */
export function comboParts(combo: string | null): readonly string[] {
  return combo === null ? [] : formatCombo(combo).split('+')
}
