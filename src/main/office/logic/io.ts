// Office mode (D101): the fs, path, ids and timers surface the Office wiring injects, and the real one.

import { randomBytes, randomUUID } from 'node:crypto'
import { exec } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { copyFile, mkdir, readFile, readdir, stat, unlink } from 'node:fs/promises'
import type { IncomingHttpHeaders } from 'node:http'
import { networkInterfaces } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { createMcpHttpServer } from '../../jarvis/mcpHttpServer'
import type { McpTool } from '../../jarvis/mcpProtocol'
import { createNodeRemoteServer, type RemoteHandler, type RemoteServer } from '../officeRemote'
import { writeFileAtomic } from '../safeFile'

export type StartServer = (options: {
  readonly token: string
  readonly tools: (headers?: IncomingHttpHeaders) => readonly McpTool[]
}) => Promise<{ readonly port: number; readonly stop: () => Promise<void> }>

/** Everything the wiring must not implement itself: fs, path, ids, timers, the HTTP server. Tests pass fakes. */
export interface OfficeWiringIo {
  readFile(path: string): Promise<string | null>
  /** Synchronous because the knowledge hub / host read the settings inside sync getters. */
  readFileSync(path: string): string | null
  writeFile(path: string, text: string): Promise<void>
  readdir(path: string): Promise<readonly string[]>
  /** true only when a folder exists at the path (a knowledge build scans a folder, not a file). */
  exists(path: string): Promise<boolean>
  /** D120: true only when a FILE exists at the path (worktree setup copies files; `exists` is folders only). */
  fileExists(path: string): Promise<boolean>
  mkdir(path: string): Promise<void>
  /** D120: worktree setup copies the repo's untracked files into a new worktree. */
  copyFile(from: string, to: string): Promise<void>
  /** D120: worktree setup deletes one brief file; a missing file is not an error. */
  removeFile(path: string): Promise<void>
  /** D120: worktree setup runs the repo's own setup command (with a shell, as the person wrote it). */
  runCommand(command: string, cwd: string, timeoutMs: number): Promise<{ readonly code: number; readonly output: string }>
  writeFileSync(path: string, data: string): void
  mkdirSync(path: string): void
  join(...parts: string[]): string
  resolve(...parts: string[]): string
  readonly sep: string
  newToken(): string
  newId(): string
  now(): number
  setTimeout(callback: () => void, ms: number): ReturnType<typeof setTimeout>
  clearTimeout(timer: ReturnType<typeof setTimeout>): void
  /** D122: a real pause (an adviser's first turn can take a moment to start); tests pass one that returns at once. */
  sleep(ms: number): Promise<void>
  startServer: StartServer
  /** D104: the phone page's link token; injected so a test can make a token it can predict. */
  randomBytes(count: number): Buffer
  /** D104: the IPv4 addresses of this PC on its networks (loopback left out), one link per address. */
  lanAddresses(): readonly string[]
  /** D104: the phone page's HTTP server; tests inject a fake so no port ever opens. */
  createRemoteServer: (handler: RemoteHandler) => RemoteServer
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT'
}

/** The real surface: node fs/path, crypto ids and the shared MCP HTTP server with the app's version. */
export function createDefaultIo(appVersion: string): OfficeWiringIo {
  return {
    readFile: async (path) => {
      try {
        return await readFile(path, 'utf-8')
      } catch (error) {
        if (isMissingFile(error)) return null
        throw error
      }
    },
    readFileSync: (path) => {
      try {
        return readFileSync(path, 'utf-8')
      } catch (error) {
        if (isMissingFile(error)) return null
        throw error
      }
    },
    writeFile: (path, text) => writeFileAtomic(path, text),
    readdir: async (path) => {
      try {
        return await readdir(path)
      } catch (error) {
        if (isMissingFile(error)) return []
        throw error
      }
    },
    // A file at the path is not a folder to scan; anything unreadable is "does not exist" for the caller's message.
    exists: async (path) => {
      try {
        return (await stat(path)).isDirectory()
      } catch {
        return false
      }
    },
    fileExists: async (path) => {
      try {
        return (await stat(path)).isFile()
      } catch {
        return false
      }
    },
    mkdir: (path) => mkdir(path, { recursive: true }).then(() => undefined),
    copyFile: (from, to) => copyFile(from, to),
    removeFile: async (path) => {
      try {
        await unlink(path)
      } catch (error) {
        if (isMissingFile(error)) return
        throw error
      }
    },
    // A shell command, because the person writes it as they would in a terminal (npm install, pnpm run setup, ...).
    runCommand: (command, cwd, timeoutMs) =>
      new Promise((done) => {
        // exec already runs in the platform shell; a boolean `shell` is not a valid ExecOptions value.
        exec(
          command,
          { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 10 * 1024 * 1024 },
          (error, stdout, stderr) => {
            const rawCode = error === null ? undefined : (error as { code?: unknown }).code
            const code = error === null ? 0 : typeof rawCode === 'number' ? rawCode : -1
            done({ code, output: `${stdout}${stderr}` })
          }
        )
      }),
    writeFileSync: (path, data) => writeFileSync(path, data, 'utf-8'),
    mkdirSync: (path) => mkdirSync(path, { recursive: true }),
    join,
    resolve,
    sep,
    newToken: () => randomBytes(32).toString('hex'),
    newId: () => randomUUID(),
    now: () => Date.now(),
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    clearTimeout: (timer) => clearTimeout(timer),
    startServer: async (options) => {
      const server = createMcpHttpServer({ ...options, version: appVersion })
      const { port } = await server.start()
      return { port, stop: () => server.stop() }
    },
    randomBytes: (count) => randomBytes(count),
    lanAddresses: () => {
      const addresses: string[] = []
      for (const list of Object.values(networkInterfaces())) {
        for (const info of list ?? []) {
          // IPv4 only (the page builds http links) and no loopback (a phone cannot reach it).
          if (info.family === 'IPv4' && !info.internal) addresses.push(info.address)
        }
      }
      return addresses
    },
    createRemoteServer: (handler) => createNodeRemoteServer(handler)
  }
}
