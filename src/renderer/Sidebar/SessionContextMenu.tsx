import { type ReactElement, type ReactNode } from 'react'
import {
  ArrowRightLeft,
  Bell,
  BellOff,
  CircleDot,
  Coffee,
  FolderInput,
  GitCompare,
  GitFork,
  Moon,
  Pencil,
  Plus,
  Snowflake,
  Sun,
  Trash2,
  X
} from 'lucide-react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger
} from '../components/ui/context-menu'
import type { AttentionReason, Group, Id, StatusDef } from '../../shared/types'
import { readToggleLabel } from '../attention/needsYou'
import { modChord } from '../shell/modLabel'
import { moveToCodeLabel } from './SessionCard'

export interface SessionContextMenuProps {
  readonly children: ReactNode
  readonly statuses: readonly StatusDef[]
  readonly groups: readonly Group[]
  readonly onRename: () => void
  readonly onSetStatus: (statusId: Id | null) => void
  readonly onMoveToGroup: (groupId: Id | null) => void
  readonly onNewGroupAndMove: () => void
  readonly onCloseSession: () => void
  readonly onRemoveSession: () => void
  /** True while the session is asleep: shows "Wake up" instead of "Sleep". */
  readonly sleeping?: boolean
  /** True when the session is running and awake, so it can be put to sleep by hand. */
  readonly canSleep?: boolean
  readonly onSleep?: () => void
  readonly onWake?: () => void
  /** True = automatic sleep is off for this session. */
  readonly keepAwake?: boolean
  readonly onToggleKeepAwake?: () => void
  /** D137: True = keep prompt cache warm (and never auto-sleep). */
  readonly keepCache?: boolean
  readonly onToggleKeepCache?: () => void
  /** The session's current bell (null = none): drives the Mark as read / Mark as unread item. */
  readonly attention?: AttentionReason | null
  readonly onToggleRead?: () => void
  /** D52: shown for Claude sessions; starts a new session on a copy of the conversation. */
  readonly onFork?: () => void
  /** D82 (Code mode): shows the session's Changes tab in the side panel. */
  readonly onViewChanges?: () => void
  /**
   * D88: when both of these are present, show "Move to Code mode…". The caller decides eligibility
   * (an Ops session only: no worktreeId, not Jarvis) and passes the session id to move.
   */
  readonly moveToCodeId?: Id
  readonly onMoveToCode?: (id: Id) => void
  /**
   * D89: the eligible selected Ops ids when the card belongs to a multi-selection. With more than one id the item
   * becomes "Move N sessions…" and hands the whole list to the caller (the first id moves in with the worktree).
   */
  readonly moveToCodeIds?: readonly Id[]
  readonly onMoveSessionsToCode?: (ids: readonly Id[]) => void
}

export function SessionContextMenu(props: SessionContextMenuProps): ReactElement {
  const { children, ...items } = props
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="min-w-[12rem]">
        <SessionMenuItems {...items} />
      </ContextMenuContent>
    </ContextMenu>
  )
}

export type SessionMenuItemsProps = Omit<SessionContextMenuProps, 'children'>

/**
 * The rows of a session's right-click menu. D154: shared by the sidebar card and the horizontal tab, so the two menus
 * stay the same; the tab adds its own rows after these.
 */
