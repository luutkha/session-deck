import { describe, expect, it, vi } from 'vitest'
import {
  CLAUDE_KEYCHAIN_SERVICE,
  CURSOR_KEYCHAIN_ACCOUNT,
  CURSOR_KEYCHAIN_SERVICE,
  claudeKeychainAccount,
  readMacKeychainPassword,
  type MacKeychainDeps
} from './macKeychain'

function deps(overrides: Partial<MacKeychainDeps> = {}): MacKeychainDeps {
  return {
    platform: 'darwin',
    execSecurity: vi.fn(async () => 'secret-value'),
    env: { USER: 'kha' },
    username: () => 'kha',
    ...overrides
  }
}

describe('claudeKeychainAccount', () => {
  it('prefers a safe USER / USERNAME env value', () => {
    expect(claudeKeychainAccount({ USER: 'alice' }, () => 'other')).toBe('alice')
    expect(claudeKeychainAccount({ USERNAME: 'bob' }, () => 'other')).toBe('bob')
  })

  it('falls back to username() then a safe default', () => {
    expect(claudeKeychainAccount({}, () => 'carol')).toBe('carol')
    expect(claudeKeychainAccount({}, () => 'bad name')).toBe('claude-code-user')
    expect(
      claudeKeychainAccount({}, () => {
        throw new Error('no user')
      })
    ).toBe('claude-code-user')
  })
})

describe('readMacKeychainPassword', () => {
  it('returns null on non-darwin', async () => {
    const execSecurity = vi.fn(async () => 'x')
    expect(
      await readMacKeychainPassword(CLAUDE_KEYCHAIN_SERVICE, 'kha', deps({ platform: 'win32', execSecurity }))
    ).toBeNull()
    expect(execSecurity).not.toHaveBeenCalled()
  })

  it('returns the trimmed password from security -w', async () => {
    const execSecurity = vi.fn(async () => '  token-here  \n')
    expect(
      await readMacKeychainPassword(CURSOR_KEYCHAIN_SERVICE, CURSOR_KEYCHAIN_ACCOUNT, deps({ execSecurity }))
    ).toBe('token-here')
    expect(execSecurity).toHaveBeenCalledWith([
      'find-generic-password',
      '-s',
      CURSOR_KEYCHAIN_SERVICE,
      '-a',
      CURSOR_KEYCHAIN_ACCOUNT,
      '-w'
    ])
  })

  it('returns null when the item is missing or security fails', async () => {
    expect(
      await readMacKeychainPassword(
        CLAUDE_KEYCHAIN_SERVICE,
        'kha',
        deps({
          execSecurity: async () => {
            throw Object.assign(new Error('not found'), { code: 44, stderr: 'could not be found' })
          }
        })
      )
    ).toBeNull()
    expect(
      await readMacKeychainPassword(
        CLAUDE_KEYCHAIN_SERVICE,
        'kha',
        deps({
          execSecurity: async () => {
            throw new Error('denied')
          }
        })
      )
    ).toBeNull()
  })
})
