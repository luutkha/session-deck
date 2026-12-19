// Office mode (D102, D119): the Question hub helpers — a task’s questions, the answers and the Jira-go confirm.

import { isRecord } from '../../../shared/guards'
import type { OfficeAnswerInput, OfficeQuestion } from '../../../shared/officeTypes'
import { assertNonEmptyString } from '../../app/ipcValidation'
import { clipText } from './shared'

// ---- D102: answers release a hold -------------------------------------------------------------------------------

/**
 * The questions about one task. The hub may have been given the task id (the tools do) or its title (an old hand
 * edit), so both are matched, case-insensitively and trimmed, exactly like the tools' on-hold check.
 */
export function questionsForTask(
  questions: readonly OfficeQuestion[],
  task: { readonly id: string; readonly title: string }
): readonly OfficeQuestion[] {
  const keys = new Set([task.id.trim().toLowerCase(), task.title.trim().toLowerCase()])
  return questions.filter((question) => keys.has(question.task.trim().toLowerCase()))
}

/** The questions of a task the real person still has to answer: while any exists the task stays on hold. */
export function openQuestionsForTask(
  questions: readonly OfficeQuestion[],
  task: { readonly id: string; readonly title: string }
): readonly OfficeQuestion[] {
  return questionsForTask(questions, task).filter((question) => question.status === 'open')
}

/** The answered questions of a task, oldest answer first, so the Tech Lead reads them in the order they were given. */
export function answeredQuestionsForTask(
  questions: readonly OfficeQuestion[],
  task: { readonly id: string; readonly title: string }
): readonly OfficeQuestion[] {
  return questionsForTask(questions, task)
    .filter((question) => question.status === 'answered')
    .sort((a, b) => (a.answeredAt ?? a.createdAt) - (b.answeredAt ?? b.createdAt))
}

/** D114/D119: the confirm the Tester's PASS raises for posting the Jira QA comment. */
export const JIRA_GO_QUESTION_PREFIX = 'Post the QA comment to Jira for '

/** D119: a test-only PASS with a ticket gets the Jira-go confirm, so its report is not a plain "task done". */
export function expectsJiraConfirm(task: {
  readonly intent?: 'build' | 'test'
  readonly ownerRole?: string
  readonly ticketId?: string
  readonly test?: { readonly verdict: 'pass' | 'fail' }
}): boolean {
  return (
    task.intent === 'test' &&
    task.ownerRole === 'tester' &&
    task.test?.verdict === 'pass' &&
    (task.ticketId?.trim().length ?? 0) > 0
  )
}

/** D119: the answered question that closes a test-only task once its Jira QA comment answer is in. */
export function isJiraGoQuestion(
  question: OfficeQuestion,
  task: {
    readonly intent?: 'build' | 'test'
    readonly report?: unknown
    readonly test?: { readonly verdict: 'pass' | 'fail' }
  }
): boolean {
  return (
    question.kind === 'confirm' &&
    question.askedBy === 'tester' &&
    question.text.trim().startsWith(JIRA_GO_QUESTION_PREFIX) &&
    task.intent === 'test' &&
    task.test?.verdict === 'pass' &&
    task.report !== undefined
  )
}

/**
 * The ONE message the Tech Lead gets once every question of a task is answered (D102). It carries each question with
 * the answer the person gave, so the Tech Lead can continue without reading the Question hub itself, and ends with
 * the instruction that hands the task back.
 */
export function buildAnswersMessage(
  task: { readonly id: string; readonly title: string },
  questions: readonly OfficeQuestion[]
): string {
  const lines: string[] = [`[Office] The real person answered every question for task ${task.id}: ${task.title}`, '']
  for (const question of questions) {
    lines.push(`Q: ${question.text}`, `A: ${(question.answer ?? '').trim()}`, '')
  }
  lines.push(`All questions for task ${task.id} are answered; continue the task now.`)
  return lines.join('\n')
}

/** The IPC guard's limits: one answer card holds a batch, one line of choices stays short, a text can be a paragraph. */
const ANSWERS_MAX = 50
const ANSWER_SELECTED_MAX = 12
const ANSWER_SELECTION_CHARS_MAX = 40
const ANSWER_TEXT_MAX = 4000

/** The desktop notice shows the first question, not the whole card. */
const QUESTION_NOTICE_MAX = 120

/**
 * The IPC guard for structured answers (D102): a list of 1..50 answers, each naming a question, its picked option ids
 * and/or the typed answer. Validated before the hub writes anything, so a broken form saves nothing.
 */
export function asAnswerInputs(raw: unknown): readonly OfficeAnswerInput[] {
  if (!Array.isArray(raw)) throw new Error('Invalid answers: must be a list.')
  if (raw.length === 0 || raw.length > ANSWERS_MAX) {
    throw new Error(`Invalid answers: must have between 1 and ${ANSWERS_MAX} entries.`)
  }
  return raw.map((item, index): OfficeAnswerInput => {
    const where = `answer ${index + 1}`
    if (!isRecord(item)) throw new Error(`Invalid ${where}: must be an object.`)
    // A blank id names no question, and the hub would reject it later with a less clear message.
    const questionId = typeof item.questionId === 'string' ? item.questionId.trim() : ''
    if (questionId.length === 0) throw new Error(`Invalid ${where} question id: must be a non-empty string.`)
    if (!Array.isArray(item.selected) || item.selected.length > ANSWER_SELECTED_MAX) {
      throw new Error(`Invalid ${where}: selected must be a list of at most ${ANSWER_SELECTED_MAX} option ids.`)
    }
    const selected = item.selected.map((id, option) =>
      assertNonEmptyString(id, `${where} selection ${option + 1}`, ANSWER_SELECTION_CHARS_MAX)
    )
    if (typeof item.text !== 'string' || item.text.length > ANSWER_TEXT_MAX) {
      throw new Error(`Invalid ${where}: text must be a string of at most ${ANSWER_TEXT_MAX} characters.`)
    }
    return { questionId, selected, text: item.text }
  })
}

/** The desktop notice for new questions: one per change, naming the first one so the person knows what it is about. */
export function questionsNotice(questions: readonly OfficeQuestion[]): { readonly title: string; readonly body: string } {
  return {
    title: `Office: ${questions.length} ${questions.length === 1 ? 'question' : 'questions'} for you`,
    body: clipText(questions[0]?.text ?? '', QUESTION_NOTICE_MAX)
  }
}
