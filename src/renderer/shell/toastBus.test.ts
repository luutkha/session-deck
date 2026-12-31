import { afterEach, describe, expect, it, vi } from 'vitest'
import { currentToasts, dismissToast, errorText, showToast, subscribeToasts, TOAST_MS } from './toastBus'

afterEach(() => { for (const t of currentToasts()) dismissToast(t.id); vi.useRealTimers() })

describe('toasts (D151)', () => {
  it('shows, keeps the last 3, and dismisses by id or after a while', () => {
    vi.useFakeTimers()
    const seen: number[] = []
    const stop = subscribeToasts(() => seen.push(currentToasts().length))
    const first = showToast('ok', 'a')
    showToast('ok', 'b'); showToast('error', 'c'); showToast('ok', 'd')
    expect(currentToasts().map((t) => t.text)).toEqual(['b', 'c', 'd'])
    dismissToast(first)
    vi.advanceTimersByTime(TOAST_MS + 1)
    expect(currentToasts().map((t) => t.text)).toEqual(['c'])
    vi.advanceTimersByTime(TOAST_MS)
    expect(currentToasts()).toEqual([])
    stop()
    expect(seen.length).toBeGreaterThan(3)
  })

  it('turns an IPC rejection into main\'s sentence', () => {
    expect(errorText(new Error("Error invoking remote method 'x:y': Error: Nope."))).toBe('Nope.')
    expect(errorText('plain')).toBe('plain')
  })
})
