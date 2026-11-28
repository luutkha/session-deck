// Office mode (D101): the Office task store service. The Tech Lead's tasks live in one JSON file under <userData>
// (or the configured path); every change is read-modify-write and serialized so two concurrent calls do not lose one.
// D105: a broken file is copied aside and reported before the office starts empty; a file that cannot be read stops the
// change instead, so a transient read error never writes an empty list over every task.
import { errorMessage, isRecord } from '../../shared/guards'
import type { OfficeTask, OfficeTaskCreateInput, OfficeTaskPatch, OfficeTaskStore } from './officeContract'
import { addTask, parseTasks, patchTask, serializeTasks } from './officeTasksRules'

export interface OfficeTasksDeps {
  /** The resolved absolute file path; read on every call so a settings change takes effect immediately. */
  readonly getPath: () => string
  /** null when the file does not exist yet. */
  readonly readFile: (path: string) => Promise<string | null>
  readonly writeFile: (path: string, data: string) => Promise<void>
  readonly mkdirFor: (filePath: string) => Promise<void>
  readonly now: () => number
  readonly newId: () => string
  readonly onError: (message: string) => void
  /** Fires after every successful change (feeds a UI event). */
  readonly onChange: (tasks: readonly OfficeTask[]) => void
  /** D105: copies an unreadable file aside; null when there was nothing to copy. Absent = no copy is kept. */
  readonly backup?: (path: string) => Promise<string | null>
}

/** A load result: `readable` is false only when reading itself threw, which a change must never turn into a write. */
interface LoadedTasks {
  readonly tasks: readonly OfficeTask[]
  readonly readable: boolean
}

export function createOfficeTasks(deps: OfficeTasksDeps): OfficeTaskStore {
  /** The tail of the write chain; mutations run one after another so each reads the previous one's file. */
  let writes: Promise<void> = Promise.resolve()

  /** Keeps a copy of a file the office cannot use, so the person can recover it after the office starts empty. */
  async function reportUnreadable(filePath: string): Promise<void> {
    let backupPath: string | null = null
    if (deps.backup !== undefined) {
      try {
        backupPath = await deps.backup(filePath)
      } catch {
        // A copy that fails is reported like a missing one; the office still starts empty rather than not at all.
      }
    }
    deps.onError(
      backupPath === null
        ? 'Office tasks file was unreadable; it could not be copied. Starting empty.'
        : `Office tasks file was unreadable; a copy was saved to ${backupPath}. Starting empty.`
    )
  }

  async function load(filePath: string): Promise<LoadedTasks> {
    let text: string | null
    try {
      text = await deps.readFile(filePath)
    } catch (error) {
      deps.onError(`Office tasks file could not be read: ${errorMessage(error)}`)
      return { tasks: [], readable: false }
    }
    if (text === null) return { tasks: [], readable: true }

    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      await reportUnreadable(filePath)
      return { tasks: [], readable: true }
    }
    // parseTasks also accepts only this shape; checking here lets the person see that the file was replaced.
    if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.tasks)) {
      await reportUnreadable(filePath)
      return { tasks: [], readable: true }
    }
    return { tasks: parseTasks(parsed), readable: true }
  }

  function mutate<T>(
    apply: (list: readonly OfficeTask[]) => { readonly list: readonly OfficeTask[]; readonly result: T }
  ): Promise<T> {
    const run = writes.then(async (): Promise<T> => {
      // Read inside the chain: a create() that waited must see the write of the create() before it.
      const filePath = deps.getPath()
      const loaded = await load(filePath)
      // A read that failed says nothing about the file's content: writing now would erase every task in it.
      if (!loaded.readable) throw new Error('Office tasks file could not be read; nothing was changed.')
      const { list, result } = apply(loaded.tasks)
      await deps.mkdirFor(filePath)
      await deps.writeFile(filePath, serializeTasks(list))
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

  return {
    list: async () => (await load(deps.getPath())).tasks,

    get: async (id) => (await load(deps.getPath())).tasks.find((task) => task.id === id),

    create: (input: OfficeTaskCreateInput) =>
      mutate((list) => {
        const { list: next, task } = addTask(list, input, deps.newId(), deps.now())
        return { list: next, result: task }
      }),

    update: (id: string, patch: OfficeTaskPatch) =>
      mutate((list) => {
        const { list: next, task } = patchTask(list, id, patch, deps.now())
        return { list: next, result: task }
      })
  }
}
