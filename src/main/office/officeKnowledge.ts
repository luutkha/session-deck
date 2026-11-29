// Office mode (D103): knowledge building. Jarvis scans one project folder with its own file tools and writes notes into
// every adviser's knowledge hub. This module keeps the record of those builds (one JSON file) and writes the
// instructions Jarvis follows. IO is injected, so the rules are tested without Electron or a disk.
import type { BuiltinOfficeRole, OfficeKnowledgeEntry, OfficeRole } from '../../shared/officeTypes'
import { isBuiltinRole } from '../../shared/officeTypes'
import { errorMessage, isRecord } from '../../shared/guards'

/** A build record is small; 50 folders is already more projects than one office keeps current. */
export const KNOWLEDGE_ENTRIES_MAX = 50
/** Longest folder path accepted (a sanity cap, not the Windows path limit). */
export const KNOWLEDGE_FOLDER_MAX = 500
/** What Jarvis says it wrote: one short paragraph keeps the card readable. */
export const KNOWLEDGE_SUMMARY_MAX = 2000

/**
 * What each built-in role needs from a project. The Tech Lead and the Developer need the code map; the advisers need
 * the part of the project their own questions are about. Custom roles use their template summary instead.
 */
export const ROLE_FOCUS: Readonly<Record<BuiltinOfficeRole, string>> = {
  pm: 'quick triage and routing: which role should take a task first, and what minimal context each handoff needs',
  techlead:
    'the overview of the project, an architecture map, the main modules, the coding conventions, how to build and run it, and where things live',
  ba: 'what the product is for, who its users are, its features, the business rules, a glossary and the open questions',
  sa: 'the architecture, the stack, the deployment, the environments, CI/CD, infrastructure as code, security and configuration',
  dba: 'the schema, the tables and their relations, the migrations, the important queries, the indexes and how the data is kept safe',
  tester:
    'the test frameworks, how to run the unit, integration and end-to-end tests, the coverage, the fixtures, the risky and untested areas, and the build command',
  developer:
    'the coding conventions, the folder structure, the patterns, the lint and format rules, and the commit rules'
}

/** One adviser's destination and what it needs: built by the wiring from the office's templates and hub paths. */
export interface KnowledgeTarget {
  /** Any role with a hub: the advisers and the Developer. */
  readonly role: OfficeRole
  readonly title: string
  readonly summary: string
  /** The role's knowledge hub folder (absolute). */
  readonly hubPath: string
}

/** A stored entry is usable only when its folder, status and start time make sense; anything else is dropped. */
function parseEntry(raw: unknown): OfficeKnowledgeEntry | null {
  if (!isRecord(raw)) return null
  const { folder, status, startedAt, finishedAt, summary } = raw
  if (typeof folder !== 'string') return null
  const cleanFolder = folder.trim()
  if (cleanFolder.length === 0 || cleanFolder.length > KNOWLEDGE_FOLDER_MAX) return null
  if (status !== 'building' && status !== 'ready') return null
  if (typeof startedAt !== 'number' || !Number.isFinite(startedAt)) return null
  if (finishedAt !== undefined && finishedAt !== null && (typeof finishedAt !== 'number' || !Number.isFinite(finishedAt))) {
    return null
  }
  if (summary !== undefined && summary !== null && typeof summary !== 'string') return null

  return {
    folder: cleanFolder,
    status,
    startedAt,
    ...(typeof finishedAt === 'number' ? { finishedAt } : {}),
    // A hand-edited summary is cut, not dropped: the entry itself is still valid.
    ...(typeof summary === 'string' && summary.trim().length > 0
      ? { summary: summary.trim().slice(0, KNOWLEDGE_SUMMARY_MAX) }
      : {})
  }
}

/**
 * The parsed JSON of the knowledge file (`{ version: 1, entries: [...] }`). Anything else is empty; broken entries are
 * dropped one by one. The newest entries are kept (new builds are appended), like the Question hub file.
 */
export function parseKnowledge(raw: unknown): readonly OfficeKnowledgeEntry[] {
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.entries)) return []
  const entries = raw.entries.map(parseEntry).filter((entry): entry is OfficeKnowledgeEntry => entry !== null)
  return entries.slice(-KNOWLEDGE_ENTRIES_MAX)
}

/** The file text: versioned, readable, with a trailing newline so the file ends like every other one here. */
export function serializeKnowledge(entries: readonly OfficeKnowledgeEntry[]): string {
  return `${JSON.stringify({ version: 1, entries }, null, 2)}\n`
}

/** How two folder paths name the same build: Windows ignores case and a trailing separator is the same folder. */
function folderKey(folder: string): string {
  return folder.trim().replace(/[\\/]+$/, '').trim().toLowerCase()
}

/** The folder to store: trimmed, non-empty and short enough; throws a plain Error a person can act on. */
function checkedFolder(raw: string): string {
  const folder = typeof raw === 'string' ? raw.trim() : ''
  if (folder.length === 0) throw new Error('A knowledge build needs the folder to scan.')
  if (folder.length > KNOWLEDGE_FOLDER_MAX) {
    throw new Error(`The folder is longer than ${String(KNOWLEDGE_FOLDER_MAX)} characters.`)
  }
  return folder
}

