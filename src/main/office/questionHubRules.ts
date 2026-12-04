// Office mode (D101, D102, D104): the Question hub's pure rules. A question no office role could answer goes to the
// real person, and its task stays pending until they answer; D102 raises them in structured batches (single, multi,
// text, yes/no) and answers them all at once; D104 withdraws them when the task closes and never prunes an open one. No
// IO here: parsing the stored file, adding, answering and withdrawing questions.
import {
  OFFICE_QUESTION_KINDS,
  isOfficeRole,
  type OfficeAnswerData,
  type OfficeAnswerInput,
  type OfficeFlowApprovalRef,
  type OfficeQuestion,
  type OfficeQuestionKind,
  type OfficeQuestionOption,
  type OfficeRole
} from '../../shared/officeTypes'
import { isRecord } from '../../shared/guards'

export const QUESTION_TEXT_MAX = 2000
export const QUESTION_CONTEXT_MAX = 4000
export const QUESTION_ANSWER_MAX = 4000
export const QUESTION_TASK_MAX = 200
export const QUESTIONS_MAX = 500
/** D102: an option id and label stay short enough to render in one line of the Question hub. */
export const QUESTION_OPTION_ID_MAX = 40
export const QUESTION_OPTION_LABEL_MAX = 200
export const QUESTION_OPTION_DESCRIPTION_MAX = 500
export const QUESTION_OPTIONS_MAX = 12
export const QUESTION_BATCH_ID_MAX = 100
/** D102: one card in the Question hub stays readable; more than this is several decisions. */
export const QUESTIONS_PER_BATCH_MAX = 10

/** One structured question the Tech Lead raises (office_raise_question); mirrors OfficeQuestionDraft. */
export interface QuestionBatchDraft {
  readonly text: string
  readonly kind: OfficeQuestionKind
  readonly options?: readonly OfficeQuestionOption[]
  readonly recommended?: string
  readonly allowOther?: boolean
}

export interface QuestionBatchInput {
  readonly task: string
  readonly askedBy: OfficeRole
  readonly context?: string
  readonly questions: readonly QuestionBatchDraft[]
  /** D122: an 'approve' step of the person's flow these questions belong to. */
  readonly flow?: OfficeFlowApprovalRef
  /** D122: when the unanswered approval counts as a yes (ms epoch). */
  readonly expiresAt?: number
}

export function isQuestionKind(value: unknown): value is OfficeQuestionKind {
  return typeof value === 'string' && (OFFICE_QUESTION_KINDS as readonly string[]).includes(value)
}

/** A stored option, or null when it is broken: one bad option is dropped, never the question. */
function parseOption(raw: unknown): OfficeQuestionOption | null {
  if (!isRecord(raw)) return null
  if (typeof raw.id !== 'string' || typeof raw.label !== 'string') return null
  const id = raw.id.trim()
  const label = raw.label.trim()
  if (id.length === 0 || id.length > QUESTION_OPTION_ID_MAX) return null
  if (label.length === 0 || label.length > QUESTION_OPTION_LABEL_MAX) return null
  const description = typeof raw.description === 'string' ? raw.description.trim().slice(0, QUESTION_OPTION_DESCRIPTION_MAX) : ''
  return { id, label, ...(description.length > 0 ? { description } : {}) }
}

/** The options that survive parsing (unique ids, at most QUESTION_OPTIONS_MAX); undefined when none is left. */
function parseOptions(raw: unknown): readonly OfficeQuestionOption[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const options: OfficeQuestionOption[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const option = parseOption(item)
    if (option === null || seen.has(option.id)) continue
    seen.add(option.id)
    options.push(option)
    if (options.length >= QUESTION_OPTIONS_MAX) break
  }
  return options.length > 0 ? options : undefined
}

/** 'confirm' recommends "yes"/"no"; the other kinds recommend one of their own option ids. */
function parseRecommended(
  raw: unknown,
  kind: OfficeQuestionKind | undefined,
  options: readonly OfficeQuestionOption[] | undefined
): string | undefined {
  if (typeof raw !== 'string') return undefined
  const recommended = raw.trim()
  if (kind === 'confirm') return recommended === 'yes' || recommended === 'no' ? recommended : undefined
  return options?.some((option) => option.id === recommended) === true ? recommended : undefined
}

