// Office mode (D102): unit tests for the Question hub's pure logic.
import { describe, expect, it } from 'vitest'
import type { OfficeQuestion, OfficeTaskView } from '../../shared/officeTypes'
import {
  draftProblem,
  groupOpenQuestions,
  groupReady,
  initialDraft,
  questionKind,
  toAnswerInputs,
  toggleOption,
  type AnswerDraft,
  type OfficeQuestionGroup
} from './officeQuestionLogic'

function makeQuestion(overrides: Partial<OfficeQuestion> = {}): OfficeQuestion {
  return {
    id: 'q-1',
    task: 'task-1',
    askedBy: 'techlead',
    text: 'Which database should we use?',
    context: 'The DBA has no preference and the requirements do not say.',
    status: 'open',
    createdAt: 1,
    ...overrides
  }
}

function makeTask(overrides: Partial<OfficeTaskView> = {}): OfficeTaskView {
  return {
    id: 'task-1',
    title: 'Task one',
    description: '',
    status: 'pending-question',
    notes: [],
    createdAt: 0,
    updatedAt: 0,
    origin: 'user',
    ...overrides
  }
}

function draft(overrides: Partial<AnswerDraft> = {}): AnswerDraft {
  return { selected: [], text: '', ...overrides }
}

function group(questions: readonly OfficeQuestion[]): OfficeQuestionGroup {
  return { taskId: 'task-1', taskTitle: 'Task one', questions }
}

describe('questionKind', () => {
  it('treats an old question without a kind as free text', () => {
    expect(questionKind(makeQuestion())).toBe('text')
  })

  it('keeps the stored kind', () => {
    expect(questionKind(makeQuestion({ kind: 'multi' }))).toBe('multi')
    expect(questionKind(makeQuestion({ kind: 'confirm' }))).toBe('confirm')
  })
})

describe('groupOpenQuestions', () => {
  it('ignores answered questions', () => {
    const groups = groupOpenQuestions(
      [makeQuestion({ id: 'open' }), makeQuestion({ id: 'done', status: 'answered' })],
      [makeTask()]
    )
    expect(groups.flatMap((entry) => entry.questions.map((question) => question.id))).toEqual(['open'])
  })

  it('puts the task with the oldest open question first', () => {
    const groups = groupOpenQuestions(
      [
        makeQuestion({ id: 'a-new', task: 'a', createdAt: 20 }),
        makeQuestion({ id: 'b-old', task: 'b', createdAt: 10 }),
        makeQuestion({ id: 'a-old', task: 'a', createdAt: 5 })
      ],
      []
    )
    expect(groups.map((entry) => entry.taskId)).toEqual(['a', 'b'])
    expect(groups[0]?.questions.map((question) => question.id)).toEqual(['a-old', 'a-new'])
  })

  it('takes the task title from the task list and falls back to the id', () => {
    const groups = groupOpenQuestions(
      [
        makeQuestion({ id: 'one', task: 'task-1' }),
        makeQuestion({ id: 'two', task: 'missing-task', createdAt: 2 })
      ],
      [makeTask({ id: 'task-1', title: 'Build the export' })]
    )
    expect(groups[0]?.taskTitle).toBe('Build the export')
    expect(groups[1]?.taskTitle).toBe('missing-task')
  })

  it('returns no groups when nothing is open', () => {
    expect(groupOpenQuestions([], [makeTask()])).toEqual([])
  })
})

describe('initialDraft', () => {
  it('preselects the recommended single option', () => {
    const question = makeQuestion({
      kind: 'single',
      options: [
        { id: 'postgres', label: 'PostgreSQL' },
        { id: 'sqlite', label: 'SQLite' }
      ],
      recommended: 'postgres'
    })
    expect(initialDraft(question).selected).toEqual(['postgres'])
  })

  it('preselects the recommended Yes/No answer', () => {
    expect(initialDraft(makeQuestion({ kind: 'confirm', recommended: 'yes' })).selected).toEqual(['yes'])
    expect(initialDraft(makeQuestion({ kind: 'confirm', recommended: 'no' })).selected).toEqual(['no'])
  })

  it('starts multi and text empty even with a recommendation', () => {
    expect(initialDraft(makeQuestion({ kind: 'multi', recommended: 'a' })).selected).toEqual([])
    expect(initialDraft(makeQuestion({ kind: 'text', recommended: 'a' }))).toEqual({
      selected: [],
      text: ''
    })
  })
})

