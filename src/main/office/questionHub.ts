// Office mode (D101): the Question hub service. Questions for the real person live in one JSON file under
// <userData> (or the configured path); every change is read-modify-write and serialized so concurrent raises do not
// lose one. D105: a broken file is copied aside and reported before the hub starts empty; a file that cannot be read
// stops the change instead, so a transient read error never writes an empty list over open questions.
import type {
  OfficeAnswerInput,
  OfficeFlowApprovalRef,
  OfficeQuestion,
  OfficeRole
} from '../../shared/officeTypes'
import type { OfficeQuestionDraft } from './officeContract'
import { errorMessage, isRecord } from '../../shared/guards'
import {
  addQuestion,
  addQuestionBatch,
  answerQuestion,
  answerQuestions,
  expiredQuestions,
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
  /** D105: copies an unreadable file aside; null when there was nothing to copy. Absent = no copy is kept. */
  readonly backup?: (path: string) => Promise<string | null>
}

/** A load result: `readable` is false only when reading itself threw, which a change must never turn into a write. */
interface LoadedQuestions {
  readonly questions: readonly OfficeQuestion[]
  readonly readable: boolean
}

export interface QuestionHub {
  list(): Promise<readonly OfficeQuestion[]>
  raise(input: {
    readonly task: string
    readonly askedBy: OfficeRole
    readonly text: string
    readonly context?: string
    /** D122: the 'approve' step of the person's flow this question belongs to. */
    readonly flow?: OfficeFlowApprovalRef
    /** D122: when the unanswered approval counts as a yes (ms epoch). */
    readonly expiresAt?: number
  }): Promise<OfficeQuestion>
  /** D102: several structured questions for one task in one write; they share a new batchId. */
  raiseBatch(input: {
    readonly task: string
    readonly askedBy: OfficeRole
    readonly context?: string
    readonly questions: readonly OfficeQuestionDraft[]
    /** D122: the 'approve' step of the person's flow these questions belong to. */
    readonly flow?: OfficeFlowApprovalRef
    /** D122: when the unanswered approval counts as a yes (ms epoch). */
    readonly expiresAt?: number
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
  /** D122: open flow approvals whose answer-by time has come (expiresAt <= now). */
  expired(now: number): Promise<readonly OfficeQuestion[]>
}

export function createQuestionHub(deps: QuestionHubDeps): QuestionHub {
  /** The tail of the write chain; mutations run one after another so each reads the previous one's file. */
  let writes: Promise<void> = Promise.resolve()

  /** Keeps a copy of a file the hub cannot use, so the person can recover it after the hub starts empty. */
  async function reportUnreadable(filePath: string): Promise<void> {
    let backupPath: string | null = null
    if (deps.backup !== undefined) {
      try {
        backupPath = await deps.backup(filePath)
      } catch {
        // A copy that fails is reported like a missing one; the hub still starts empty rather than not at all.
      }
    }
    deps.onError(
      backupPath === null
        ? 'Question hub file was unreadable; it could not be copied. Starting empty.'
        : `Question hub file was unreadable; a copy was saved to ${backupPath}. Starting empty.`
    )
  }

  async function load(filePath: string): Promise<LoadedQuestions> {
    let text: string | null
    try {
      text = await deps.readFile(filePath)
    } catch (error) {
      deps.onError(`Question hub file could not be read: ${errorMessage(error)}`)
      return { questions: [], readable: false }
    }
    if (text === null) return { questions: [], readable: true }

    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      await reportUnreadable(filePath)
      return { questions: [], readable: true }
    }
    // parseQuestions also accepts only this shape; checking here lets the person see that the file was replaced.
    if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.questions)) {
      await reportUnreadable(filePath)
      return { questions: [], readable: true }
    }
    return { questions: parseQuestions(parsed), readable: true }
  }

  function mutate<T>(
    apply: (list: readonly OfficeQuestion[]) => { readonly list: readonly OfficeQuestion[]; readonly result: T; readonly write?: boolean }
  ): Promise<T> {
    const run = writes.then(async (): Promise<T> => {
      // Read inside the chain: a raise() that waited must see the write of the raise() before it.
      const filePath = deps.getPath()
      const loaded = await load(filePath)
      // A read that failed says nothing about the file's content: writing now would withdraw every open question.
      if (!loaded.readable) throw new Error('Question hub file could not be read; nothing was changed.')
      const { list, result, write } = apply(loaded.questions)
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
    list: async () => (await load(deps.getPath())).questions,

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

    isTaskPending: async (task) => hasOpenForTask((await load(deps.getPath())).questions, task),

    expired: async (now) => expiredQuestions((await load(deps.getPath())).questions, now)
  }
}
