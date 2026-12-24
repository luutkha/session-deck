import { describe, expect, it } from 'vitest'
import { errorDetail, isShellKind, normalizeWorktreesRoot, rendererPlatform, shellOptionsFor, shownShell } from './codeSettingsLogic'

describe('shellOptionsFor (D123)', () => {
  it('lists the Windows shells with the system default first', () => {
    expect(shellOptionsFor('win32').map((o) => o.value)).toEqual(['system', 'powershell', 'pwsh', 'cmd'])
    expect(shellOptionsFor('win32')[0]?.label).toBe('System default (PowerShell)')
  })

  it('lists the macOS/Linux shells, never PowerShell 5 or Command Prompt', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      expect(shellOptionsFor(platform).map((o) => o.value)).toEqual(['system', 'zsh', 'bash', 'fish', 'pwsh'])
    }
  })
})

describe('rendererPlatform', () => {
  it('reads the system from the user agent', () => {
    expect(rendererPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Electron/34')).toBe('win32')
    expect(rendererPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Electron/34')).toBe('darwin')
    expect(rendererPlatform('Mozilla/5.0 (X11; Linux x86_64) Electron/34')).toBe('linux')
  })
})

describe('shownShell', () => {
  it('keeps a shell this system lists, and shows a Windows-only one as the default elsewhere', () => {
    expect(shownShell('cmd', 'win32')).toBe('cmd')
    expect(shownShell('zsh', 'darwin')).toBe('zsh')
    expect(shownShell('powershell', 'darwin')).toBe('system')
    expect(shownShell('fish', 'win32')).toBe('system')
  })
})

describe('isShellKind', () => {
  it('accepts every shell of every system', () => {
    for (const kind of ['system', 'powershell', 'pwsh', 'cmd', 'zsh', 'bash', 'fish']) expect(isShellKind(kind)).toBe(true)
  })

  it('rejects anything else', () => {
    expect(isShellKind('sh')).toBe(false)
    expect(isShellKind('')).toBe(false)
  })
})

describe('normalizeWorktreesRoot', () => {
  it('removes surrounding spaces', () => {
    expect(normalizeWorktreesRoot('  D:\\wt  ')).toBe('D:\\wt')
  })

  it('keeps an empty value empty (the default folder)', () => {
    expect(normalizeWorktreesRoot('   ')).toBe('')
  })
})

describe('errorDetail', () => {
  it('returns the text after the last "Error: " of a wrapped IPC error', () => {
    const wrapped = new Error(
      "Error invoking remote method 'settings:update': Error: Worktrees folder must be an absolute path"
    )
    expect(errorDetail(wrapped)).toBe('Worktrees folder must be an absolute path')
  })

  it('returns the whole message when there is no marker', () => {
    expect(errorDetail(new Error('Disk is full'))).toBe('Disk is full')
  })

  it('handles values that are not Error objects', () => {
    expect(errorDetail('plain text')).toBe('plain text')
  })

  it('keeps the full message when nothing follows the marker', () => {
    const message = 'boom Error: '
    expect(errorDetail(new Error(message))).toBe(message)
  })
})