function parseBatchId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const batchId = raw.trim().slice(0, QUESTION_BATCH_ID_MAX)
  return batchId.length > 0 ? batchId : undefined
}

/** D122: a stored flow approval reference, or undefined when any part is broken (the question itself stays). */
/** step -1 = the built-in auto-land (no flow step); attempt 0 = never dispatched yet. */
function parseFlowRef(raw: unknown): OfficeFlowApprovalRef | undefined {
  if (!isRecord(raw)) return undefined
  if (typeof raw.taskId !== 'string' || raw.taskId.trim().length === 0) return undefined
  if (typeof raw.step !== 'number' || !Number.isInteger(raw.step) || raw.step < -1) return undefined
  if (typeof raw.attempt !== 'number' || !Number.isInteger(raw.attempt) || raw.attempt < 0) return undefined
  return { taskId: raw.taskId.trim().slice(0, QUESTION_TASK_MAX), step: raw.step, attempt: raw.attempt }
}

/** D122: when an unanswered flow approval counts as a yes (ms epoch); a broken time is dropped. */
function parseExpiresAt(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined
  return raw
}

/** The structured answer of an answered entry; undefined when absent or broken (the readable `answer` stays). */
function parseAnswerData(raw: unknown): OfficeAnswerData | undefined {
  if (!isRecord(raw)) return undefined
  if (raw.selected !== undefined && !Array.isArray(raw.selected)) return undefined
  if (raw.text !== undefined && typeof raw.text !== 'string') return undefined

  const selected = (Array.isArray(raw.selected) ? raw.selected : [])
    .filter((id): id is string => typeof id === 'string')
    .map((id) => id.trim())
    .filter((id) => id.length > 0)
  const text = typeof raw.text === 'string' ? raw.text.trim().slice(0, QUESTION_ANSWER_MAX) : ''
  if (selected.length === 0 && text.length === 0) return undefined
  return { selected, text }
}

/** One parsed stored entry, or null when it is broken: a bad entry is dropped, never the whole file. */
function parseQuestion(raw: unknown): OfficeQuestion | null {
  if (!isRecord(raw)) return null
  const { id, task, askedBy, text, context, status, answer, createdAt, answeredAt } = raw

  if (typeof id !== 'string' || id.trim().length === 0) return null
  if (typeof task !== 'string' || task.trim().length === 0) return null
  if (!isOfficeRole(askedBy)) return null
  if (typeof text !== 'string' || text.trim().length === 0) return null
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return null
  if (status !== 'open' && status !== 'answered' && status !== 'withdrawn') return null
  if (context !== undefined && context !== null && typeof context !== 'string') return null

  // D102 fields are optional: an unknown kind means an old (or hand-edited) entry, which reads as text.
  const kind = isQuestionKind(raw.kind) ? raw.kind : undefined
  const options = parseOptions(raw.options)
  const recommended = parseRecommended(raw.recommended, kind, options)
  const batchId = parseBatchId(raw.batchId)
  const allowOther = typeof raw.allowOther === 'boolean' ? raw.allowOther : undefined
  // D122: a flow approval's task/step/attempt and its expiry are optional too.
  const flow = parseFlowRef(raw.flow)
  const expiresAt = parseExpiresAt(raw.expiresAt)

  const base = {
    id: id.trim(),
    task: task.trim().slice(0, QUESTION_TASK_MAX),
    askedBy,
    text: text.trim().slice(0, QUESTION_TEXT_MAX),
    context: (context ?? '').trim().slice(0, QUESTION_CONTEXT_MAX),
    createdAt,
    ...(kind !== undefined ? { kind } : {}),
    ...(options !== undefined ? { options } : {}),
    ...(recommended !== undefined ? { recommended } : {}),
    ...(allowOther !== undefined ? { allowOther } : {}),
    ...(batchId !== undefined ? { batchId } : {}),
    ...(flow !== undefined ? { flow } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {})
  }

  if (status === 'open') {
    // An answer on an open entry is stale (the file was edited by hand): keep the entry, drop the answer.
    return { ...base, status: 'open' }
  }

  if (status === 'withdrawn') {
    // D104: closed without an answer; the reason (a short text) stays when it is there, the entry never disappears.
    const reason = typeof answer === 'string' ? answer.trim().slice(0, QUESTION_ANSWER_MAX) : ''
    const closedAt = typeof answeredAt === 'number' && Number.isFinite(answeredAt) ? answeredAt : undefined
    return {
      ...base,
      status: 'withdrawn',
      ...(reason.length > 0 ? { answer: reason } : {}),
      ...(closedAt !== undefined ? { answeredAt: closedAt } : {})
    }
  }

  if (typeof answer !== 'string' || answer.trim().length === 0) return null
  if (answeredAt !== undefined && answeredAt !== null && (typeof answeredAt !== 'number' || !Number.isFinite(answeredAt))) {
    return null
  }
  const answerData = parseAnswerData(raw.answerData)
  return {
    ...base,
    status: 'answered',
    answer: answer.trim().slice(0, QUESTION_ANSWER_MAX),
    ...(typeof answeredAt === 'number' ? { answeredAt } : {}),
    ...(answerData !== undefined ? { answerData } : {})
  }
}

