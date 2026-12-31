// D154: the horizontal tab's right-click menu has the sidebar card's session rows (then its own tab rows). This builds
// those rows for one session from the latest store and runtime, the same way the Ops sidebar row and the Code sidebar
// row do. It is read when the menu opens, so the memoized tabs never re-render for it.
import type { Id, RuntimeState, StoreData, UiMode } from '../../shared/types'
import type { SessionActions } from '../state/useSessionStore'
import type { SessionMenuItemsProps } from '../Sidebar/SessionContextMenu'
import { canMoveToCode } from '../Sidebar/SessionCard'
import { toggleRead } from '../attention/needsYou'
import { canKeepCache } from '../../shared/keepCache'
import { sidebarHost } from '../Sidebar/sidebarHost'

export interface TabSessionMenuContext {
  readonly data: StoreData
  readonly runtime: ReadonlyMap<Id, RuntimeState>
  readonly mode: UiMode
  readonly actions: Pick<SessionActions, 'setSessionStatus' | 'moveSession'>
  readonly wake: (id: Id) => void
  readonly forkSession?: (id: Id) => void
  readonly viewChanges?: (id: Id) => void
  /** Ops mode only (as in the sidebar): an Ops session moves into a new worktree. */
  readonly moveToCode?: (id: Id) => void
}

export interface TabSessionMenu {
  /** null = the session is gone (the menu then shows the tab rows only). */
  readonly items: (id: Id, handlers: { readonly startRename: () => void; readonly close: () => void }) => SessionMenuItemsProps | null
}

const ignore = (promise: Promise<unknown>): void => {
  promise.catch((): void => undefined)
}

export function buildTabSessionItems(
  ctx: TabSessionMenuContext,
  id: Id,
  handlers: { readonly startRename: () => void; readonly close: () => void }
): SessionMenuItemsProps | null {
  const session = ctx.data.sessions.find((s) => s.id === id)
  if (session === undefined) return null
  const state = ctx.runtime.get(id)
  const code = ctx.mode === 'code'
  const host = sidebarHost()
  const groups = code ? [] : ctx.data.groups
  const movable = !code && ctx.moveToCode !== undefined && canMoveToCode(session)
  return {
    statuses: ctx.data.statuses,
    groups,
    sleeping: state?.sleeping === true,
    canSleep: state !== undefined && state.run === 'running' && state.sleeping !== true,
    keepAwake: session.keepAwake === true,
    keepCache: session.keepCache === true,
    attention: state?.attention ?? null,
    onToggleRead: (): void => toggleRead(id, ctx.runtime.get(id)?.attention ?? null),
    onToggleKeepAwake: (): void => ignore(window.api.setKeepAwake(id, session.keepAwake !== true)),
    onToggleKeepCache: canKeepCache(session) ? (): void => ignore(window.api.setKeepCache(id, session.keepCache !== true)) : undefined,
    onSleep: (): void => ignore(window.api.sleepSession(id)),
    onWake: (): void => ctx.wake(id),
    onRename: handlers.startRename,
    onSetStatus: (statusId): void => ignore(ctx.actions.setSessionStatus(id, statusId)),
    // Like the sidebar: a moved session goes to the end of its new group.
    onMoveToGroup: (groupId): void => {
      if (code) return
      const index = ctx.data.sessions.filter((s) => s.groupId === groupId && s.id !== id && s.closedAt === undefined).length
      ignore(ctx.actions.moveSession(id, groupId, index))
    },
    onNewGroupAndMove: (): void => host?.createGroupAndMove?.(id),
    onCloseSession: handlers.close,
    onRemoveSession: (): void => host?.requestRemoveSession(id),
    onFork: ctx.forkSession !== undefined && (session.agent ?? 'claude') !== 'shell' ? (): void => ctx.forkSession?.(id) : undefined,
    onViewChanges: code && ctx.viewChanges !== undefined && session.worktreeId !== undefined ? (): void => ctx.viewChanges?.(id) : undefined,
    moveToCodeId: movable ? id : undefined,
    onMoveToCode: movable ? (target): void => ctx.moveToCode?.(target) : undefined
  }
}
