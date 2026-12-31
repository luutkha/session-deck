import { describe, expect, it } from 'vitest'
import {
  asAnswerInputs,
  buildAnswersMessage,
  expectsJiraConfirm,
  isJiraGoQuestion,
  openQuestionsForTask,
  questionsNotice
} from './questions'
import { question } from './testHelpers'

describe('D119 Jira go on a test-only PASS', () => {
  const passed = { intent: 'test' as const, ownerRole: 'tester', ticketId: 'SHGHL-42', test: { verdict: 'pass' as const } }

  it('expects the Jira confirm only for a test-only PASS with a ticket', () => {
    expect(expectsJiraConfirm(passed)).toBe(true)
    expect(expectsJiraConfirm({ ...passed, ticketId: ' ' })).toBe(false)
    expect(expectsJiraConfirm({ ...passed, test: { verdict: 'fail' } })).toBe(false)
    expect(expectsJiraConfirm({ ...passed, intent: 'build' })).toBe(false)
  })

  it('recognises the answered Jira question of a test-only PASS with a report', () => {
    const base = question({ id: 'q1', status: 'answered', createdAt: 1, askedBy: 'tester', kind: 'confirm' })
    const jira = { ...base, text: 'Post the QA comment to Jira for SHGHL-42?' }
    expect(isJiraGoQuestion(jira, { ...passed, report: { summary: 'QA', at: 1, read: false } })).toBe(true)
    expect(isJiraGoQuestion({ ...jira, kind: 'text' }, { ...passed, report: { summary: 'QA', at: 1, read: false } })).toBe(false)
    expect(isJiraGoQuestion(jira, passed)).toBe(false)
  })
})

describe('buildAnswersMessage', () => {
  const task = { id: 't-1', title: 'Add dark mode' }

  it('lists every question with its answer and ends with the release sentence', () => {
    const message = buildAnswersMessage(task, [
      question({ id: 'q1', status: 'answered', createdAt: 1, text: 'Which database?', answer: 'Postgres' }),
      question({ id: 'q2', status: 'answered', createdAt: 2, text: 'Ship today?', answer: 'No' })
    ])

    expect(message).toContain('[Office] The real person answered every question for task t-1: Add dark mode')
    expect(message).toContain('Q: Which database?')
    expect(message).toContain('A: Postgres')
    expect(message).toContain('Q: Ship today?')
    expect(message).toContain('A: No')
    expect(message.endsWith('All questions for task t-1 are answered; continue the task now.')).toBe(true)
  })

  it('still ends with the release sentence when no answer text is attached', () => {
    const message = buildAnswersMessage(task, [question({ id: 'q1', status: 'answered', createdAt: 1 })])
    expect(message.endsWith('All questions for task t-1 are answered; continue the task now.')).toBe(true)
  })
})

describe('questionsForTask / openQuestionsForTask', () => {
  it('matches the task id and its title, case-insensitively, so a hand-written question still holds the task', () => {
    const task = { id: 't-1', title: 'Build API' }
    const list = [
      question({ id: 'q1', status: 'open', createdAt: 1, task: 'T-1' }),
      question({ id: 'q2', status: 'answered', createdAt: 2, task: ' build api ' }),
      question({ id: 'q3', status: 'open', createdAt: 3, task: 'other' })
    ]
    expect(openQuestionsForTask(list, task).map((item) => item.id)).toEqual(['q1'])
  })
})

describe('asAnswerInputs', () => {
  it('accepts structured answers and keeps the selected ids and text', () => {
    expect(
      asAnswerInputs([{ questionId: 'q1', selected: ['pg'], text: '  fine  ' }])
    ).toEqual([{ questionId: 'q1', selected: ['pg'], text: '  fine  ' }])
  })

  it('refuses an empty list, more than 50 answers, a blank id and oversized fields', () => {
    expect(() => asAnswerInputs([])).toThrow(/between 1 and 50/)
    expect(() =>
      asAnswerInputs(Array.from({ length: 51 }, (_, index) => ({ questionId: `q${index}`, selected: [], text: '' })))
    ).toThrow(/between 1 and 50/)
    expect(() => asAnswerInputs([{ questionId: ' ', selected: [], text: '' }])).toThrow(/question id/)
    expect(() => asAnswerInputs([{ questionId: 'q', selected: Array(13).fill('a'), text: '' }])).toThrow(/at most 12/)
    expect(() => asAnswerInputs([{ questionId: 'q', selected: [], text: 'x'.repeat(4001) }])).toThrow(/4000/)
  })
})

describe('questionsNotice', () => {
  it('makes one notice naming the count and the first question', () => {
    expect(
      questionsNotice([
        question({ id: 'q1', status: 'open', createdAt: 1, text: '  Which\n database?  ' }),
        question({ id: 'q2', status: 'open', createdAt: 2 })
      ])
    ).toEqual({ title: 'Office: 2 questions for you', body: 'Which database?' })
  })

  it('reads naturally for a single question', () => {
    expect(questionsNotice([question({ id: 'q1', status: 'open', createdAt: 1 })]).title).toBe(
      'Office: 1 question for you'
    )
  })
})