/**
 * D104: trims an oversized list to QUESTIONS_MAX without ever dropping an open question. Closed questions go first,
 * oldest first; only a file where every question is still open grows past the cap (an unanswered question is never
 * lost, even if it costs a little room).
 */
function capQuestions(questions: readonly OfficeQuestion[]): readonly OfficeQuestion[] {
  if (questions.length <= QUESTIONS_MAX) return questions
  const next = [...questions]
  let excess = next.length - QUESTIONS_MAX
  for (let index = 0; index < next.length && excess > 0; ) {
    if (next[index].status === 'open') {
      index += 1
      continue
    }
    next.splice(index, 1)
    excess -= 1
  }
  return next
}

/**
 * The parsed JSON of the Question hub file (`{ version: 1, questions: [...] }`). Anything else is empty; broken
 * entries are dropped one by one. The newest QUESTIONS_MAX are kept, but open questions are never pruned.
 */
export function parseQuestions(raw: unknown): readonly OfficeQuestion[] {
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.questions)) return []
  const questions = raw.questions
    .map(parseQuestion)
    .filter((question): question is OfficeQuestion => question !== null)
  return capQuestions(questions)
}

/** The file text: versioned, readable, with a trailing newline so the file ends like every other one here. */
export function serializeQuestions(questions: readonly OfficeQuestion[]): string {
  return `${JSON.stringify({ version: 1, questions }, null, 2)}\n`
}

/** Adds one question at the end (newest) after validating and normalising what the caller gave. */
export function addQuestion(
  list: readonly OfficeQuestion[],
  input: {
    readonly task: string
    readonly askedBy: OfficeRole
    readonly text: string
    readonly context?: string
    readonly flow?: OfficeFlowApprovalRef
    readonly expiresAt?: number
  },
  id: string,
  now: number
): { readonly list: readonly OfficeQuestion[]; readonly question: OfficeQuestion } {
  const task = input.task.trim()
  if (task.length === 0) throw new Error('A question needs the task it blocks.')
  const text = input.text.trim()
  if (text.length === 0) throw new Error('A question needs its text.')
  if (!isOfficeRole(input.askedBy)) throw new Error('A question needs a valid asking role.')
  // D122: a flow approval is tied to its task, step and attempt; a broken one is refused, not silently dropped.
  const flow = input.flow === undefined ? undefined : parseFlowRef(input.flow)
  if (input.flow !== undefined && flow === undefined) {
    throw new Error('A flow approval needs its task, its step and its attempt.')
  }
  if (input.expiresAt !== undefined && parseExpiresAt(input.expiresAt) === undefined) {
    throw new Error('A flow approval expiry must be a time in milliseconds.')
  }

  const question: OfficeQuestion = {
    id,
    task: task.slice(0, QUESTION_TASK_MAX),
    askedBy: input.askedBy,
    text: text.slice(0, QUESTION_TEXT_MAX),
    context: (input.context ?? '').trim().slice(0, QUESTION_CONTEXT_MAX),
    status: 'open',
    createdAt: now,
    ...(flow !== undefined ? { flow } : {}),
    ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {})
  }
  return { list: capQuestions([...list, question]), question }
}

