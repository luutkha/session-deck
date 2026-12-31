// Real processes, no mocks: a never-exiting `.cmd` shim must be gone, grandchild included, after the sync timeout.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runShellSyncBounded } from './boundedChild'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe.runIf(process.platform === 'win32')('runShellSyncBounded on Windows (real processes)', () => {
  it('kills the node grandchild of cmd.exe on timeout', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sd-bounded-sync-'))
    dirs.push(dir)
    const pidFile = join(dir, 'pid.txt')
    writeFileSync(join(dir, 'idle.js'), `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1 << 30)\n`)
    writeFileSync(join(dir, 'hang.cmd'), `@echo off\r\n"${process.execPath}" "%~dp0idle.js"\r\n`)
    const started = Date.now()
    const result = runShellSyncBounded(`"${join(dir, 'hang.cmd')}"`, 1500, 1024)
    expect(result.error?.message).toMatch(/timed out/)
    expect(Date.now() - started).toBeLessThan(6000)
    const pid = Number(readFileSync(pidFile, 'utf8'))
    expect(pid).toBeGreaterThan(0)
    expect(alive(pid)).toBe(false)
  }, 15_000)

  it('returns the output of a command that finishes', () => {
    const result = runShellSyncBounded('echo fake help --standalone', 3000, 1024)
    expect(result.error).toBeNull()
    expect(result.output).toContain('--standalone')
  }, 15_000)
})
