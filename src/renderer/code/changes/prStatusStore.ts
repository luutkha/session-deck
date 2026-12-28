// D123: the PR status of each worktree, shared by every pill in the window. A mounted pill keeps its worktree polled
// (every 2 minutes, cached in main for 90 s); main pushes a changed result to every window.
import { useEffect, useSyncExternalStore } from 'react'
import type { Id, WorktreePrStatus } from '../../../shared/types'

export const PR_POLL_MS = 120_000

const latest = new Map<Id, WorktreePrStatus>()
const listeners = new Set<() => void>()
let unsubscribeEvents: (() => void) | null = null

export function publishPrStatus(status: WorktreePrStatus): void {
  const known = latest.get(status.worktreeId)
  if (known !== undefined && known.checkedAt > status.checkedAt) return
  latest.set(status.worktreeId, status)
  for (const listener of [...listeners]) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (unsubscribeEvents === null && typeof window !== 'undefined' && window.api?.onWorktreePr !== undefined) {
    unsubscribeEvents = window.api.onWorktreePr(publishPrStatus)
  }
  return (): void => {
    listeners.delete(listener)
  }
}

/** Asks main again now (after a push or on Refresh). */
export function refreshPrStatus(worktreeId: Id): void {
  window.api.worktreePrStatus(worktreeId).then(publishPrStatus, () => undefined)
}

export function useWorktreePr(worktreeId: Id | undefined): WorktreePrStatus | null {
  const status = useSyncExternalStore(subscribe, () => (worktreeId === undefined ? undefined : latest.get(worktreeId)), () => undefined)
  useEffect((): (() => void) | undefined => {
    if (worktreeId === undefined || window.api?.worktreePrStatus === undefined) return undefined
    let live = true
    const load = (): void => { window.api.worktreePrStatus(worktreeId, { allowCached: true }).then((next) => { if (live) publishPrStatus(next) }, () => undefined) }
    load()
    const timer = setInterval(load, PR_POLL_MS)
    return (): void => { live = false; clearInterval(timer) }
  }, [worktreeId])
  return status ?? null
}