/** Why a batch draft cannot be raised, as a person would say it; null when it is fine. */
function draftProblem(draft: QuestionBatchDraft): string | null {
  if (!isRecord(draft)) return 'it is not an object'
  const text = typeof draft.text === 'string' ? draft.text.trim() : ''
  if (text.length === 0) return 'the text is empty'
  if (text.length > QUESTION_TEXT_MAX) return `the text is longer than ${QUESTION_TEXT_MAX} characters`
  if (!isQuestionKind(draft.kind)) return `unknown kind ${String(draft.kind)}`

  const kind = draft.kind
  const options = Array.isArray(draft.options) ? draft.options : draft.options === undefined ? [] : null
  if (options === null) return 'the options must be a list'

  if (kind === 'single' || kind === 'multi') {
    const needed = kind === 'single' ? 'a single-choice question' : 'a multiple-choice question'
    if (options.length < 2) return `${needed} needs at least 2 options`
    if (options.length > QUESTION_OPTIONS_MAX) return `it has more than ${QUESTION_OPTIONS_MAX} options`
    const ids = new Set<string>()
    for (const option of options) {
      if (!isRecord(option)) return 'an option is not an object'
      const optionId = typeof option.id === 'string' ? option.id.trim() : ''
      if (optionId.length === 0 || optionId.length > QUESTION_OPTION_ID_MAX) {
        return `an option id must be 1 to ${QUESTION_OPTION_ID_MAX} characters`
      }
      if (ids.has(optionId)) return `two options share the id "${optionId}"`
      ids.add(optionId)
      const label = typeof option.label === 'string' ? option.label.trim() : ''
      if (label.length === 0 || label.length > QUESTION_OPTION_LABEL_MAX) {
        return `an option label must be 1 to ${QUESTION_OPTION_LABEL_MAX} characters`
      }
      if (
        option.description !== undefined &&
        (typeof option.description !== 'string' || option.description.trim().length > QUESTION_OPTION_DESCRIPTION_MAX)
      ) {
        return `an option description must be text of at most ${QUESTION_OPTION_DESCRIPTION_MAX} characters`
      }
    }
  } else if (options.length > 0) {
    return `a ${kind} question takes no options`
  }

  if (draft.recommended !== undefined) {
    if (typeof draft.recommended !== 'string') return 'the recommended answer must be text'
    const recommended = draft.recommended.trim()
    if (kind === 'confirm') {
      if (recommended !== 'yes' && recommended !== 'no') return 'a confirm question recommends "yes" or "no"'
    } else if (kind === 'text') {
      return 'a text question has no recommended answer'
    } else if (!idsOf(draft.options).has(recommended)) {
      return `the recommended answer "${recommended}" is not one of its options`
    }
  }

  if (draft.allowOther !== undefined && typeof draft.allowOther !== 'boolean') {
    return 'allowOther must be true or false'
  }
  return null
}

/** The trimmed ids of a draft's options (validation already ran, so this only normalises). */
function idsOf(options: readonly OfficeQuestionOption[] | undefined): ReadonlySet<string> {
  return new Set((options ?? []).map((option) => option.id.trim()))
}

/**
 * D102: adds a whole batch of structured questions for one task at once. All or nothing: one broken draft raises a
 * plain Error naming the question number and the problem, so the Tech Lead can fix it and ask again.
 */
