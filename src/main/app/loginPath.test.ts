import { describe, expect, it, vi } from 'vitest'
import { applyLoginPath, mergePath, parseLoginPath, readLoginPath, type RunShell } from './loginPath'

const MARK = '__SESSIONDECK_PATH__'

describe('parseLoginPath (D123)', () => {
  it('reads the PATH between the markers, ignoring profile banners around it', () => {
    expect(parseLoginPath(`Welcome!\n${MARK}/opt/homebrew/bin:/usr/bin${MARK}\nbye`)).toBe('/opt/homebrew/bin:/usr/bin')
  })

  it('is null when a marker is missing or the PATH is empty', () => {
    expect(parseLoginPath('/usr/bin')).toBeNull()
    expect(parseLoginPath(`${MARK}/usr/bin`)).toBeNull()
    expect(parseLoginPath(`${MARK}${MARK}`)).toBeNull()
  })
})

describe('mergePath', () => {
  it('puts the login entries first and keeps current ones it lacks, without repeats or empty entries', () => {
    expect(mergePath('/opt/homebrew/bin:/usr/bin::/bin', '/usr/bin:/bin:/usr/sbin:/opt/homebrew/bin'))
      .toBe('/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin')
  })

  it('keeps a folder the launcher added (a tool shim) in front, so it still wins over the login shell (D123)', () => {
    expect(mergePath('/opt/homebrew/bin:/usr/bin:/bin', '/tmp/shims:/opt/homebrew/bin:/usr/bin:/bin'))
      .toBe('/tmp/shims:/opt/homebrew/bin:/usr/bin:/bin')
  })

  it('keeps the login order for an app opened from the Dock (only system folders inherited)', () => {
    expect(mergePath('/Users/me/.nvm/bin:/opt/homebrew/bin:/usr/bin:/bin', '/usr/bin:/bin:/usr/sbin:/sbin'))
      .toBe('/Users/me/.nvm/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin')
  })

  it('works without a current PATH', () => {
    expect(mergePath('/a:/b', undefined)).toBe('/a:/b')
  })
})

describe('readLoginPath', () => {
  it('runs the shell as an interactive login shell with a printf of $PATH', () => {
    const run = vi.fn<RunShell>(() => `${MARK}/x:/y${MARK}`)
    expect(readLoginPath('/bin/zsh', run)).toBe('/x:/y')
    const [file, args, timeout] = run.mock.calls[0]!
    expect(file).toBe('/bin/zsh')
    expect(args[0]).toBe('-ilc')
    expect(args[1]).toContain('"$PATH"')
    expect(timeout).toBe(4000)
  })

  it('is null when the shell fails or times out', () => {
    expect(readLoginPath('/bin/zsh', () => { throw new Error('ETIMEDOUT') })).toBeNull()
  })
})

describe('applyLoginPath', () => {
  const run: RunShell = () => `${MARK}/opt/homebrew/bin:/usr/bin${MARK}`

  it('does nothing on Windows', () => {
    const env: NodeJS.ProcessEnv = { PATH: 'C:\\Windows' }
    const spy = vi.fn(run)
    expect(applyLoginPath('win32', env, spy)).toEqual({ changed: false, path: 'C:\\Windows' })
    expect(spy).not.toHaveBeenCalled()
  })

  it('puts the login PATH in front on macOS, using $SHELL', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin', SHELL: '/opt/homebrew/bin/fish' }
    const spy = vi.fn(run)
    expect(applyLoginPath('darwin', env, spy)).toEqual({ changed: true, path: '/opt/homebrew/bin:/usr/bin:/bin' })
    expect(env.PATH).toBe('/opt/homebrew/bin:/usr/bin:/bin')
    expect(spy.mock.calls[0]?.[0]).toBe('/opt/homebrew/bin/fish')
  })

  it('falls back to /bin/zsh on macOS and /bin/bash on Linux when $SHELL is missing or not absolute', () => {
    const spy = vi.fn(run)
    applyLoginPath('darwin', { PATH: '/usr/bin' }, spy)
    applyLoginPath('linux', { PATH: '/usr/bin', SHELL: 'bash' }, spy)
    expect(spy.mock.calls.map((c) => c[0])).toEqual(['/bin/zsh', '/bin/bash'])
  })

  it('keeps PATH when the shell gives nothing, or when SESSIONDECK_SKIP_LOGIN_PATH is set', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin' }
    expect(applyLoginPath('linux', env, () => 'garbage')).toEqual({ changed: false, path: '/usr/bin' })
    const skip: NodeJS.ProcessEnv = { PATH: '/usr/bin', SESSIONDECK_SKIP_LOGIN_PATH: '1' }
    const spy = vi.fn(run)
    expect(applyLoginPath('darwin', skip, spy).changed).toBe(false)
    expect(spy).not.toHaveBeenCalled()
  })
})
