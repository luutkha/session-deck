// Office mode (D101): the Office task store service. The Tech Lead's tasks live in one JSON file under <userData>
// (or the configured path); every change is read-modify-write and serialized so two concurrent calls do not lose one.
// A broken or unreadable file is empty and reported, never fatal.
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
}

export function createOfficeTasks(deps: OfficeTasksDeps): OfficeTaskStore {
  /** The tail of the write chain; mutations run one after another so each reads the previous one's file. */
  let writes: Promise<void> = Promise.resolve()

  async function load(filePath: string): Promise<readonly OfficeTask[]> {
    let text: string | null
    try {
      text = await deps.readFile(filePath)
    } catch (error) {
      deps.onError(`Office tasks file could not be read: ${errorMessage(error)}`)
      return []
    }
    if (text === null) return []

    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (error) {
      deps.onError(`Office tasks file is not valid JSON: ${errorMessage(error)}`)
      return []
    }
    // parseTasks also accepts only this shape; checking here lets the person see that the file was replaced.
    if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.tasks)) {
      deps.onError('Office tasks file has an unexpected shape; starting empty.')
      return []
    }
    return parseTasks(parsed)
  }

  function mutate<T>(
    apply: (list: readonly OfficeTask[]) => { readonly list: readonly OfficeTask[]; readonly result: T }
  ): Promise<T> {
    const run = writes.then(async (): Promise<T> => {
      // Read inside the chain: a create() that waited must see the write of the create() before it.
      const filePath = deps.getPath()
      const current = await load(filePath)
      const { list, result } = apply(current)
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
    list: () => load(deps.getPath()),

    get: async (id) => (await load(deps.getPath())).find((task) => task.id === id),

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