export function addQuestionBatch(
  list: readonly OfficeQuestion[],
  input: QuestionBatchInput,
  ids: readonly string[],
  batchId: string,
  now: number
): { readonly list: readonly OfficeQuestion[]; readonly questions: readonly OfficeQuestion[] } {
  const task = typeof input.task === 'string' ? input.task.trim() : ''
  if (task.length === 0) throw new Error('A question needs the task it blocks.')
  if (!isOfficeRole(input.askedBy)) throw new Error('A question needs a valid asking role.')
  if (!Array.isArray(input.questions) || input.questions.length === 0) {
    throw new Error('A question batch needs at least one question.')
  }
  if (input.questions.length > QUESTIONS_PER_BATCH_MAX) {
    throw new Error(`A question batch holds at most ${QUESTIONS_PER_BATCH_MAX} questions.`)
  }
  if (ids.length !== input.questions.length) throw new Error('A question batch needs one id per question.')

  const batch = typeof batchId === 'string' ? batchId.trim().slice(0, QUESTION_BATCH_ID_MAX) : ''
  if (batch.length === 0) throw new Error('A question batch needs its batch id.')
  const context = (input.context ?? '').trim().slice(0, QUESTION_CONTEXT_MAX)
  const taskId = task.slice(0, QUESTION_TASK_MAX)
  // D122: every question of the card shares the same flow approval and expiry.
  const flow = input.flow === undefined ? undefined : parseFlowRef(input.flow)
  if (input.flow !== undefined && flow === undefined) {
    throw new Error('A flow approval needs its task, its step and its attempt.')
  }
  if (input.expiresAt !== undefined && parseExpiresAt(input.expiresAt) === undefined) {
    throw new Error('A flow approval expiry must be a time in milliseconds.')
  }

  const questions: OfficeQuestion[] = []
  input.questions.forEach((draft, index) => {
    const problem = draftProblem(draft)
    if (problem !== null) throw new Error(`Question ${index + 1} of the batch: ${problem}.`)

    const kind = draft.kind
    const draftOptions: readonly OfficeQuestionOption[] = draft.options ?? []
    const options = draftOptions.map((option) => {
      const description = option.description?.trim().slice(0, QUESTION_OPTION_DESCRIPTION_MAX) ?? ''
      return {
        id: option.id.trim(),
        label: option.label.trim(),
        ...(description.length > 0 ? { description } : {})
      }
    })
    const recommended = draft.recommended?.trim()
    const newId = typeof ids[index] === 'string' ? ids[index].trim() : ''
    if (newId.length === 0) throw new Error('A question batch needs one id per question.')

    questions.push({
      id: newId,
      task: taskId,
      askedBy: input.askedBy,
      text: draft.text.trim().slice(0, QUESTION_TEXT_MAX),
      context,
      status: 'open',
      createdAt: now,
      kind,
      ...(options.length > 0 ? { options } : {}),
      ...(recommended !== undefined && recommended.length > 0 ? { recommended } : {}),
      ...(draft.allowOther === true ? { allowOther: true } : {}),
      batchId: batch,
      ...(flow !== undefined ? { flow } : {}),
      ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {})
    })
  })

  return { list: capQuestions([...list, ...questions]), questions }
}

/** The readable text of a structured answer: the option labels, then the free text after a dash. */
export function formatAnswer(question: OfficeQuestion, data: OfficeAnswerData): string {
  const kind = question.kind ?? 'text'
  const text = data.text.trim()
  if (kind === 'text') return text
  if (kind === 'confirm') {
    const base = data.selected[0] === 'no' ? 'No' : 'Yes'
    return text.length > 0 ? `${base} — ${text}` : base
  }
  const labels = data.selected.map(
    (id) => question.options?.find((option) => option.id === id)?.label ?? id
  )
  const base = labels.join(', ')
  if (base.length === 0) return text
  return text.length > 0 ? `${base} — ${text}` : base
}

/** Validates one answer against its question's kind and returns the data to store; throws a plain Error otherwise. */
function answerDataFor(question: OfficeQuestion, input: OfficeAnswerInput): OfficeAnswerData {
  const kind = question.kind ?? 'text'
  const optionIds = new Set((question.options ?? []).map((option) => option.id))
  const selected = [
    ...new Set(
      (Array.isArray(input.selected) ? input.selected : [])
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim())
        .filter((id) => id.length > 0)
    )
  ]
  const unknown = selected.find((id) => !optionIds.has(id))
  if ((kind === 'single' || kind === 'multi') && unknown !== undefined) {
    throw new Error(`Question ${question.id}: "${unknown}" is not one of its options.`)
  }
  const text = (typeof input.text === 'string' ? input.text : '').trim().slice(0, QUESTION_ANSWER_MAX)

  if (kind === 'single') {
    if (selected.length === 1) return { selected, text }
    if (selected.length === 0 && question.allowOther === true && text.length > 0) return { selected, text }
    throw new Error(`Question ${question.id} needs exactly one of its options.`)
  }
  if (kind === 'multi') {
    if (selected.length > 0) return { selected, text }
    if (question.allowOther === true && text.length > 0) return { selected, text }
    throw new Error(`Question ${question.id} needs at least one of its options.`)
  }
  if (kind === 'confirm') {
    if (selected.length === 1 && (selected[0] === 'yes' || selected[0] === 'no')) return { selected, text }
    throw new Error(`Question ${question.id} needs "yes" or "no".`)
  }
  if (text.length === 0) throw new Error(`Question ${question.id} needs an answer.`)
  return { selected: [], text }
}

/**
 * D102: the real person's structured answers, all or nothing. Every question must be open and the answer must fit
 * its kind; one bad answer rejects the whole batch so the file never holds a half-answered card.
 */
