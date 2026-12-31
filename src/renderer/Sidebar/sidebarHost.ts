// D154: what the horizontal tab menu asks of the sidebar on screen. Removing a session needs the sidebar's own
// confirm dialog, and "New group…" its inline group rename, so the visible sidebar (Ops or Code) registers here and
// the tab menu goes through it. The sidebar stays mounted while it is collapsed, so this works with it hidden too.
import type { Id } from '../../shared/types'

export interface SidebarHost {
  readonly requestRemoveSession: (id: Id) => void
  /** Absent = the sidebar has no groups (Code mode). */
  readonly createGroupAndMove?: (id: Id) => void
}

let host: SidebarHost | null = null

/** The sidebar calls this when it mounts; the returned function unregisters it (only if it is still the one). */
export function registerSidebarHost(next: SidebarHost): () => void {
  host = next
  return (): void => {
    if (host === next) host = null
  }
}

export function sidebarHost(): SidebarHost | null {
  return host
}
