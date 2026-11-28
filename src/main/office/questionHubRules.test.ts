import { describe, expect, it } from 'vitest'
import type { OfficeQuestion, OfficeRole } from '../../shared/officeTypes'
import {
  addQuestion,
  answerQuestion,
  isTaskPending,
  openForTask,
  openQuestions,
  parseQuestions,
  QUESTION_ANSWER_MAX,
  QUESTION_CONTEXT_MAX,
  QUESTION_TASK_MAX,
  QUESTION_TEXT_MAX,
  QUESTIONS_MAX,
  serializeQuestions
} from './questionHubRules'

function question(extra: Partial<OfficeQuestion> = {}): OfficeQuestion {
  return { id: 'q1', task: 'task 1', askedBy: 'developer', text: 'How?', context: '', status: 'open', createdAt: 1, ...extra }
}

const file = (questions: unknown[]): unknown => ({ version: 1, questions })

describe('parseQuestions', () => {
  it('returns [] for anything that is not the stored shape', () => {
    for (const raw of [null, undefined, 42, 'no', [], {}, { version: 2, questions: [] }, { version: 1 }, { version: 1, questions: {} }]) {
      expect(parseQuestions(raw)).toEqual([])
    }
  })

  it('keeps valid entries and drops each invalid one', () => {
    const valid = question()
    const answered = question({ id: 'q2', task: 'task 2', status: 'answered', answer: 'yes', answeredAt: 5 })
    const invalid: unknown[] = [
      null,
      'entry',
      [],
      { ...question({ id: 'x1' }), id: '   ' },
      { ...question({ id: 'x2' }), id: 42 },
      { ...question({ id: 'x3' }), task: '   ' },
      { ...question({ id: 'x4' }), task: 7 },
      { ...question({ id: 'x5' }), askedBy: 'ceo' },
      { ...question({ id: 'x6' }), text: '' },
      { ...question({ id: 'x7' }), text: '   ' },
      { ...question({ id: 'x8' }), text: null },
      { ...question({ id: 'x9' }), status: 'pending' },
      { ...question({ id: 'x10' }), status: 'answered' },
      { ...question({ id: 'x11' }), status: 'answered', answer: '   ' },
      { ...question({ id: 'x12' }), status: 'answered', answer: 'yes', answeredAt: 'yesterday' },
      { ...question({ id: 'x13' }), createdAt: 'yesterday' },
      { ...question({ id: 'x14' }), context: 12 }
    ]
    expect(parseQuestions(file([...invalid, valid, answered]))).toEqual([valid, answered])
  })

  it('trims and truncates every stored string to its maximum', () => {
    const parsed = parseQuestions(
      file([
        {
          id: '  q1  ',
          task: `  ${'t'.repeat(QUESTION_TASK_MAX + 10)}  `,
          askedBy: 'developer',
          text: `  ${'x'.repeat(QUESTION_TEXT_MAX + 10)}  `,
          context: `  ${'c'.repeat(QUESTION_CONTEXT_MAX + 10)}  `,
          status: 'answered',
          answer: `  ${'a'.repeat(QUESTION_ANSWER_MAX + 10)}  `,
          createdAt: 3,
          answeredAt: 4
        }
      ])
    )
    expect(parsed).toHaveLength(1)
    expect(parsed[0]).toMatchObject({ id: 'q1', status: 'answered', createdAt: 3, answeredAt: 4 })
    expect(parsed[0].task).toHaveLength(QUESTION_TASK_MAX)
    expect(parsed[0].text).toHaveLength(QUESTION_TEXT_MAX)
    expect(parsed[0].context).toHaveLength(QUESTION_CONTEXT_MAX)
    expect(parsed[0].answer).toHaveLength(QUESTION_ANSWER_MAX)
    expect(parsed[0].task.startsWith('t')).toBe(true)
  })

  it('keeps at most QUESTIONS_MAX entries, the newest ones', () => {
    const many = Array.from({ length: QUESTIONS_MAX + 5 }, (_, index) => question({ id: `q${index}` }))
    const parsed = parseQuestions(file(many))
    expect(parsed).toHaveLength(QUESTIONS_MAX)
    expect(parsed[0].id).toBe('q5')
    expect(parsed[parsed.length - 1].id).toBe(`q${QUESTIONS_MAX + 4}`)
  })
})