export function answerQuestions(
  list: readonly OfficeQuestion[],
  answers: readonly OfficeAnswerInput[],
  now: number
): { readonly list: readonly OfficeQuestion[]; readonly questions: readonly OfficeQuestion[] } {
  if (!Array.isArray(answers) || answers.length === 0) throw new Error('There are no answers to save.')

  const seen = new Set<string>()
  const answered: OfficeQuestion[] = []
  for (const input of answers) {
    const current = list.find((question) => question.id === input.questionId)
    if (current === undefined) throw new Error(`No question with id ${input.questionId}.`)
    if (current.status !== 'open') throw new Error(`Question ${current.id} is already answered.`)
    if (seen.has(current.id)) throw new Error(`Question ${current.id} is answered twice.`)
    seen.add(current.id)

    const answerData = answerDataFor(current, input)
    answered.push({
      ...current,
      status: 'answered',
      answer: formatAnswer(current, answerData),
      answeredAt: now,
      answerData
    })
  }

  const byId = new Map(answered.map((question) => [question.id, question]))
  return { list: list.map((question) => byId.get(question.id) ?? question), questions: answered }
}

/** The real person's answer: closes the question and records when it happened. */
export function answerQuestion(
  list: readonly OfficeQuestion[],
  id: string,
  answer: string,
  now: number
): { readonly list: readonly OfficeQuestion[]; readonly question: OfficeQuestion } {
  const current = list.find((question) => question.id === id)
  if (current === undefined) throw new Error(`No question with id ${id}.`)
  if (current.status !== 'open') throw new Error(`Question ${id} is already answered.`)
  const trimmed = answer.trim()
  if (trimmed.length === 0) throw new Error('The answer cannot be empty.')

  const question: OfficeQuestion = {
    ...current,
    status: 'answered',
    answer: trimmed.slice(0, QUESTION_ANSWER_MAX),
    answeredAt: now
  }
  return { list: list.map((item) => (item.id === id ? question : item)), question }
}

/**
 * D104: closes every open question of one task without an answer: the task was cancelled or its hold was released, so
 * the person no longer has to answer. The reason is kept as the answer text so the drawer can say why it closed.
 */
export function withdrawForTask(
  list: readonly OfficeQuestion[],
  taskId: string,
  reason: string,
  now: number
): { readonly list: readonly OfficeQuestion[]; readonly withdrawn: OfficeQuestion[] } {
  const wanted = taskId.trim().toLowerCase()
  const answer = reason.trim().slice(0, QUESTION_ANSWER_MAX)
  const withdrawn: OfficeQuestion[] = []
  const next = list.map((question) => {
    if (question.status !== 'open' || question.task.trim().toLowerCase() !== wanted) return question
    const closed: OfficeQuestion = { ...question, status: 'withdrawn', answer, answeredAt: now }
    withdrawn.push(closed)
    return closed
  })
  return { list: next, withdrawn }
}

export function openQuestions(list: readonly OfficeQuestion[]): readonly OfficeQuestion[] {
  return list.filter((question) => question.status === 'open')
}

/** D122: open flow approvals whose answer-by time has come (expiresAt <= now), in stored order. */
export function expiredQuestions(list: readonly OfficeQuestion[], now: number): readonly OfficeQuestion[] {
  if (typeof now !== 'number' || !Number.isFinite(now)) return []
  return list.filter(
    (question) =>
      question.status === 'open' && question.expiresAt !== undefined && question.expiresAt <= now
  )
}

/** Open questions for one task; the match ignores case and surrounding spaces so "Build API" finds " build api ". */
export function openForTask(list: readonly OfficeQuestion[], task: string): readonly OfficeQuestion[] {
  const wanted = task.trim().toLowerCase()
  return openQuestions(list).filter((question) => question.task.trim().toLowerCase() === wanted)
}

/** true while any question for the task is still open: the task must wait for the real person. */
export function isTaskPending(list: readonly OfficeQuestion[], task: string): boolean {
  return openForTask(list, task).length > 0
}

/** D102: the distinct tasks that still wait for the real person (one entry per task, not per question). */
export function openTaskIds(list: readonly OfficeQuestion[]): readonly string[] {
  const tasks: string[] = []
  const seen = new Set<string>()
  for (const question of list) {
    if (question.status !== 'open') continue
    const task = question.task.trim()
    if (seen.has(task)) continue
    seen.add(task)
    tasks.push(task)
  }
  return tasks
}
