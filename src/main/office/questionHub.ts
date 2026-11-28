// Office mode (D101): the Question hub service. Questions for the real person live in one JSON file under
// <userData> (or the configured path); every change is read-modify-write and serialized so concurrent raises do not
// lose one. A broken or unreadable file is empty and reported, never fatal.
import type { OfficeAnswerInput, OfficeQuestion, OfficeRole } from '../../shared/officeTypes'
import type { OfficeQuestionDraft } from './officeContract'
import { errorMessage, isRecord } from '../../shared/guards'
import {
  addQuestion,
  addQuestionBatch,
  answerQuestion,
  answerQuestions,
  isTaskPending as hasOpenForTask,
  parseQuestions,
  serializeQuestions,
  withdrawForTask as withdrawForTaskRule
} from './questionHubRules'

export interface QuestionHubDeps {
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
  readonly onChange: (questions: readonly OfficeQuestion[]) => void
}

export interface QuestionHub {
  list(): Promise<readonly OfficeQuestion[]>
  raise(input: { readonly task: string; readonly askedBy: OfficeRole; readonly text: string; readonly context?: string }): Promise<OfficeQuestion>
  /** D102: several structured questions for one task in one write; they share a new batchId. */
  raiseBatch(input: {
    readonly task: string
    readonly askedBy: OfficeRole
    readonly context?: string
    readonly questions: readonly OfficeQuestionDraft[]
  }): Promise<readonly OfficeQuestion[]>
  answer(id: string, answer: string): Promise<OfficeQuestion>
  /** D102: structured answers in one write (all or nothing); returns the answered questions. */
  answerMany(answers: readonly OfficeAnswerInput[]): Promise<readonly OfficeQuestion[]>
  /**
   * D104: closes every open question of a task without an answer (the task was cancelled or the hold released) and
   * resolves with the ones it closed; nothing changes when the task had no open question.
   */
  withdrawForTask(taskId: string, reason: string): Promise<readonly OfficeQuestion[]>
  isTaskPending(task: string): Promise<boolean>
}

export function createQuestionHub(deps: QuestionHubDeps): QuestionHub {
  /** The tail of the write chain; mutations run one after another so each reads the previous one's file. */
  let writes: Promise<void> = Promise.resolve()

  async function load(filePath: string): Promise<readonly OfficeQuestion[]> {
    let text: string | null
    try {
      text = await deps.readFile(filePath)
    } catch (error) {
      deps.onError(`Question hub file could not be read: ${errorMessage(error)}`)
      return []
    }
    if (text === null) return []

    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (error) {
      deps.onError(`Question hub file is not valid JSON: ${errorMessage(error)}`)
      return []
    }
    // parseQuestions also accepts only this shape; checking here lets the person see that the file was replaced.
    if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.questions)) {
      deps.onError('Question hub file has an unexpected shape; starting empty.')
      return []
    }
    return parseQuestions(parsed)
  }

  function mutate<T>(
    apply: (list: readonly OfficeQuestion[]) => { readonly list: readonly OfficeQuestion[]; readonly result: T; readonly write?: boolean }
  ): Promise<T> {
    const run = writes.then(async (): Promise<T> => {
      // Read inside the chain: a raise() that waited must see the write of the raise() before it.
      const filePath = deps.getPath()
      const current = await load(filePath)
      const { list, result, write } = apply(current)
      // A change that touched nothing (no open question for the task) must not rewrite the file or fire the UI.
      if (write === false) return result
      await deps.mkdirFor(filePath)
      await deps.writeFile(filePath, serializeQuestions(list))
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

    raise: (input) =>
      mutate((list) => {
        const { list: next, question } = addQuestion(list, input, deps.newId(), deps.now())
        return { list: next, result: question }
      }),

    answer: (id, answer) =>
      mutate((list) => {
        const { list: next, question } = answerQuestion(list, id, answer, deps.now())
        return { list: next, result: question }
      }),

    raiseBatch: (input) =>
      mutate((list) => {
        // One id per question, then the batch id: every question of the card shares it.
        const ids = input.questions.map(() => deps.newId())
        const { list: next, questions } = addQuestionBatch(list, input, ids, deps.newId(), deps.now())
        return { list: next, result: questions }
      }),

    answerMany: (answers) =>
      mutate((list) => {
        const { list: next, questions } = answerQuestions(list, answers, deps.now())
        return { list: next, result: questions }
      }),

    withdrawForTask: (taskId, reason) =>
      mutate((list) => {
        const { list: next, withdrawn } = withdrawForTaskRule(list, taskId, reason, deps.now())
        return { list: next, result: withdrawn, write: withdrawn.length > 0 }
      }),

    isTaskPending: async (task) => hasOpenForTask(await load(deps.getPath()), task)
  }
}
