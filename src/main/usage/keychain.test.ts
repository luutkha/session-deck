import { describe, expect, it, vi } from 'vitest'
import { readKeychainPassword, type KeychainRunner } from './keychain'

describe('readKeychainPassword (D123)', () => {
  it('runs Apple security find-generic-password -w for the service and drops the trailing newline', async () => {
    const run = vi.fn<KeychainRunner>(async () => '{"claudeAiOauth":{}}\n')
    expect(await readKeychainPassword('Claude Code-credentials', run)).toBe('{"claudeAiOauth":{}}')
    expect(run).toHaveBeenCalledWith('/usr/bin/security', ['find-generic-password', '-s', 'Claude Code-credentials', '-w'], 60_000)
  })

  it('fails on an empty item', async () => {
    await expect(readKeychainPassword('x', async () => '\n')).rejects.toThrow('empty')
  })
})