describe('serializeQuestions', () => {
  it('writes the versioned file with 2-space indent and a trailing newline', () => {
    const list = [question()]
    const text = serializeQuestions(list)
    expect(text.endsWith('\n')).toBe(true)
    expect(text).toContain('\n  "version": 1')
    expect(JSON.parse(text)).toEqual({ version: 1, questions: list })
    expect(parseQuestions(JSON.parse(text))).toEqual(list)
  })
})

describe('addQuestion', () => {
  it('appends a normalised open question and keeps the list', () => {
    const existing = [question()]
    const { list, question: added } = addQuestion(
      existing,
      { task: '  build the API  ', askedBy: 'developer', text: '  Which port?  ', context: '  asked sa  ' },
      'q2',
      99
    )
    expect(added).toEqual({
      id: 'q2',
      task: 'build the API',
      askedBy: 'developer',
      text: 'Which port?',
      context: 'asked sa',
      status: 'open',
      createdAt: 99
    })
    expect(list).toEqual([existing[0], added])
    expect(existing).toHaveLength(1)
  })

  it('defaults the context to empty and truncates long fields', () => {
    const { question: added } = addQuestion(
      [],
      { task: 't'.repeat(QUESTION_TASK_MAX + 3), askedBy: 'ba', text: 'x'.repeat(QUESTION_TEXT_MAX + 3) },
      'q1',
      0
    )
    expect(added.context).toBe('')
    expect(added.task).toHaveLength(QUESTION_TASK_MAX)
    expect(added.text).toHaveLength(QUESTION_TEXT_MAX)
  })

  it('throws a plain error for a missing task, text or role', () => {
    expect(() => addQuestion([], { task: '   ', text: 'why?', askedBy: 'developer' }, 'q1', 0)).toThrow('task')
    expect(() => addQuestion([], { task: 'task', text: '  ', askedBy: 'developer' }, 'q1', 0)).toThrow('text')
    expect(() => addQuestion([], { task: 'task', text: 'why?', askedBy: 'ceo' as unknown as OfficeRole }, 'q1', 0)).toThrow('role')
  })
})

describe('answerQuestion', () => {
  it('marks the question answered with the trimmed answer and the time', () => {
    const original = question()
    const { list, question: answered } = answerQuestion([original], 'q1', '  use 8080  ', 42)
    expect(answered).toEqual({ ...original, status: 'answered', answer: 'use 8080', answeredAt: 42 })
    expect(list).toEqual([answered])
    expect(openQuestions(list)).toEqual([])
  })

  it('throws for a missing id, an answered question or an empty answer', () => {
    expect(() => answerQuestion([], 'nope', 'yes', 0)).toThrow('No question with id nope')
    const answered = question({ status: 'answered', answer: 'yes', answeredAt: 1 })
    expect(() => answerQuestion([answered], 'q1', 'again', 2)).toThrow('already answered')
    expect(() => answerQuestion([question()], 'q1', '   ', 2)).toThrow('cannot be empty')
  })
})

describe('openQuestions / openForTask / isTaskPending', () => {
  const list = [
    question({ id: 'q1', task: '  Build API ' }),
    question({ id: 'q2', task: 'deploy', status: 'answered', answer: 'yes', answeredAt: 2 }),
    question({ id: 'q3', task: 'build api' }),
    question({ id: 'q4', task: 'deploy' })
  ]

  it('lists only open questions', () => {
    expect(openQuestions(list).map((item) => item.id)).toEqual(['q1', 'q3', 'q4'])
  })

  it('matches a task ignoring case and surrounding spaces', () => {
    expect(openForTask(list, ' BUILD api  ').map((item) => item.id)).toEqual(['q1', 'q3'])
    expect(openForTask(list, 'deploy').map((item) => item.id)).toEqual(['q4'])
    expect(openForTask(list, 'nothing')).toEqual([])
  })

  it('is pending exactly while an open question exists for the task', () => {
    expect(isTaskPending(list, 'build api')).toBe(true)
    expect(isTaskPending(list, 'deploy')).toBe(true)
    expect(isTaskPending(list, 'other')).toBe(false)
    expect(isTaskPending([question({ status: 'answered', answer: 'yes', answeredAt: 1 })], 'task 1')).toBe(false)
  })
})