/** A folder name that is safe as one folder on every file system: `C:\work\My App` becomes `my-app`. */
function folderSlug(folder: string): string {
  const parts = folder
    .trim()
    .split(/[\\/]+/)
    // A drive root has no project name of its own; a bare "C:" would otherwise become the slug "c".
    .filter((part) => part.length > 0 && !/^[a-zA-Z]:$/.test(part))
  const name = parts.at(-1) ?? 'project'
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug.length > 0 ? slug : 'project'
}

/** What one role needs: its built-in focus, or the summary the person wrote for a custom role. */
function focusOf(target: KnowledgeTarget): string {
  const summary = target.summary.trim()
  if (isBuiltinRole(target.role)) return ROLE_FOCUS[target.role]
  return summary.length > 0 ? summary : `what a ${target.title.trim() || target.role} needs to know about this project`
}

/**
 * D103: the markdown Jarvis follows after office_build_knowledge. It says which folder to scan, what to skip and what
 * must never be copied, then for every adviser where its notes go, what that role needs and how to index them. Jarvis
 * writes the files itself with its own tools, then calls office_knowledge_done.
 */
export function buildKnowledgeInstruction(input: {
  readonly folder: string
  readonly targets: readonly KnowledgeTarget[]
}): string {
  const folder = input.folder.trim()
  const slug = folderSlug(folder)
  const lines: string[] = [
    '# Build the Office knowledge hubs',
    '',
    'You are building the knowledge every Office adviser starts from for one project. Read the project yourself and write',
    'short, role-specific notes as markdown files. Do not ask the person what the project is: find out from the files.',
    '',
    `Folder to scan: \`${folder}\``,
    '',
    '## What to scan',
    '- README and docs: what the project is, how it is meant to be used and any design notes.',
    '- Package and build files (package.json, pyproject.toml, *.csproj, Makefile, ...): the commands to install, build and run.',
    '- Configs (tsconfig, bundler and lint configs, env examples): how the project is put together.',
    '- The source structure and its main modules: where the important code lives and how the pieces talk.',
    '- Schema and migrations: the data model and how it changes.',
    '- Infrastructure files (Docker, CI/CD, Terraform, Kubernetes, ...): how it is deployed and configured.',
    '- Tests and fixtures: what is covered, how it is run and where the gaps are.',
    '',
    '## Skip and protect',
    '- SKIP `.git`, `node_modules`, build output (`build`, `dist`, `out`), vendored third-party code and binary files.',
    '- Never copy secrets into a hub: no `.env` values, keys, tokens or passwords. Say what a secret is for and where it is',
    '  configured, never its value.',
    '',
    '## What to write, for every adviser',
    `Write the notes into \`<hub>/project/${slug}/\` for each adviser below. On a rebuild, delete what is in that folder`,
    '  first, so no stale note from an earlier build stays behind (it is only ever written by this build).',
    `- \`overview.md\` first: what the project is, how it is built and run, and where its main parts live.`,
    '- Then a few topic files that answer that role\'s questions, one topic per file. Keep every file under ~300 lines.',
    '- Cite the source file paths you learned from (for example `src/main/app.ts` or `docs/schema.md`), so the adviser can',
    '  go back to the real file.',
    '- A role with nothing relevant in this project gets a short `overview.md` that says so and names what you looked at.',
    `- Never touch \`<hub>/manual/\`: that folder holds the adviser's own notes and is not yours to change.`,
    '',
    '## Then index it',
    `Create or update \`<hub>/INDEX.md\` for every adviser: list every file under \`project/\` with a one-line description.`,
    "Keep the lines for other projects in that INDEX.md; only add or update this project's section. Never touch `manual/`.",
    '',
    '## Advisers'
  ]

  if (input.targets.length === 0) {
    lines.push('- There is no adviser to build for right now. Write nothing; say so in your summary.')
  } else {
    for (const target of input.targets) {
      lines.push(
        `- ${target.title.trim()} (${target.role}): hub \`${target.hubPath.trim()}\`; focus: ${focusOf(target)}`
      )
    }
  }

  lines.push(
    '',
    '## When you are done',
    `Call \`office_knowledge_done\` with the folder \`${folder}\` and a one-paragraph summary: which notes you wrote for`,
    'which adviser, and anything the roles should know that the files did not say. Call it once, after every hub file is',
    'written.'
  )
  return lines.join('\n')
}

export interface KnowledgeStoreDeps {
  /** The resolved absolute file path; read on every call so a settings change takes effect immediately. */
  readonly getPath: () => string
  /** null when the file does not exist yet. */
  readonly readFile: (path: string) => Promise<string | null>
  readonly writeFile: (path: string, data: string) => Promise<void>
  readonly mkdirFor: (filePath: string) => Promise<void>
  readonly now: () => number
  readonly onError: (message: string) => void
  /** Fires after every successful change (feeds a UI event). */
  readonly onChange: (entries: readonly OfficeKnowledgeEntry[]) => void
  /** D105: copies an unreadable file aside; null when there was nothing to copy. Absent = no copy is kept. */
  readonly backup?: (path: string) => Promise<string | null>
}

