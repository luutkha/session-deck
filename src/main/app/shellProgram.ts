// D123: which program a Code-mode Shell session runs, on every system. The setting stores a ShellKind; 'system'
// (the default) means "this computer's usual shell": PowerShell on Windows, the login shell ($SHELL) on macOS and
// Linux. A Windows-only choice (PowerShell 5, Command Prompt) saved on another system falls back to that default,
// so a settings file never leaves Shell sessions unable to start.
import type { ShellKind } from '../../shared/types'

/** A real program a Shell session launches ('system' is resolved away before launch). */
export type ShellProgram = Exclude<ShellKind, 'system'> | 'sh'

const POSIX_SHELLS: readonly ShellProgram[] = ['zsh', 'bash', 'fish', 'sh', 'pwsh']
const WINDOWS_ONLY: readonly ShellKind[] = ['powershell', 'cmd']

/** The last part of a path like /bin/zsh or /opt/homebrew/bin/fish. */
function baseName(file: string): string {
  const parts = file.split(/[\\/]/)
  return parts[parts.length - 1] ?? ''
}

/** This system's default shell: PowerShell on Windows; else $SHELL when it is one we know, else zsh (macOS) or bash. */
export function systemShell(platform: NodeJS.Platform, loginShell: string | undefined): ShellProgram {
  if (platform === 'win32') return 'powershell'
  const name = baseName(loginShell ?? '')
  const known = POSIX_SHELLS.find((shell) => shell === name)
  if (known !== undefined) return known
  return platform === 'darwin' ? 'zsh' : 'bash'
}

/** The program for a stored choice on this system. */
export function resolveShellProgram(kind: ShellKind, platform: NodeJS.Platform, loginShell: string | undefined): ShellProgram {
  if (kind === 'system') return systemShell(platform, loginShell)
  if (platform !== 'win32' && WINDOWS_ONLY.includes(kind)) return systemShell(platform, loginShell)
  return kind
}

/** Arguments that keep a shell interactive and quiet. POSIX shells start as login shells so the profile's PATH loads. */
export const SHELL_ARGS: Readonly<Record<ShellProgram, readonly string[]>> = {
  powershell: ['-NoLogo'],
  pwsh: ['-NoLogo'],
  cmd: [],
  zsh: ['-l'],
  bash: ['-l'],
  fish: ['-l'],
  sh: []
}
