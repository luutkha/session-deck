/**
 * Primary shortcut modifier: Ctrl on Windows/Linux, Cmd on Mac.
 * Exactly one of ctrl/meta (not both, not Alt) — so each platform's usual key works
 * and Ctrl+… still works on Mac when the docs say Ctrl.
 */
export function hasPrimaryMod(event: {
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly altKey?: boolean
}): boolean {
  if (event.altKey === true) {
    return false
  }
  return event.ctrlKey !== event.metaKey
}
