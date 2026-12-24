import { describe, expect, it } from 'vitest'
import { SHELL_ARGS, resolveShellProgram, systemShell } from './shellProgram'

describe('systemShell (D123)', () => {
  it('is PowerShell on Windows, whatever $SHELL says', () => {
    expect(systemShell('win32', '/usr/bin/bash')).toBe('powershell')
  })

  it('is the login shell on macOS and Linux when it is one we know', () => {
    expect(systemShell('darwin', '/bin/zsh')).toBe('zsh')
    expect(systemShell('linux', '/usr/bin/bash')).toBe('bash')
    expect(systemShell('darwin', '/opt/homebrew/bin/fish')).toBe('fish')
  })

  it('falls back to zsh on macOS and bash on Linux for a missing or unknown $SHELL', () => {
    expect(systemShell('darwin', undefined)).toBe('zsh')
    expect(systemShell('linux', '')).toBe('bash')
    expect(systemShell('linux', '/usr/bin/nushell')).toBe('bash')
  })
})

describe('resolveShellProgram', () => {
  it('resolves the system default', () => {
    expect(resolveShellProgram('system', 'win32', undefined)).toBe('powershell')
    expect(resolveShellProgram('system', 'darwin', '/bin/zsh')).toBe('zsh')
  })

  it('keeps an explicit choice', () => {
    expect(resolveShellProgram('cmd', 'win32', undefined)).toBe('cmd')
    expect(resolveShellProgram('fish', 'darwin', '/bin/zsh')).toBe('fish')
    expect(resolveShellProgram('pwsh', 'linux', '/bin/bash')).toBe('pwsh')
  })

  it('replaces a Windows-only shell saved on macOS/Linux with the system default', () => {
    expect(resolveShellProgram('powershell', 'darwin', '/bin/zsh')).toBe('zsh')
    expect(resolveShellProgram('cmd', 'linux', '/bin/bash')).toBe('bash')
  })
})

describe('SHELL_ARGS', () => {
  it('starts POSIX shells as login shells and PowerShell without its banner', () => {
    expect(SHELL_ARGS.zsh).toEqual(['-l'])
    expect(SHELL_ARGS.bash).toEqual(['-l'])
    expect(SHELL_ARGS.fish).toEqual(['-l'])
    expect(SHELL_ARGS.powershell).toEqual(['-NoLogo'])
    expect(SHELL_ARGS.cmd).toEqual([])
  })
})
