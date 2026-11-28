// Office mode (D105): safe files: the atomic write (temp file + rename, with the Windows retry) and the copy kept of a
// file the office could not read.
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { backupBroken, writeFileAtomic, type SafeFileFs } from './safeFile'

interface FakeOptions {
  /** How many renames fail before one gets through (0 = every rename succeeds at once). */
  readonly failRenames?: number
  readonly renameCode?: string
}

/** A tiny in-memory fs: the failure paths are tested without a disk or a real locked file. */
function fakeFs(options: FakeOptions = {}) {
  const files = new Map<string, string>()
  const calls: string[] = []
  let remaining = options.failRenames ?? 0
  const failure = (code: string): NodeJS.ErrnoException => Object.assign(new Error(code), { code })
  const fs: SafeFileFs = {
    writeFile: async (path, data) => {
      calls.push(`write ${path}`)
      files.set(path, data)
    },
    rename: async (from, to) => {
      calls.push(`rename ${from} -> ${to}`)
      if (remaining > 0) {
        remaining -= 1
        throw failure(options.renameCode ?? 'EPERM')
      }
      const data = files.get(from)
      if (data === undefined) throw failure('ENOENT')
      files.set(to, data)
      files.delete(from)
    },
    copyFile: async (from, to) => {
      calls.push(`copy ${from} -> ${to}`)
      const data = files.get(from)
      if (data === undefined) throw failure('ENOENT')
      files.set(to, data)
    },
    unlink: async (path) => {
      calls.push(`unlink ${path}`)
      files.delete(path)
    }
  }
  return { fs, files, calls }
}

describe('writeFileAtomic', () => {
  it('writes a temp file first and renames it over the target', async () => {
    const { fs, files, calls } = fakeFs()
    await writeFileAtomic('C:\\data\\tasks.json', '{"version":1}', fs)

    expect(calls).toHaveLength(2)
    expect(calls[0].startsWith('write C:\\data\\tasks.json.tmp-')).toBe(true)
    expect(calls[1].startsWith('rename C:\\data\\tasks.json.tmp-')).toBe(true)
    expect(calls[1].endsWith(' -> C:\\data\\tasks.json')).toBe(true)
    expect([...files.keys()]).toEqual(['C:\\data\\tasks.json'])
    expect(files.get('C:\\data\\tasks.json')).toBe('{"version":1}')
  })

  it('retries a busy rename (EPERM/EBUSY) instead of failing the write', async () => {
    for (const code of ['EPERM', 'EBUSY']) {
      const { fs, files, calls } = fakeFs({ failRenames: 2, renameCode: code })
      await writeFileAtomic('C:\\data\\tasks.json', 'new', fs)

      expect(files.get('C:\\data\\tasks.json')).toBe('new')
      expect(calls.filter((call) => call.startsWith('rename'))).toHaveLength(3)
      expect(calls.some((call) => call.startsWith('copy'))).toBe(false)
    }
  })

  it('falls back to copy + unlink after five busy renames', async () => {
    const { fs, files, calls } = fakeFs({ failRenames: 5 })
    await writeFileAtomic('C:\\data\\tasks.json', 'new', fs)

    expect(calls.filter((call) => call.startsWith('rename'))).toHaveLength(5)
    expect(calls.filter((call) => call.startsWith('copy'))).toHaveLength(1)
    expect(calls.filter((call) => call.startsWith('unlink'))).toHaveLength(1)
    expect(files.get('C:\\data\\tasks.json')).toBe('new')
    expect([...files.keys()]).toEqual(['C:\\data\\tasks.json'])
  })

  it('throws a non-busy rename error at once and never overwrites the target', async () => {
    const { fs, files } = fakeFs({ failRenames: 1, renameCode: 'EACCES' })
    await expect(writeFileAtomic('C:\\data\\tasks.json', 'new', fs)).rejects.toMatchObject({ code: 'EACCES' })
    expect(files.has('C:\\data\\tasks.json')).toBe(false)
  })
})

describe('backupBroken', () => {
  const NOW = new Date(2026, 10, 29, 13, 5, 9).getTime()

  it('copies the file next to it with the local time in its name', async () => {
    const { fs, files } = fakeFs()
    files.set('C:\\data\\tasks.json', '{ broken')

    const backupPath = await backupBroken('C:\\data\\tasks.json', NOW, fs)
    expect(backupPath).toBe('C:\\data\\tasks.broken-20261129-130509.json')
    expect(files.get(backupPath ?? '')).toBe('{ broken')
  })

  it('drops the .json suffix before adding the broken one, and keeps a non-.json name as it is', async () => {
    const { fs, files } = fakeFs()
    files.set('C:\\data\\notes', 'x')
    expect(await backupBroken('C:\\data\\notes', NOW, fs)).toBe('C:\\data\\notes.broken-20261129-130509.json')
  })

  it('returns null when there is nothing to copy and never throws', async () => {
    const { fs } = fakeFs()
    await expect(backupBroken('C:\\data\\missing.json', NOW, fs)).resolves.toBeNull()

    const failing: SafeFileFs = {
      ...fs,
      copyFile: async () => {
        throw new Error('EACCES: permission denied')
      }
    }
    await expect(backupBroken('C:\\data\\tasks.json', NOW, failing)).resolves.toBeNull()
  })
})

describe('the real file system', () => {
  const dirs: string[] = []

  function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'sd-safe-file-'))
    dirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('replaces an existing file and leaves no temp file behind', async () => {
    const dir = tempDir()
    const file = join(dir, 'tasks.json')
    writeFileSync(file, 'old', 'utf-8')

    await writeFileAtomic(file, 'new')
    expect(readFileSync(file, 'utf-8')).toBe('new')
    expect(readdirSync(dir)).toEqual(['tasks.json'])
  })

  it('keeps a real copy of a broken file', async () => {
    const dir = tempDir()
    const file = join(dir, 'tasks.json')
    writeFileSync(file, '{ broken', 'utf-8')

    const backupPath = await backupBroken(file, Date.now())
    expect(backupPath).not.toBeNull()
    expect(readFileSync(backupPath ?? '', 'utf-8')).toBe('{ broken')
    expect(readFileSync(file, 'utf-8')).toBe('{ broken')
  })
})
