// Shared contract: the persisted store (sessions, groups, statuses, settings, repos, worktrees, presets).
// Split out of the old single-file contract; this file is re-exported by ../types.ts, so every caller keeps
// the same import path.

import type { Id } from './base'
import type { Session, Group, StatusDef, SessionPreset } from './session'
import type { AppSettings } from './settings'
import type { Repo, Worktree } from './code'


export interface StoreData {
  readonly version: 1
  readonly sessions: readonly Session[]
  readonly groups: readonly Group[]
  readonly statuses: readonly StatusDef[]
  readonly groupOrder: readonly Id[]
  /** App settings (auto status, tray, quota). Absent = all defaults (see DEFAULT_APP_SETTINGS / resolveSettings). */
  readonly settings?: AppSettings
  /** Code mode repos (D31). Absent = none. Array order = sidebar order. */
  readonly repos?: readonly Repo[]
  /** Code mode worktrees (D31). Absent = none. Array order within a repo = sidebar order. */
  readonly worktrees?: readonly Worktree[]
  /** Saved New Session forms (D49). Absent = none. Array order = menu order. */
  readonly presets?: readonly SessionPreset[]
}
