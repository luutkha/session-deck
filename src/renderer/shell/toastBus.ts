// D123: short messages at the bottom of the window ("Saved to …", a failure). Any part of the renderer can show one.
export interface ToastAction {
  readonly label: string
  readonly run: () => void
}

export interface Toast {
  readonly id: number
  readonly kind: 'ok' | 'error'
  readonly text: string
  readonly action?: ToastAction
}

export const TOAST_MS = 7000
const MAX_TOASTS = 3

let toasts: readonly Toast[] = []
let nextId = 1
const listeners = new Set<() => void>()
const timers = new Map<number, ReturnType<typeof setTimeout>>()

function emit(): void {
  for (const listener of [...listeners]) listener()
}

export function showToast(kind: Toast['kind'], text: string, action?: ToastAction): number {
  const id = nextId++
  toasts = [...toasts, { id, kind, text, ...(action !== undefined ? { action } : {}) }].slice(-MAX_TOASTS)
  timers.set(id, setTimeout(() => dismissToast(id), kind === 'error' ? TOAST_MS * 2 : TOAST_MS))
  emit()
  return id
}

export function dismissToast(id: number): void {
  const timer = timers.get(id)
  if (timer !== undefined) clearTimeout(timer)
  timers.delete(id)
  if (!toasts.some((t) => t.id === id)) return
  toasts = toasts.filter((t) => t.id !== id)
  emit()
}

export function currentToasts(): readonly Toast[] {
  return toasts
}

export function subscribeToasts(listener: () => void): () => void {
  listeners.add(listener)
  return (): void => { listeners.delete(listener) }
}

/** An IPC rejection as the sentence main wrote. */
export function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/, '')
}
