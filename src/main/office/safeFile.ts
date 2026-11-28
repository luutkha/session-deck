// Office mode (D105): safe files. Every Office file is written to a temp file and renamed over the real one, so a crash
// never leaves half a file; a file the office cannot read is copied aside before the office starts empty, so a broken
// file (or a bug) never loses the task board. The fs calls are injected, so the failure paths are tested without a disk.
import { randomUUID } from 'node:crypto'
import { copyFile, rename, unlink, writeFile } from 'node:fs/promises'

/** The fs calls the Office files use; tests pass fakes to fail a rename or a copy on demand. */
export interface SafeFileFs {
  readonly writeFile: (path: string, data: string) => Promise<void>
  readonly rename: (from: string, to: string) => Promise<void>
  readonly copyFile: (from: string, to: string) => Promise<void>
  readonly unlink: (path: string) => Promise<void>
}

const DEFAULT_FS: SafeFileFs = { writeFile, rename, copyFile, unlink }

/** Windows lets its indexer or antivirus hold a just-replaced file for a moment; a retry keeps the save from failing. */
const RENAME_TRIES = 5
const RENAME_RETRY_MS = 20

/** EPERM/EBUSY are the Windows "file is busy" codes a retry can clear; anything else is a real error. */
function isBusy(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code
  return code === 'EPERM' || code === 'EBUSY'
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Writes `<path>.tmp-<random>` and renames it over `path`, so the reader sees either the old file or the new one, never
 * half of either. When Windows keeps refusing the rename, the temp file is copied over the target and removed.
 */
export async function writeFileAtomic(path: string, text: string, fs: SafeFileFs = DEFAULT_FS): Promise<void> {
  // A unique temp name per write: two writes that overlap must not share one temp file.
  const tmp = `${path}.tmp-${randomUUID()}`
  await fs.writeFile(tmp, text)
  for (let attempt = 1; attempt <= RENAME_TRIES; attempt += 1) {
    try {
      await fs.rename(tmp, path)
      return
    } catch (error) {
      if (!isBusy(error)) {
        // A real failure: the target is untouched, and no temp file is left behind next to it.
        await fs.unlink(tmp).catch(() => undefined)
        throw error
      }
      if (attempt < RENAME_TRIES) await delay(RENAME_RETRY_MS)
    }
  }
  // The rename never got through: copying over the target leaves the same file, and the temp goes away either way.
  try {
    await fs.copyFile(tmp, path)
  } finally {
    await fs.unlink(tmp).catch(() => undefined)
  }
}

/** `C:\office\tasks.json` -> `C:\office\tasks.broken-20261129-130509.json`; local time, so the person can read it. */
function brokenPath(path: string, now: number): string {
  const base = path.toLowerCase().endsWith('.json') ? path.slice(0, -'.json'.length) : path
  const date = new Date(now)
  const pad = (value: number): string => String(value).padStart(2, '0')
  const stamp =
    `${String(date.getFullYear())}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  return `${base}.broken-${stamp}.json`
}

/**
 * Copies a file the office could not read next to itself, so the person (or a later tool) can recover it. Resolves with
 * the copy's path, or null when there is nothing to copy (a missing file) or the copy failed; it never throws, because a
 * broken file must not stop the office from starting.
 */
export async function backupBroken(path: string, now: number, fs: SafeFileFs = DEFAULT_FS): Promise<string | null> {
  const backupPath = brokenPath(path, now)
  try {
    await fs.copyFile(path, backupPath)
    return backupPath
  } catch {
    return null
  }
}
