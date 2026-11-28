// Office mode (D101): the helpers the Office wiring needs but does not want to own: the developer lookup rule (pure, so
// the Tech Lead's name matching is tested apart), the send refusal check (Jarvis reports a trust question as text, not
// as a thrown error) and the real fs/path/ids/timers/MCP-server surface the wiring injects.
// Kept out of officeWiring.ts so that file stays small; tests pass a Partial<OfficeWiringIo> to replace any of it.
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import type { IncomingHttpHeaders } from 'node:http'
import { join, resolve, sep } from 'node:path'
import { errorMessage } from '../../shared/guards'
import { createMcpHttpServer } from '../jarvis/mcpHttpServer'
import type { McpTool } from '../jarvis/mcpProtocol'
import type { OfficeDeveloperInfo } from './officeContract'
import type { OfficeSettingsFile } from '../../shared/officeTypes'
import { defaultOfficeSettings, parseOfficeSettings, serializeOfficeSettings } from './officeConfigFile'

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
  mkdir(path: string): Promise<void>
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
  startServer: StartServer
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
    writeFile: (path, text) => writeFile(path, text, 'utf-8'),
    readdir: async (path) => {
      try {
        return await readdir(path)
      } catch (error) {
        if (isMissingFile(error)) return []
        throw error
      }
    },
    mkdir: (path) => mkdir(path, { recursive: true }).then(() => undefined),
    writeFileSync: (path, data) => writeFileSync(path, data, 'utf-8'),
    mkdirSync: (path) => mkdirSync(path, { recursive: true }),
    join,
    resolve,
    sep,
    newToken: () => randomBytes(32).toString('hex'),
    newId: () => randomUUID(),
    now: () => Date.now(),
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (timer) => clearTimeout(timer),
    startServer: async (options) => {
      const server = createMcpHttpServer({ ...options, version: appVersion })
      const { port } = await server.start()
      return { port, stop: () => server.stop() }
    }
  }
}

/**
 * The developer lookup the Tech Lead's tools use: exact id wins (it is unambiguous), then an exact name, then a unique
 * substring. Two matches are refused rather than guessing which developer to type into.
 */
export function findDeveloper(developers: readonly OfficeDeveloperInfo[], nameOrId: string): OfficeDeveloperInfo | undefined {
  const wanted = nameOrId.trim()
  if (wanted === '') return undefined
  const byId = developers.find((developer) => developer.sessionId === wanted)
  if (byId !== undefined) return byId
  const lower = wanted.toLowerCase()
  const exact = developers.filter((developer) => developer.name.trim().toLowerCase() === lower)
  if (exact.length === 1) return exact[0]
  if (exact.length > 1) return undefined
  const partial = developers.filter((developer) => developer.name.toLowerCase().includes(lower))
  return partial.length === 1 ? partial[0] : undefined
}

/** Any thrown value as one plain Error: an IPC rejection (or a tool failure) must not leak an object to the renderer. */
export function plainError(error: unknown): Error {
  return new Error(errorMessage(error))
}

/** The part of Jarvis's send_prompt refusal that means Claude asked the folder-trust question and nothing was typed. */
const TRUST_REFUSAL = 'asking whether to trust'

/**
 * Jarvis's send_prompt does not throw while Claude asks "Do you trust the files in this folder?"; it returns the
 * refusal as result text. A caller that drops that text reports a delivery that never happened, so every Office send
 * turns it into an error and lets the existing failure handling (a task note, an error to the person) take over.
 */
export function assertPromptTyped(sessionName: string, result: string): void {
  if (!result.toLowerCase().includes(TRUST_REFUSAL)) return
  const detail = result.trim()
  throw new Error(
    detail === ''
      ? `"${sessionName}" is asking whether to trust its folder. Nothing was typed.`
      : detail
  )
}

export interface OfficeSettingsStoreDeps {
  readonly officeDir: string
  readonly configPath: string
  readonly readFileSync: (path: string) => string | null
  readonly writeFile: (path: string, text: string) => Promise<void>
  readonly mkdir: (path: string) => Promise<void>
  readonly onError: (error: unknown) => void
}

export interface OfficeSettingsStore {
  /** Parsed on EVERY call: a Settings save applies to the next getter, not to the next app start. */
  read(): OfficeSettingsFile
  /** Writes are chained, so two quick saves cannot interleave their file writes. */
  write(settings: OfficeSettingsFile): Promise<void>
}

export function createOfficeSettingsStore(deps: OfficeSettingsStoreDeps): OfficeSettingsStore {
  let writes: Promise<void> = Promise.resolve()
  return {
    read(): OfficeSettingsFile {
      try {
        const text = deps.readFileSync(deps.configPath)
        return text === null ? defaultOfficeSettings() : parseOfficeSettings(JSON.parse(text))
      } catch (error) {
        deps.onError(error)
        return defaultOfficeSettings()
      }
    },
    write(settings: OfficeSettingsFile): Promise<void> {
      const text = serializeOfficeSettings(settings)
      const run = writes.then(async () => {
        await deps.mkdir(deps.officeDir)
        await deps.writeFile(deps.configPath, text)
      })
      writes = run.catch(() => undefined)
      return run
    }
  }
}

/** Settings.hubRoot wins; empty means the default folder under <userData>/office. */
export function resolvedHubRoot(settings: OfficeSettingsFile, defaultHubRoot: string): string {
  return settings.hubRoot !== '' ? settings.hubRoot : defaultHubRoot
}

/** Settings.questionHubPath wins; empty means the default file under <userData>/office. */
export function resolvedQuestionPath(settings: OfficeSettingsFile, defaultQuestionPath: string): string {
  return settings.questionHubPath !== '' ? settings.questionHubPath : defaultQuestionPath
}