describe('toggleOption', () => {
  const single = makeQuestion({ kind: 'single' })
  const multi = makeQuestion({ kind: 'multi' })

  it('replaces the pick for a single choice', () => {
    expect(toggleOption(draft({ selected: ['a'] }), single, 'b').selected).toEqual(['b'])
  })

  it('adds then removes a pick for a multi choice', () => {
    const added = toggleOption(draft(), multi, 'a')
    expect(added.selected).toEqual(['a'])
    expect(toggleOption(added, multi, 'a').selected).toEqual([])
  })

  it('replaces the pick for Yes/No', () => {
    const confirm = makeQuestion({ kind: 'confirm' })
    expect(toggleOption(draft({ selected: ['yes'] }), confirm, 'no').selected).toEqual(['no'])
  })

  it('keeps the free text when an option changes', () => {
    expect(toggleOption(draft({ text: 'a note' }), single, 'a')).toEqual({
      selected: ['a'],
      text: 'a note'
    })
  })

  it('does nothing for a text question', () => {
    const unchanged = draft({ text: 'typed' })
    expect(toggleOption(unchanged, makeQuestion({ kind: 'text' }), 'a')).toBe(unchanged)
  })
})

describe('draftProblem', () => {
  // D145: single/multi always accept free text as a full answer, with or without allowOther.
  it('asks for one option, or accepts free text', () => {
    const question = makeQuestion({ kind: 'single' })
    expect(draftProblem(question, draft())).toBe('Pick one option, or write an answer.')
    expect(draftProblem(question, draft({ selected: ['a'] }))).toBeNull()
    expect(draftProblem({ ...question, allowOther: true }, draft({ text: '  something  ' }))).toBeNull()
    expect(draftProblem({ ...question, allowOther: true }, draft())).toBe(
      'Pick one option, or write an answer.'
    )
  })

  it('asks for at least one option, or accepts free text', () => {
    const question = makeQuestion({ kind: 'multi' })
    expect(draftProblem(question, draft())).toBe('Pick at least one option, or write one.')
    expect(draftProblem(question, draft({ selected: ['a'] }))).toBeNull()
    expect(draftProblem({ ...question, allowOther: true }, draft({ text: 'other' }))).toBeNull()
    expect(draftProblem({ ...question, allowOther: true }, draft())).toBe(
      'Pick at least one option, or write one.'
    )
  })

  it('asks for Yes or No and accepts only those two', () => {
    const question = makeQuestion({ kind: 'confirm' })
    expect(draftProblem(question, draft())).toBe('Choose Yes or No.')
    expect(draftProblem(question, draft({ selected: ['yes'] }))).toBeNull()
    expect(draftProblem(question, draft({ selected: ['no'] }))).toBeNull()
    expect(draftProblem(question, draft({ selected: ['maybe'] }))).toBe('Choose Yes or No.')
  })

  it('asks for text on a text question', () => {
    const question = makeQuestion({ kind: 'text' })
    expect(draftProblem(question, draft())).toBe('Write an answer.')
    expect(draftProblem(question, draft({ text: '  ' }))).toBe('Write an answer.')
    expect(draftProblem(question, draft({ text: 'Use PostgreSQL.' }))).toBeNull()
  })
})

describe('groupReady', () => {
  const questions = [
    makeQuestion({ id: 'q-1', kind: 'single', recommended: 'a' }),
    makeQuestion({ id: 'q-2', kind: 'confirm', recommended: 'yes' })
  ]

  it('is ready when every question has an answer, using recommendations for untouched ones', () => {
    expect(groupReady(group(questions), {})).toBe(true)
  })

  it('is not ready when one question still needs an answer', () => {
    const withEmptyConfirm = [{ ...questions[0]!, kind: 'confirm' as const }, questions[1]!]
    expect(groupReady(group(withEmptyConfirm), {})).toBe(false)
  })
})

describe('toAnswerInputs', () => {
  it('maps every question and trims the free text', () => {
    const questions = [
      makeQuestion({ id: 'q-1', kind: 'multi' }),
      makeQuestion({ id: 'q-2', kind: 'text' })
    ]
    const inputs = toAnswerInputs(group(questions), {
      'q-1': draft({ selected: ['a', 'b'], text: '  note  ' }),
      'q-2': draft({ text: '  Use PostgreSQL.  ' })
    })
    expect(inputs).toEqual([
      { questionId: 'q-1', selected: ['a', 'b'], text: 'note' },
      { questionId: 'q-2', selected: [], text: 'Use PostgreSQL.' }
    ])
  })

  it('uses the initial recommendation for an untouched question', () => {
    const inputs = toAnswerInputs(group([makeQuestion({ kind: 'single', recommended: 'a' })]), {})
    expect(inputs).toEqual([{ questionId: 'q-1', selected: ['a'], text: '' }])
  })
})
