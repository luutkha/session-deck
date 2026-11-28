// Office mode (D101): the Question hub's pure rules. A question no office role could answer goes to the real person,
// and its task stays pending until they answer. No IO here: parsing the stored file, adding and answering questions.
import { isOfficeRole, type OfficeQuestion, type OfficeRole } from '../../shared/officeTypes'
import { isRecord } from '../../shared/guards'

export const QUESTION_TEXT_MAX = 2000
export const QUESTION_CONTEXT_MAX = 4000
export const QUESTION_ANSWER_MAX = 4000
export const QUESTION_TASK_MAX = 200
export const QUESTIONS_MAX = 500

/** One parsed stored entry, or null when it is broken: a bad entry is dropped, never the whole file. */
function parseQuestion(raw: unknown): OfficeQuestion | null {
  if (!isRecord(raw)) return null
  const { id, task, askedBy, text, context, status, answer, createdAt, answeredAt } = raw

  if (typeof id !== 'string' || id.trim().length === 0) return null
  if (typeof task !== 'string' || task.trim().length === 0) return null
  if (!isOfficeRole(askedBy)) return null
  if (typeof text !== 'string' || text.trim().length === 0) return null
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return null
  if (status !== 'open' && status !== 'answered') return null
  if (context !== undefined && context !== null && typeof context !== 'string') return null

  const base = {
    id: id.trim(),
    task: task.trim().slice(0, QUESTION_TASK_MAX),
    askedBy,
    text: text.trim().slice(0, QUESTION_TEXT_MAX),
    context: (context ?? '').trim().slice(0, QUESTION_CONTEXT_MAX),
    createdAt
  }

  if (status === 'open') {
    // An answer on an open entry is stale (the file was edited by hand): keep the entry, drop the answer.
    return { ...base, status: 'open' }
  }

  if (typeof answer !== 'string' || answer.trim().length === 0) return null
  if (answeredAt !== undefined && answeredAt !== null && (typeof answeredAt !== 'number' || !Number.isFinite(answeredAt))) {
    return null
  }
  return {
    ...base,
    status: 'answered',
    answer: answer.trim().slice(0, QUESTION_ANSWER_MAX),
    ...(typeof answeredAt === 'number' ? { answeredAt } : {})
  }
}

/**
 * The parsed JSON of the Question hub file (`{ version: 1, questions: [...] }`). Anything else is empty; broken
 * entries are dropped one by one. The newest QUESTIONS_MAX are kept (new questions are appended).
 */
export function parseQuestions(raw: unknown): readonly OfficeQuestion[] {
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.questions)) return []
  const questions = raw.questions
    .map(parseQuestion)
    .filter((question): question is OfficeQuestion => question !== null)
  return questions.slice(-QUESTIONS_MAX)
}

/** The file text: versioned, readable, with a trailing newline so the file ends like every other one here. */
export function serializeQuestions(questions: readonly OfficeQuestion[]): string {
  return `${JSON.stringify({ version: 1, questions }, null, 2)}\n`
}

/** Adds one question at the end (newest) after validating and normalising what the caller gave. */
export function addQuestion(
  list: readonly OfficeQuestion[],
  input: { readonly task: string; readonly askedBy: OfficeRole; readonly text: string; readonly context?: string },
  id: string,
  now: number
): { readonly list: readonly OfficeQuestion[]; readonly question: OfficeQuestion } {
  const task = input.task.trim()
  if (task.length === 0) throw new Error('A question needs the task it blocks.')
  const text = input.text.trim()
  if (text.length === 0) throw new Error('A question needs its text.')
  if (!isOfficeRole(input.askedBy)) throw new Error('A question needs a valid asking role.')

  const question: OfficeQuestion = {
    id,
    task: task.slice(0, QUESTION_TASK_MAX),
    askedBy: input.askedBy,
    text: text.slice(0, QUESTION_TEXT_MAX),
    context: (input.context ?? '').trim().slice(0, QUESTION_CONTEXT_MAX),
    status: 'open',
    createdAt: now
  }
  return { list: [...list, question], question }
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

export function openQuestions(list: readonly OfficeQuestion[]): readonly OfficeQuestion[] {
  return list.filter((question) => question.status === 'open')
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
