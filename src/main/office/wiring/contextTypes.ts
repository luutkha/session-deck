// Office mode (D101): the small shared shapes of the wiring context - the launch override a session being
// created carries, the scoped assignment the D122 rule holds, the day-cap override and the part of
// Electron's ipcMain the Office handlers use (the tests mock the same).
import type { OfficeSessionOverride } from './rules'
import type { Session } from '../../../shared/types'

/** The part of Electron's ipcMain the Office handlers use (the tests mock the same). */
export type OfficeIpcMain = Pick<typeof import('electron').ipcMain, 'handle'>

export interface PendingLaunchOverride {
  readonly name: string
  readonly override: OfficeSessionOverride
}

/** The scoped assignment the D122 rule holds until the overlapping files clear. */
export interface PendingScopeAssignment {
  readonly sessionId: string
  readonly label: string
  readonly text: string
}

/** The day-cap override the person gave with Continue (D120). */
export interface DayOverride {
  readonly day: string
  readonly capUsd: number
}

/** The developer worktree of a task, as the land and PR rules need it. */
export interface DeveloperWorktree {
  readonly session: Session
  readonly worktree: { readonly branch: string; readonly baseBranch: string }
}