/** A load result: `readable` is false only when reading itself threw, which a change must never turn into a write. */
interface LoadedEntries {
  readonly entries: readonly OfficeKnowledgeEntry[]
  readonly readable: boolean
}

export interface KnowledgeStore {
  list(): Promise<readonly OfficeKnowledgeEntry[]>
  /** Marks the folder as building now and clears the result of its previous build. */
  start(folder: string): Promise<OfficeKnowledgeEntry>
  /** Marks the folder ready with Jarvis's summary; an unknown folder becomes a new ready entry. */
  finish(folder: string, summary: string): Promise<OfficeKnowledgeEntry>
}

export function createKnowledgeStore(deps: KnowledgeStoreDeps): KnowledgeStore {
  /** The tail of the write chain; mutations run one after another so each reads the previous one's file. */
  let writes: Promise<void> = Promise.resolve()

  /** Keeps a copy of a file the store cannot use, so the person can recover it after the store starts empty. */
  async function reportUnreadable(filePath: string): Promise<void> {
    let backupPath: string | null = null
    if (deps.backup !== undefined) {
      try {
        backupPath = await deps.backup(filePath)
      } catch {
        // A copy that fails is reported like a missing one; the store still starts empty rather than not at all.
      }
    }
    deps.onError(
      backupPath === null
        ? 'Knowledge file was unreadable; it could not be copied. Starting empty.'
        : `Knowledge file was unreadable; a copy was saved to ${backupPath}. Starting empty.`
    )
  }

  async function load(filePath: string): Promise<LoadedEntries> {
    let text: string | null
    try {
      text = await deps.readFile(filePath)
    } catch (error) {
      deps.onError(`Knowledge file could not be read: ${errorMessage(error)}`)
      return { entries: [], readable: false }
    }
    if (text === null) return { entries: [], readable: true }

    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      await reportUnreadable(filePath)
      return { entries: [], readable: true }
    }
    // parseKnowledge also accepts only this shape; checking here lets the person see that the file was replaced.
    if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.entries)) {
      await reportUnreadable(filePath)
      return { entries: [], readable: true }
    }
    return { entries: parseKnowledge(parsed), readable: true }
  }

  function mutate<T>(
    apply: (list: readonly OfficeKnowledgeEntry[]) => { readonly list: readonly OfficeKnowledgeEntry[]; readonly result: T }
  ): Promise<T> {
    const run = writes.then(async (): Promise<T> => {
      // Read inside the chain: a start() that waited must see the write of the start() before it.
      const filePath = deps.getPath()
      const loaded = await load(filePath)
      // A read that failed says nothing about the file's content: writing now would erase every build record.
      if (!loaded.readable) throw new Error('Knowledge file could not be read; nothing was changed.')
      const { list, result } = apply(loaded.entries)
      await deps.mkdirFor(filePath)
      await deps.writeFile(filePath, serializeKnowledge(list))
      deps.onChange(list)
      return result
    })
    // A rejected mutation (bad input, failed write) must not block the next one.
    writes = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  /** Replace the entry of the same folder in place, or append a new one; the oldest beyond the cap fall off. */
  function put(list: readonly OfficeKnowledgeEntry[], entry: OfficeKnowledgeEntry): readonly OfficeKnowledgeEntry[] {
    const key = folderKey(entry.folder)
    const index = list.findIndex((item) => folderKey(item.folder) === key)
    if (index < 0) return [...list, entry].slice(-KNOWLEDGE_ENTRIES_MAX)
    const next = [...list]
    next[index] = entry
    return next
  }

  return {
    list: async () => (await load(deps.getPath())).entries,

    start: (rawFolder) =>
      mutate((list) => {
        const folder = checkedFolder(rawFolder)
        // A rebuild starts from nothing: the old summary and finish time would describe notes Jarvis is replacing.
        const entry: OfficeKnowledgeEntry = { folder, status: 'building', startedAt: deps.now() }
        return { list: put(list, entry), result: entry }
      }),

    finish: (rawFolder, rawSummary) =>
      mutate((list) => {
        const folder = checkedFolder(rawFolder)
        const now = deps.now()
        const summary = (typeof rawSummary === 'string' ? rawSummary : '').trim().slice(0, KNOWLEDGE_SUMMARY_MAX)
        const key = folderKey(folder)
        const existing = list.find((item) => folderKey(item.folder) === key)
        const entry: OfficeKnowledgeEntry = {
          // Finishing an unknown folder still records a result, so a build that outlived a file edit is not lost.
          folder: existing?.folder ?? folder,
          status: 'ready',
          startedAt: existing?.startedAt ?? now,
          finishedAt: now,
          ...(summary.length > 0 ? { summary } : {})
        }
        return { list: put(list, entry), result: entry }
      })
  }
}
