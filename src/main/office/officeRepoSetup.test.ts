import { describe, expect, it } from 'vitest'
import {
  SETUP_TIMEOUT_MS,
  prepareWorktree,
  safeCopyPath,
  setupNote,
  type RepoSetupIo
} from './officeRepoSetup'

interface Fake {
  readonly io: RepoSetupIo
  readonly copies: readonly { readonly from: string; readonly to: string }[]
  readonly dirs: readonly string[]
  readonly runs: readonly { readonly command: string; readonly cwd: string; readonly timeoutMs: number }[]
}

function fakeIo(
  options: {
    readonly repoFiles?: readonly string[]
    readonly copyThrows?: string
    readonly runResult?: { readonly code: number; readonly output: string }
    readonly runThrows?: string
  } = {}
): Fake {
  const copies: { from: string; to: string }[] = []
  const dirs: string[] = []
  const runs: { command: string; cwd: string; timeoutMs: number }[] = []
  const repoFiles = options.repoFiles ?? []
  return {
    copies,
    dirs,
    runs,
    io: {
      exists: async (p: string) => p.startsWith('repo/') && repoFiles.includes(p.slice('repo/'.length)),
      copyFile: async (from: string, to: string) => {
        if (options.copyThrows === from) throw new Error('denied')
        copies.push({ from, to })
      },
      mkdir: async (p: string) => {
        dirs.push(p)
      },
      join: (...parts: string[]) => parts.join('/'),
      dirname: (p: string) => {
        const index = p.lastIndexOf('/')
        return index < 0 ? '.' : p.slice(0, index)
      },
      run: async (command: string, cwd: string, timeoutMs: number) => {
        runs.push({ command, cwd, timeoutMs })
        if (options.runThrows !== undefined) throw new Error(options.runThrows)
        return options.runResult ?? { code: 0, output: 'ok' }
      }
    }
  }
}

const commands = (extra: { setup?: string; copyFiles?: readonly string[] } = {}) => ({
  test: '',
  build: '',
  setup: extra.setup ?? '',
  copyFiles: extra.copyFiles ?? []
})

describe('safeCopyPath', () => {
  it.each(['.env', 'config/.env.local', './.env', 'a\\b', 'a/b/c.txt', '.'])('accepts %s', (path) => {
    expect(safeCopyPath(path)).toBe(true)
  })

  it.each(['', '   ', '../x', 'a/../b', 'a\\..\\b', '/abs', '\\abs', 'C:/x', 'C:\\x', 'c:x'])(
    'refuses %s',
    (path) => {
      expect(safeCopyPath(path)).toBe(false)
    }
  )
})

describe('prepareWorktree', () => {
  it('copies the safe existing files and skips the rest', async () => {
    const fake = fakeIo({ repoFiles: ['.env', 'throws.txt'], copyThrows: 'repo/throws.txt' })
    const result = await prepareWorktree(
      {
        repoPath: 'repo',
        worktreePath: 'wt',
        commands: commands({ copyFiles: ['.env', 'secrets/x', '../evil', 'missing.txt', 'throws.txt'] })
      },
      fake.io
    )
    expect(result.copied).toEqual(['.env'])
    expect(result.skipped).toEqual(['secrets/x', '../evil', 'missing.txt', 'throws.txt'])
    expect(fake.copies).toEqual([{ from: 'repo/.env', to: 'wt/.env' }])
    expect(fake.dirs).toContain('wt')
    expect(result.setup).toBeUndefined()
    expect(fake.runs).toEqual([])
  })

  it('creates the target folder of a nested file', async () => {
    const fake = fakeIo({ repoFiles: ['config/local.json'] })
    await prepareWorktree(
      { repoPath: 'repo', worktreePath: 'wt', commands: commands({ copyFiles: ['config/local.json'] }) },
      fake.io
    )
    expect(fake.dirs).toEqual(['wt/config'])
    expect(fake.copies).toEqual([{ from: 'repo/config/local.json', to: 'wt/config/local.json' }])
  })

  it('keeps going after a copy throws', async () => {
    const fake = fakeIo({ repoFiles: ['.env', 'throws.txt', 'ok.txt'], copyThrows: 'repo/throws.txt' })
    const result = await prepareWorktree(
      { repoPath: 'repo', worktreePath: 'wt', commands: commands({ copyFiles: ['.env', 'throws.txt', 'ok.txt'] }) },
      fake.io
    )
    expect(result.copied).toEqual(['.env', 'ok.txt'])
    expect(result.skipped).toEqual(['throws.txt'])
  })

  it('runs the setup in the worktree with the setup timeout', async () => {
    const fake = fakeIo({ runResult: { code: 0, output: 'installed\n' } })
    const result = await prepareWorktree(
      { repoPath: 'repo', worktreePath: 'wt', commands: commands({ setup: 'npm ci' }) },
      fake.io
    )
    expect(fake.runs).toEqual([{ command: 'npm ci', cwd: 'wt', timeoutMs: SETUP_TIMEOUT_MS }])
    expect(result.setup).toEqual({ code: 0, tail: 'installed\n' })
  })

  it('keeps only the last 1000 characters of the output', async () => {
    const fake = fakeIo({ runResult: { code: 1, output: `${'x'.repeat(1200)}END` } })
    const result = await prepareWorktree(
      { repoPath: 'repo', worktreePath: 'wt', commands: commands({ setup: 'npm test' }) },
      fake.io
    )
    expect(result.setup?.code).toBe(1)
    expect(result.setup?.tail).toHaveLength(1000)
    expect(result.setup?.tail.endsWith('END')).toBe(true)
  })

  it('reports a setup run that throws as code -1', async () => {
    const fake = fakeIo({ runThrows: 'spawn failed' })
    const result = await prepareWorktree(
      { repoPath: 'repo', worktreePath: 'wt', commands: commands({ setup: 'npm ci' }) },
      fake.io
    )
    expect(result.setup).toEqual({ code: -1, tail: 'spawn failed' })
  })

  it('does not run a blank setup command', async () => {
    const fake = fakeIo()
    const result = await prepareWorktree(
      { repoPath: 'repo', worktreePath: 'wt', commands: commands({ setup: '   ' }) },
      fake.io
    )
    expect(fake.runs).toEqual([])
    expect(result.setup).toBeUndefined()
  })
})

describe('setupNote', () => {
  it('is empty when nothing was configured', () => {
    expect(setupNote({ copied: [], skipped: [] })).toBe('')
  })

  it('names the copied and skipped files and the setup exit', () => {
    expect(
      setupNote({ copied: ['.env'], skipped: ['secrets/x'], setup: { code: 0, tail: '' } })
    ).toBe('Worktree setup: copied .env; skipped secrets/x; setup exit 0')
  })

  it('shows a failed setup alone', () => {
    expect(setupNote({ copied: [], skipped: [], setup: { code: -1, tail: 'boom' } })).toBe(
      'Worktree setup: setup exit -1'
    )
  })
})
