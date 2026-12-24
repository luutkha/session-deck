// Pure helpers for Settings > Code: the shell choices, the folder value and the message of a failed save.
import type { ShellKind } from '../../shared/types'
import { errorMessage } from '../../shared/guards'
import { rendererPlatform, type DesktopPlatform } from '../platform'

export { rendererPlatform, type DesktopPlatform }

export const WORKTREES_PLACEHOLDER = '~/SessionDeck/worktrees (default)'
const ERROR_MARKER = 'Error: '

export interface ShellOption {
  readonly value: ShellKind
  readonly label: string
}

const WINDOWS_SHELLS: readonly ShellOption[] = [
  { value: 'system', label: 'System default (PowerShell)' },
  { value: 'powershell', label: 'PowerShell' },
  { value: 'pwsh', label: 'PowerShell 7' },
  { value: 'cmd', label: 'Command Prompt' }
]

const POSIX_SHELLS: readonly ShellOption[] = [
  { value: 'system', label: 'System default (your login shell)' },
  { value: 'zsh', label: 'zsh' },
  { value: 'bash', label: 'bash' },
  { value: 'fish', label: 'fish' },
  { value: 'pwsh', label: 'PowerShell 7' }
]

/** D123: the shells this system can run. */
export function shellOptionsFor(platform: DesktopPlatform): readonly ShellOption[] {
  return platform === 'win32' ? WINDOWS_SHELLS : POSIX_SHELLS
}

/** The choice to show: a stored shell this system cannot run (PowerShell 5 saved on a Mac) shows as the default it falls back to. */
export function shownShell(stored: ShellKind, platform: DesktopPlatform): ShellKind {
  return shellOptionsFor(platform).some((option) => option.value === stored) ? stored : 'system'
}

export function isShellKind(value: string): value is ShellKind {
  return [...WINDOWS_SHELLS, ...POSIX_SHELLS].some((option): boolean => option.value === value)
}

/** The folder as saved: surrounding spaces removed. '' means the default folder. */
export function normalizeWorktreesRoot(input: string): string {
  return input.trim()
}

/**
 * The user-facing part of a failed save. Main errors arrive wrapped by Electron ("Error invoking remote
 * method ...: Error: <message>"), so the text after the last "Error: " is shown. Falls back to the full text.
 */
export function errorDetail(error: unknown): string {
  const message = errorMessage(error)
  const index = message.lastIndexOf(ERROR_MARKER)
  if (index === -1) {
    return message
  }
  const detail = message.slice(index + ERROR_MARKER.length).trim()
  return detail === '' ? message : detail
}
