// D123 (#33): the interface size (the whole window: sidebar, dialogs, text and terminals together), next to the
// terminal's own zoom (Settings > Terminal). Like the theme (D89) it is a renderer-local, per-viewer preference in
// localStorage, applied in every window before React paints and kept in sync across windows by the storage event.
// The page zoom itself is Electron's webFrame zoom (through the preload), which xterm measures correctly.
export const INTERFACE_ZOOM_KEY = 'sessiondeck.interfaceZoom'
export const DEFAULT_INTERFACE_ZOOM = 100
export const INTERFACE_ZOOM_CHOICES: readonly number[] = [80, 90, 100, 110, 125, 150]

export interface ZoomStorage {
  readonly getItem: (key: string) => string | null
  readonly setItem: (key: string, value: string) => void
}

function globalStorage(): ZoomStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** Only one of the offered sizes counts; anything else (old, hand-edited, broken) is 100 %. */
export function parseInterfaceZoom(raw: string | null): number {
  const value = Number(raw)
  return INTERFACE_ZOOM_CHOICES.includes(value) ? value : DEFAULT_INTERFACE_ZOOM
}

export function readInterfaceZoom(storage: ZoomStorage | null = globalStorage()): number {
  if (storage === null) return DEFAULT_INTERFACE_ZOOM
  try {
    return parseInterfaceZoom(storage.getItem(INTERFACE_ZOOM_KEY))
  } catch {
    return DEFAULT_INTERFACE_ZOOM
  }
}

/** Persists the size and tells this window's subscribers; a write failure still applies it in this window. */
export function writeInterfaceZoom(percent: number, storage: ZoomStorage | null = globalStorage()): void {
  const value = parseInterfaceZoom(String(percent))
  if (storage !== null) {
    try {
      storage.setItem(INTERFACE_ZOOM_KEY, String(value))
    } catch {
      // blocked or full: this window keeps it in memory
    }
  }
  notify(value)
}

/** Applies a size to this window (no-op where the preload bridge is missing, e.g. in unit tests). */
export function applyInterfaceZoom(percent: number, api: { setInterfaceZoom?: (factor: number) => void } | undefined = typeof window === 'undefined' ? undefined : window.api): void {
  try {
    api?.setInterfaceZoom?.(parseInterfaceZoom(String(percent)) / 100)
  } catch {
    // a window without the bridge keeps 100 %
  }
}

/** Snapshot for useSyncExternalStore. */
export function getInterfaceZoom(): number {
  return readInterfaceZoom()
}

const listeners = new Set<(percent: number) => void>()

function notify(percent: number): void {
  for (const listener of listeners) listener(percent)
}

let boundWindow: unknown = null

function bindStorage(): void {
  const target: unknown = typeof window === 'undefined' ? null : window
  if (target === null || target === boundWindow) return
  boundWindow = target
  try {
    (target as Window).addEventListener('storage', (event: StorageEvent): void => {
      if (event.key !== null && event.key !== INTERFACE_ZOOM_KEY) return
      notify(readInterfaceZoom())
    })
  } catch {
    // a stubbed window: local subscriptions still work
  }
}

/** Subscribes to local writes and to other windows' changes; returns an unsubscribe. */
export function subscribeInterfaceZoom(listener: (percent: number) => void): () => void {
  bindStorage()
  listeners.add(listener)
  return (): void => {
    listeners.delete(listener)
  }
}
