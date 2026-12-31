// D83: the renderer of a detached Changes window. Its request arrives in the launch argument
// (window.api.changesWindowRequest is non-null only here); the same ChangesPanel, hooks and git pieces as the
// Code side panel draw it in the wide split layout and keep it live. Nothing else from the app shell is mounted.
import { useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import { PanelRightClose } from 'lucide-react'
import { Button } from '../../components/ui/button'
import type { RuntimeState, StoreData } from '../../../shared/types'
import { ChangesPanel } from './ChangesPanel'
import { pickTarget, readRememberedTarget, rememberTarget, targetSessions, toTarget } from './windowTarget'

/** This window is not in the window registry, so store events do not reach it: it reads the sessions on a timer. */
const STORE_POLL_MS = 3000

const NO_REQUEST = 'This window has no worktree to show.'
const ATTACH_FAILED = 'Could not show these changes in the main window.'
export const CHANGES_WINDOW_FALLBACK_TITLE = 'Changes'

// The main process rejects with a readable Error; anything else still gets a useful line.
export function attachErrorText(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  // Electron wraps a rejected invoke as "Error invoking remote method 'channel': Error: <text>"; show only <text>.
  const text = message.replace(/^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/, '').trim()
  return text !== '' ? text : ATTACH_FAILED
}

export function ChangesWindow(): ReactElement {
  const launch = window.api?.changesWindowRequest ?? null
  const title = launch !== null && launch.title.trim() !== '' ? launch.title : CHANGES_WINDOW_FALLBACK_TITLE
  const [attaching, setAttaching] = useState(false)
  const [attachError, setAttachError] = useState<string | null>(null)
  // D151 (#3): which session of the worktree gets comments, reviews and fixes from this window.
  const [store, setStore] = useState<{ data: StoreData; runtime: readonly RuntimeState[] } | null>(null)
  const [chosen, setChosen] = useState<string | null>(() => (launch === null ? null : readRememberedTarget(launch.worktreeId)))
  useEffect((): (() => void) | undefined => {
    if (launch === null) return undefined
    let live = true
    const load = (): void => { window.api.getStore().then((next) => { if (live) setStore(next) }, () => undefined) }
    load()
    const timer = setInterval(load, STORE_POLL_MS)
    return (): void => { live = false; clearInterval(timer) }
  }, [launch])
  const sessions = useMemo(() => (launch === null ? [] : targetSessions(store?.data ?? null, launch.worktreeId)), [store, launch])
  const picked = pickTarget(sessions, chosen)
  const target = picked !== null && store !== null ? toTarget(picked, store.runtime) : undefined

  // Docking back hands the worktree to the main window, which closes this one; success needs no local state.
  async function dockBack(worktreeId: string): Promise<void> {
    setAttaching(true)
    setAttachError(null)
    try {
      await window.api.attachChanges(worktreeId)
    } catch (error) {
      setAttachError(attachErrorText(error))
    } finally {
      setAttaching(false)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-card text-foreground">
      {/* The window uses the hidden native title bar (36px overlay): this strip is the drag area and keeps
          the native min/max/close buttons clear of the header content. */}
      <header className="app-drag flex shrink-0 flex-col border-b border-sidebar-border">
        <div className="h-9" aria-hidden="true" />
        <div className="flex items-center gap-2 px-3 pb-2">
          <span
            data-changes-window-title=""
            className="min-w-0 flex-1 truncate text-xs font-medium text-foreground/90"
            title={title}
          >
            {title}
          </span>
          {launch !== null && sessions.length > 0 ? (
            <label className="app-no-drag flex items-center gap-1 text-[11px] text-muted-foreground">
              Send to
              <select
                data-changes-target=""
                aria-label="Session that gets comments, reviews and fixes"
                value={picked?.id ?? ''}
                className="max-w-48 truncate rounded border border-border bg-background px-1 py-0.5 text-[11px] text-foreground"
                onChange={(e): void => { setChosen(e.target.value); rememberTarget(launch.worktreeId, e.target.value) }}
              >
                {sessions.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
          ) : null}
          {launch !== null && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="app-no-drag text-[11px]"
              aria-label="Show these changes in the main window and close this window"
              data-changes-attach=""
              title="Show in the main window"
              disabled={attaching}
              onClick={(): void => {
                void dockBack(launch.worktreeId)
              }}
            >
              <PanelRightClose aria-hidden="true" />
              Dock back
            </Button>
          )}
        </div>
        {attachError !== null && (
          <p role="alert" data-changes-attach-error="" className="px-3 pb-2 text-xs text-destructive">
            {attachError}
          </p>
        )}
      </header>
      {launch === null ? (
        <p role="alert" className="px-3 py-2 text-xs text-destructive">
          {NO_REQUEST}
        </p>
      ) : (
        // D151 (#3): the picked session is the target (comments, Ask to review / fix); none = those stay off. No onDetach: already detached.
        <ChangesPanel worktreeId={launch.worktreeId} layout="split" className="min-h-0 flex-1" {...(target !== undefined ? { target } : {})} />
      )}
    </div>
  )
}