export function SessionMenuItems(props: SessionMenuItemsProps): ReactElement {
  const {
    statuses, groups,
    onRename, onSetStatus, onMoveToGroup, onNewGroupAndMove,
    onCloseSession, onRemoveSession,
    sleeping = false, canSleep = false, onSleep, onWake,
    keepAwake = false, onToggleKeepAwake,
    keepCache = false, onToggleKeepCache,
    attention = null, onToggleRead, onFork, onViewChanges,
    moveToCodeId, onMoveToCode, moveToCodeIds, onMoveSessionsToCode
  } = props
  return (
    <>
        <ContextMenuItem onSelect={onRename}>
          <Pencil aria-hidden="true" />
          Rename
        </ContextMenuItem>
        {onToggleRead !== undefined ? (
          <ContextMenuItem onSelect={onToggleRead}>
            {attention === null ? <Bell aria-hidden="true" /> : <BellOff aria-hidden="true" />}
            {readToggleLabel(attention)}
          </ContextMenuItem>
        ) : null}
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <CircleDot aria-hidden="true" />
            Set status
          </ContextMenuSubTrigger>
          <ContextMenuSubContent>
            {statuses.length === 0 && (
              <ContextMenuItem disabled>No statuses</ContextMenuItem>
            )}
            {statuses.map((status) => (
              <ContextMenuItem
                key={status.id}
                onSelect={(): void => onSetStatus(status.id)}
              >
                <span
                  aria-hidden="true"
                  className="inline-block size-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: status.color }}
                />
                <span className="flex-1">{status.name}</span>
              </ContextMenuItem>
            ))}
            <ContextMenuItem onSelect={(): void => onSetStatus(null)}>
              <span
                aria-hidden="true"
                className="inline-block size-2.5 shrink-0 rounded-full border border-muted-foreground/60 bg-transparent"
              />
              <span className="flex-1">None</span>
            </ContextMenuItem>
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <FolderInput aria-hidden="true" />
            Move to group
          </ContextMenuSubTrigger>
          <ContextMenuSubContent>
            {groups.length === 0 && (
              <ContextMenuItem disabled>No groups</ContextMenuItem>
            )}
            {groups.map((group) => (
              <ContextMenuItem
                key={group.id}
                onSelect={(): void => onMoveToGroup(group.id)}
              >
                <span className="flex-1">{group.name}</span>
              </ContextMenuItem>
            ))}
            <ContextMenuItem onSelect={(): void => onMoveToGroup(null)}>
              <span className="flex-1">No group</span>
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={onNewGroupAndMove}>
              <Plus aria-hidden="true" />
              New group…
            </ContextMenuItem>
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuSeparator />
        {sleeping && onWake !== undefined ? (
          <ContextMenuItem onSelect={onWake}>
            <Sun aria-hidden="true" />
            Wake up
            <ContextMenuShortcut>{modChord('Shift+Y')}</ContextMenuShortcut>
          </ContextMenuItem>
        ) : canSleep && onSleep !== undefined ? (
          <ContextMenuItem onSelect={onSleep}>
            <Moon aria-hidden="true" />
            Sleep
            <ContextMenuShortcut>{modChord('Shift+S')}</ContextMenuShortcut>
          </ContextMenuItem>
        ) : null}
        {onToggleKeepAwake !== undefined ? (
          <ContextMenuItem onSelect={onToggleKeepAwake}>
            <Coffee aria-hidden="true" />
            {keepAwake ? 'Allow auto-sleep' : 'Keep awake'}
          </ContextMenuItem>
        ) : null}
        {onToggleKeepCache !== undefined ? (
          <ContextMenuItem onSelect={onToggleKeepCache} data-keep-cache="">
            <Snowflake aria-hidden="true" />
            {keepCache ? 'Stop keeping cache' : 'Keep cache'}
          </ContextMenuItem>
        ) : null}
        {onViewChanges !== undefined ? (
          <ContextMenuItem onSelect={onViewChanges} data-view-changes="">
            <GitCompare aria-hidden="true" />
            View changes
          </ContextMenuItem>
        ) : null}
        {onFork !== undefined ? (
          <ContextMenuItem onSelect={onFork} data-fork-session="">
            <GitFork aria-hidden="true" />
            Fork session
          </ContextMenuItem>
        ) : null}
        {(moveToCodeId !== undefined && onMoveToCode !== undefined) ||
        (moveToCodeIds !== undefined && onMoveSessionsToCode !== undefined) ? (
          <ContextMenuItem
            onSelect={(): void => {
              if (moveToCodeIds !== undefined && onMoveSessionsToCode !== undefined) {
                onMoveSessionsToCode(moveToCodeIds)
              } else if (moveToCodeId !== undefined) {
                onMoveToCode?.(moveToCodeId)
              }
            }}
            data-move-to-code=""
          >
            <ArrowRightLeft aria-hidden="true" />
            {moveToCodeIds !== undefined && moveToCodeIds.length > 1
              ? moveToCodeLabel(moveToCodeIds.length)
              : 'Move to Code mode…'}
          </ContextMenuItem>
        ) : null}
        <ContextMenuItem onSelect={onCloseSession}>
          <X aria-hidden="true" />
          Close session
        </ContextMenuItem>
        <ContextMenuItem variant="destructive" onSelect={onRemoveSession}>
          <Trash2 aria-hidden="true" />
          Remove session
        </ContextMenuItem>
    </>
  )
}