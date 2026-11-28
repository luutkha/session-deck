// Office mode (D101): per-role knowledge hubs. Every Office role keeps a folder of markdown files under a configurable
// root, so each role's context is its own. This service resolves the root, sanitises folder and file names, and reads
// and writes those files safely; all IO and path work comes in through deps so tests use an in-memory fake.
import { errorMessage } from '../../shared/guards'

/** The I/O and path surface the hub needs; the app passes node's fs/path, tests pass fakes. */
export interface KnowledgeHubDeps {
  /** Root used while the user has not configured one (the app passes `<userData>/office-hubs`). */
  readonly defaultRoot: string
  /** Read on EVERY call: the user can change the hub root while the app runs. */
  readonly getConfig: () => { readonly hubRoot: string }
  readonly fs: {
    /** Recursive: creates the folder and any missing parent. */
    mkdir(path: string): Promise<void>
    /** null when the file is missing. */
    readFile(path: string): Promise<string | null>
    writeFile(path: string, data: string): Promise<void>
    /** [] when the folder is missing. */
    readdir(path: string): Promise<readonly string[]>
  }
  readonly join: (...parts: string[]) => string
  readonly resolve: (...parts: string[]) => string
  readonly sep: string
  readonly onError: (message: string) => void
}

export interface KnowledgeHub {
  /** The role folder's path, sanitised, under the current root. */
  hubPath(folder: string): string
  /** Creates the role folder and its README.md when missing; returns the folder path. */
  ensure(folder: string): Promise<string>
  /** The role's `.md` file names, sorted. */
  list(folder: string): Promise<readonly string[]>
  /** The file's text, or null when it does not exist. */
  read(folder: string, file: string): Promise<string | null>
  write(folder: string, file: string, content: string): Promise<void>
  /** Adds the content after a newline; creates the file when missing. */
  append(folder: string, file: string, content: string): Promise<void>
}

/** Content bound for one write: an office note, not a data dump (D101). */
export const MAX_HUB_CONTENT_CHARS = 200_000
/** Longest accepted file name, path included (Windows MAX_PATH headroom). */
const MAX_FILE_NAME_CHARS = 100
/** Folder used when a role folder name sanitises to nothing. */
const FALLBACK_FOLDER = 'role'

const README_TEXT = [
  '# Knowledge hub',
  '',
  "This folder is this role's own knowledge: notes, decisions and references kept between tasks.",
  'Write one markdown file per topic; read what is here before asking another role.',
  'Keep each file short and update it instead of deleting it, so the next task inherits the context.'
].join('\n')

/** A folder name that is safe on every file system: lowercase letters, digits, dash and underscore only. */
function safeFolder(folder: string): string {
  const cleaned = folder
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned === '' ? FALLBACK_FOLDER : cleaned
}

/** Why the name is refused, or null when it is a single plain `.md` name. */
function fileNameProblem(file: string): string | null {
  if (file === '') return 'the file name is empty'
  if (file.length > MAX_FILE_NAME_CHARS) return `the file name is longer than ${MAX_FILE_NAME_CHARS} characters`
  if (file.includes('/') || file.includes('\\')) return 'the file name contains a path separator'
  if (file.includes('..')) return 'the file name contains ".."'
  if (file.includes(':')) return 'the file name contains a colon'
  if (file.includes('\0')) return 'the file name contains a NUL character'
  if (!file.endsWith('.md')) return 'the file name must end in .md'
  return null
}

/** Throws a plain Error for a name that could leave the hub folder. */
function assertFileName(file: string): void {
  const problem = fileNameProblem(file)
  if (problem !== null) throw new Error(`Invalid knowledge hub file name: ${problem}`)
}

/** Throws when the content is over the cap; called before any IO so a rejected write changes nothing. */
function assertContentSize(content: string): void {
  if (content.length > MAX_HUB_CONTENT_CHARS) {
    throw new Error(`Knowledge hub content is too large: ${content.length} characters (max ${MAX_HUB_CONTENT_CHARS})`)
  }
}

/** One plain error for a failed file operation, so callers never see a raw fs error. */
function operationError(action: string, error: unknown): Error {
  return new Error(`Knowledge hub: ${action} failed: ${errorMessage(error)}`)
}

export function createKnowledgeHub(deps: KnowledgeHubDeps): KnowledgeHub {
  /** Config wins when set; re-read every time so a Settings change applies to the next call. */
  const root = (): string => {
    const configured = deps.getConfig().hubRoot.trim()
    return configured === '' ? deps.defaultRoot : configured
  }

  const hubPath = (folder: string): string => deps.join(root(), safeFolder(folder))

  /** The on-disk path of a file, after the name rules and a second check that it stays inside the hub folder. */
  const filePath = (folder: string, file: string): string => {
    assertFileName(file)
    const hub = hubPath(folder)
    const full = deps.resolve(hub, file)
    // resolve() collapses ".." and absolute parts: the prefix test is the last line of defence against escaping.
    if (!full.startsWith(deps.resolve(hub) + deps.sep)) {
      throw new Error('Invalid knowledge hub file name: it would leave the hub folder')
    }
    return full
  }

  const ensure = async (folder: string): Promise<string> => {
    const path = hubPath(folder)
    try {
      await deps.fs.mkdir(path)
    } catch (error) {
      const wrapped = operationError(`creating ${path}`, error)
      deps.onError(wrapped.message)
      throw wrapped
    }

    const readmePath = deps.join(path, 'README.md')
    try {
      if ((await deps.fs.readFile(readmePath)) === null) {
        await deps.fs.writeFile(readmePath, README_TEXT)
      }
    } catch (error) {
      const wrapped = operationError(`preparing ${readmePath}`, error)
      deps.onError(wrapped.message)
      throw wrapped
    }
    return path
  }

  const list = async (folder: string): Promise<readonly string[]> => {
    const path = hubPath(folder)
    try {
      const names = await deps.fs.readdir(path)
      return names.filter((name) => name.endsWith('.md')).sort()
    } catch (error) {
      deps.onError(operationError(`listing ${path}`, error).message)
      return []
    }
  }

  const read = async (folder: string, file: string): Promise<string | null> => {
    // Name errors throw: they are caller bugs, not a missing file.
    const path = filePath(folder, file)
    try {
      return await deps.fs.readFile(path)
    } catch (error) {
      deps.onError(operationError(`reading ${path}`, error).message)
      return null
    }
  }

  const write = async (folder: string, file: string, content: string): Promise<void> => {
    const path = filePath(folder, file)
    assertContentSize(content)
    try {
      await deps.fs.writeFile(path, content)
    } catch (error) {
      throw operationError(`writing ${path}`, error)
    }
  }

  const append = async (folder: string, file: string, content: string): Promise<void> => {
    const path = filePath(folder, file)
    assertContentSize(content)
    try {
      const existing = await deps.fs.readFile(path)
      // No leading blank line when the file exists but is empty.
      const next = existing === null || existing === '' ? content : `${existing}\n${content}`
      await deps.fs.writeFile(path, next)
    } catch (error) {
      throw operationError(`appending to ${path}`, error)
    }
  }

  return { hubPath, ensure, list, read, write, append }
}
