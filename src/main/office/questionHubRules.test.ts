import { describe, expect, it } from 'vitest'
import type { OfficeQuestion, OfficeQuestionKind, OfficeRole } from '../../shared/officeTypes'
import {
  addQuestion,
  addQuestionBatch,
  answerQuestion,
  answerQuestions,
  expiredQuestions,
  formatAnswer,
  isTaskPending,
  openForTask,
  openQuestions,
  openTaskIds,
  parseQuestions,
  QUESTION_ANSWER_MAX,
  QUESTION_CONTEXT_MAX,
  QUESTION_OPTION_DESCRIPTION_MAX,
  QUESTION_OPTIONS_MAX,
  QUESTION_TASK_MAX,
  QUESTION_TEXT_MAX,
  QUESTIONS_MAX,
  QUESTIONS_PER_BATCH_MAX,
  serializeQuestions,
  withdrawForTask,
  type QuestionBatchDraft
} from './questionHubRules'

function question(extra: Partial<OfficeQuestion> = {}): OfficeQuestion {
  return { id: 'q1', task: 'task 1', askedBy: 'developer', text: 'How?', context: '', status: 'open', createdAt: 1, ...extra }
}

const file = (questions: unknown[]): unknown => ({ version: 1, questions })

const OPTIONS = [
  { id: 'pg', label: 'Postgres' },
  { id: 'lite', label: 'SQLite' }
]

function draft(extra: Partial<QuestionBatchDraft> = {}): QuestionBatchDraft {
  return { text: 'Which database?', kind: 'single', options: OPTIONS, ...extra }
}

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

  it('D104: keeps a withdrawn entry with its reason, and accepts one without an answer', () => {
    const [parsed, bare, broken] = parseQuestions(
      file([
        question({ id: 'w1', status: 'withdrawn', answer: '  task cancelled  ', answeredAt: 9 }),
        question({ id: 'w2', status: 'withdrawn' }),
        { ...question({ id: 'w3', status: 'withdrawn' }), answer: 7, answeredAt: 'yesterday' }
      ])
    )
    expect(parsed).toEqual(question({ id: 'w1', status: 'withdrawn', answer: 'task cancelled', answeredAt: 9 }))
    expect(bare).toEqual(question({ id: 'w2', status: 'withdrawn' }))
    expect(broken).toEqual(question({ id: 'w3', status: 'withdrawn' }))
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

  it('keeps the D102 fields of a structured question', () => {
    const [parsed] = parseQuestions(
      file([question({ kind: 'single', options: OPTIONS, recommended: 'pg', allowOther: true, batchId: ' b1 ' })])
    )
    expect(parsed).toEqual(
      question({ kind: 'single', options: OPTIONS, recommended: 'pg', allowOther: true, batchId: 'b1' })
    )
  })

  it('drops broken options, caps the list and drops a recommendation that is not an option', () => {
    const options = [
      { id: 'a', label: 'A' },
      { id: 'a', label: 'duplicate' },
      { id: '', label: 'no id' },
      { id: 'b', label: '   ' },
      { id: 'c', label: 'C', description: 'd'.repeat(QUESTION_OPTION_DESCRIPTION_MAX + 5) },
      ...Array.from({ length: QUESTION_OPTIONS_MAX }, (_, index) => ({ id: `x${index}`, label: `X${index}` }))
    ]
    const [parsed] = parseQuestions(file([question({ kind: 'multi', options, recommended: 'nope' })]))

    expect(parsed.options).toHaveLength(QUESTION_OPTIONS_MAX)
    expect(parsed.options?.[0]).toEqual({ id: 'a', label: 'A' })
    expect(parsed.options?.[1]).toEqual({ id: 'c', label: 'C', description: 'd'.repeat(QUESTION_OPTION_DESCRIPTION_MAX) })
    expect(parsed.options?.some((option) => option.id === 'x10')).toBe(false)
    expect(parsed.recommended).toBeUndefined()
  })

  it('drops an unknown kind, and keeps a confirm recommendation only for yes or no', () => {
    const [unknown, confirm] = parseQuestions(
      file([
        question({ kind: 'ranking' as unknown as OfficeQuestionKind }),
        question({ id: 'q2', kind: 'confirm', recommended: 'maybe' })
      ])
    )
    expect(unknown.kind).toBeUndefined()
    expect(confirm.kind).toBe('confirm')
    expect(confirm.recommended).toBeUndefined()
    expect(parseQuestions(file([question({ kind: 'confirm', recommended: 'no' })]))[0].recommended).toBe('no')
  })

  it('keeps answerData on an answered entry only', () => {
    const answerData = { selected: ['pg'], text: '  note  ' }
    const [answered] = parseQuestions(
      file([question({ status: 'answered', answer: 'Postgres — note', answeredAt: 2, answerData })])
    )
    expect(answered.answerData).toEqual({ selected: ['pg'], text: 'note' })

    const [open] = parseQuestions(file([question({ answerData })]))
    expect(open.answerData).toBeUndefined()
  })

  it('D104: keeps at most QUESTIONS_MAX entries, dropping the oldest closed ones and never an open one', () => {
    const closed = Array.from({ length: QUESTIONS_MAX + 5 }, (_, index) =>
      question({ id: `q${index}`, status: 'answered', answer: 'yes', answeredAt: 2 })
    )
    const parsed = parseQuestions(file(closed))
    expect(parsed).toHaveLength(QUESTIONS_MAX)
    expect(parsed[0].id).toBe('q5')
    expect(parsed[parsed.length - 1].id).toBe(`q${QUESTIONS_MAX + 4}`)

    const mixed = [
      question({ id: 'old-open' }),
      ...Array.from({ length: QUESTIONS_MAX }, (_, index) =>
        question({ id: `c${index}`, status: 'answered', answer: 'yes', answeredAt: 2 })
      ),
      question({ id: 'new-open' })
    ]
    const kept = parseQuestions(file(mixed))
    expect(kept).toHaveLength(QUESTIONS_MAX)
    expect(kept.map((item) => item.id)).toContain('old-open')
    expect(kept.map((item) => item.id)).toContain('new-open')
    expect(kept[kept.length - 1].id).toBe('new-open')

    const allOpen = Array.from({ length: QUESTIONS_MAX + 5 }, (_, index) => question({ id: `q${index}` }))
    expect(parseQuestions(file(allOpen))).toHaveLength(QUESTIONS_MAX + 5)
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

  it('D104: never prunes an open question when the list is at its cap', () => {
    const open = Array.from({ length: QUESTIONS_MAX }, (_, index) => question({ id: `q${index}` }))
    const { list: grown } = addQuestion(open, { task: 'task', askedBy: 'developer', text: 'new?' }, 'new', 9)
    expect(grown).toHaveLength(QUESTIONS_MAX + 1)
    expect(grown[grown.length - 1].id).toBe('new')

    const closed = Array.from({ length: QUESTIONS_MAX }, (_, index) =>
      question({ id: `q${index}`, status: 'answered', answer: 'yes', answeredAt: 2 })
    )
    const { list: trimmed } = addQuestion(closed, { task: 'task', askedBy: 'developer', text: 'new?' }, 'new', 9)
    expect(trimmed).toHaveLength(QUESTIONS_MAX)
    expect(trimmed.map((item) => item.id)).not.toContain('q0')
    expect(trimmed[trimmed.length - 1].id).toBe('new')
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

describe('openTaskIds', () => {
  it('lists every task with an open question once', () => {
    const list = [
      question({ id: 'q1', task: ' a ' }),
      question({ id: 'q2', task: 'a' }),
      question({ id: 'q3', task: 'b' }),
      question({ id: 'q4', task: 'c', status: 'answered', answer: 'yes', answeredAt: 2 })
    ]
    expect(openTaskIds(list)).toEqual(['a', 'b'])
  })
})

describe('formatAnswer', () => {
  it('joins option labels and adds the text after a dash', () => {
    const single = question({ kind: 'single', options: OPTIONS })
    expect(formatAnswer(single, { selected: ['pg'], text: '' })).toBe('Postgres')
    expect(formatAnswer(single, { selected: ['pg'], text: ' since v15 ' })).toBe('Postgres — since v15')

    const multi = question({ kind: 'multi', options: OPTIONS })
    expect(formatAnswer(multi, { selected: ['pg', 'lite'], text: 'both' })).toBe('Postgres, SQLite — both')
  })

  it('reads a confirm as Yes/No and a text question (or an old one) as its text', () => {
    expect(formatAnswer(question({ kind: 'confirm' }), { selected: ['yes'], text: '' })).toBe('Yes')
    expect(formatAnswer(question({ kind: 'confirm' }), { selected: ['no'], text: '' })).toBe('No')
    expect(formatAnswer(question({ kind: 'confirm' }), { selected: ['yes'], text: ' urgent ' })).toBe('Yes — urgent')
    expect(formatAnswer(question({ kind: 'text' }), { selected: [], text: ' use 8080 ' })).toBe('use 8080')
    expect(formatAnswer(question(), { selected: [], text: 'old' })).toBe('old')
  })
})

describe('addQuestionBatch', () => {
  it('adds every draft with its own id and one shared batch id', () => {
    const existing = [question()]
    const { list, questions } = addQuestionBatch(
      existing,
      {
        task: ' build api ',
        askedBy: 'techlead',
        context: ' asked sa ',
        questions: [
          draft({ recommended: 'pg', allowOther: true }),
          draft({ text: '  Ship today?  ', kind: 'confirm', options: undefined, recommended: 'yes' })
        ]
      },
      ['q2', 'q3'],
      ' b1 ',
      99
    )

    expect(questions).toEqual([
      {
        id: 'q2',
        task: 'build api',
        askedBy: 'techlead',
        text: 'Which database?',
        context: 'asked sa',
        status: 'open',
        createdAt: 99,
        kind: 'single',
        options: OPTIONS,
        recommended: 'pg',
        allowOther: true,
        batchId: 'b1'
      },
      {
        id: 'q3',
        task: 'build api',
        askedBy: 'techlead',
        text: 'Ship today?',
        context: 'asked sa',
        status: 'open',
        createdAt: 99,
        kind: 'confirm',
        recommended: 'yes',
        batchId: 'b1'
      }
    ])
    expect(list).toEqual([existing[0], ...questions])
    expect(existing).toHaveLength(1)
  })

  it('D104: keeps every open question when the list is at its cap', () => {
    const open = Array.from({ length: QUESTIONS_MAX }, (_, index) => question({ id: `q${index}` }))
    const { list: next } = addQuestionBatch(
      open,
      { task: 'task', askedBy: 'techlead', questions: [draft({ text: 'new?' })] },
      ['new'],
      'b',
      9
    )
    expect(next).toHaveLength(QUESTIONS_MAX + 1)
    expect(next[next.length - 1].id).toBe('new')

    const closed = Array.from({ length: QUESTIONS_MAX }, (_, index) =>
      question({ id: `q${index}`, status: 'answered', answer: 'yes', answeredAt: 2 })
    )
    const { list: trimmed } = addQuestionBatch(
      closed,
      { task: 'task', askedBy: 'techlead', questions: [draft({ text: 'new?' })] },
      ['new'],
      'b',
      9
    )
    expect(trimmed).toHaveLength(QUESTIONS_MAX)
    expect(trimmed.map((item) => item.id)).not.toContain('q0')
    expect(trimmed[trimmed.length - 1].id).toBe('new')
  })

  it('refuses an empty batch, too many questions and a wrong number of ids', () => {
    expect(() => addQuestionBatch([], { task: 't', askedBy: 'techlead', questions: [] }, [], 'b', 0)).toThrow(
      'at least one'
    )

    const many = Array.from({ length: QUESTIONS_PER_BATCH_MAX + 1 }, () => draft())
    expect(() =>
      addQuestionBatch(
        [],
        { task: 't', askedBy: 'techlead', questions: many },
        many.map((_, index) => `q${index}`),
        'b',
        0
      )
    ).toThrow('at most')

    expect(() => addQuestionBatch([], { task: 't', askedBy: 'techlead', questions: [draft()] }, [], 'b', 0)).toThrow(
      'one id'
    )
  })

  it('rejects each broken draft with a plain error naming its number', () => {
    const cases: readonly { readonly questions: readonly QuestionBatchDraft[]; readonly message: string }[] = [
      { questions: [draft({ text: '  ' })], message: 'Question 1 of the batch: the text is empty' },
      {
        questions: [draft(), draft({ text: 'x'.repeat(QUESTION_TEXT_MAX + 1) })],
        message: 'Question 2 of the batch: the text is longer'
      },
      { questions: [draft({ options: [{ id: 'a', label: 'A' }] })], message: 'at least 2 options' },
      {
        questions: [draft({ options: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }] })],
        message: 'share the id'
      },
      {
        questions: [draft({ options: [{ id: '', label: 'A' }, { id: 'b', label: 'B' }] })],
        message: 'option id'
      },
      {
        questions: [draft({ options: [{ id: 'a', label: '   ' }, { id: 'b', label: 'B' }] })],
        message: 'option label'
      },
      { questions: [draft({ kind: 'confirm', options: OPTIONS })], message: 'takes no options' },
      { questions: [draft({ kind: 'text' })], message: 'takes no options' },
      { questions: [draft({ recommended: 'nope' })], message: 'not one of its options' },
      { questions: [draft({ kind: 'confirm', options: undefined, recommended: 'maybe' })], message: 'recommends "yes" or "no"' },
      { questions: [draft({ kind: 'text', options: undefined, recommended: 'x' })], message: 'no recommended answer' }
    ]

    for (const item of cases) {
      expect(() =>
        addQuestionBatch(
          [],
          { task: 't', askedBy: 'techlead', questions: item.questions },
          item.questions.map((_, index) => `q${index}`),
          'b',
          0
        )
      ).toThrow(item.message)
    }
  })
})

describe('answerQuestions', () => {
  it('answers single, multi, confirm and text questions, old ones included', () => {
    const list = [
      question({ id: 'q1', kind: 'single', options: OPTIONS, recommended: 'pg' }),
      question({ id: 'q2', kind: 'multi', options: OPTIONS }),
      question({ id: 'q3', kind: 'confirm' }),
      question({ id: 'q4', kind: 'text' }),
      question({ id: 'q5' })
    ]
    const { list: next, questions } = answerQuestions(
      list,
      [
        { questionId: 'q1', selected: ['pg'], text: '' },
        { questionId: 'q2', selected: ['pg', 'lite'], text: '' },
        { questionId: 'q3', selected: ['no'], text: '' },
        { questionId: 'q4', selected: [], text: '  use 8080  ' },
        { questionId: 'q5', selected: [], text: '  old answer  ' }
      ],
      42
    )

    expect(questions.map((item) => item.answer)).toEqual([
      'Postgres',
      'Postgres, SQLite',
      'No',
      'use 8080',
      'old answer'
    ])
    expect(questions.every((item) => item.status === 'answered' && item.answeredAt === 42)).toBe(true)
    expect(questions[3].answerData).toEqual({ selected: [], text: 'use 8080' })
    expect(questions[0].answerData).toEqual({ selected: ['pg'], text: '' })
    expect(openQuestions(next)).toEqual([])
  })

  it('accepts free text for single and multi only when allowOther is on', () => {
    const single = question({ kind: 'single', options: OPTIONS, allowOther: true })
    const { questions } = answerQuestions([single], [{ questionId: 'q1', selected: [], text: ' MySQL ' }], 1)
    expect(questions[0]).toMatchObject({ answer: 'MySQL', answerData: { selected: [], text: 'MySQL' } })

    expect(() =>
      answerQuestions([question({ kind: 'single', options: OPTIONS })], [{ questionId: 'q1', selected: [], text: 'MySQL' }], 1)
    ).toThrow('exactly one')
    expect(() =>
      answerQuestions([question({ kind: 'multi', options: OPTIONS, allowOther: true })], [{ questionId: 'q1', selected: [], text: '   ' }], 1)
    ).toThrow('at least one')
  })

  it('rejects a wrong number of choices, an unknown option, an unknown id and an answered one', () => {
    expect(() =>
      answerQuestions([question({ kind: 'single', options: OPTIONS })], [{ questionId: 'q1', selected: ['pg', 'lite'], text: '' }], 1)
    ).toThrow('exactly one')
    expect(() =>
      answerQuestions([question({ kind: 'confirm' })], [{ questionId: 'q1', selected: ['yes', 'no'], text: '' }], 1)
    ).toThrow('yes')
    expect(() =>
      answerQuestions([question({ kind: 'multi', options: OPTIONS })], [{ questionId: 'q1', selected: ['nope'], text: '' }], 1)
    ).toThrow('not one of its options')
    expect(() => answerQuestions([], [{ questionId: 'nope', selected: [], text: 'x' }], 1)).toThrow(
      'No question with id nope'
    )
    expect(() =>
      answerQuestions(
        [question({ status: 'answered', answer: 'yes', answeredAt: 1 })],
        [{ questionId: 'q1', selected: [], text: 'x' }],
        2
      )
    ).toThrow('already answered')
    expect(() =>
      answerQuestions(
        [question()],
        [
          { questionId: 'q1', selected: [], text: 'a' },
          { questionId: 'q1', selected: [], text: 'b' }
        ],
        1
      )
    ).toThrow('answered twice')
  })

  it('is all or nothing: one bad answer leaves every question open', () => {
    const list = [question({ id: 'q1', kind: 'text' }), question({ id: 'q2', kind: 'single', options: OPTIONS })]
    expect(() =>
      answerQuestions(
        list,
        [
          { questionId: 'q1', selected: [], text: 'ok' },
          { questionId: 'q2', selected: [], text: '' }
        ],
        5
      )
    ).toThrow('exactly one')
    expect(list.every((item) => item.status === 'open')).toBe(true)
  })

  it('trims and caps the stored answer text', () => {
    const { questions } = answerQuestions(
      [question({ kind: 'text' })],
      [{ questionId: 'q1', selected: [], text: `  ${'a'.repeat(QUESTION_ANSWER_MAX + 10)}  ` }],
      1
    )
    expect(questions[0].answerData?.text).toHaveLength(QUESTION_ANSWER_MAX)
    expect(questions[0].answer).toHaveLength(QUESTION_ANSWER_MAX)
  })
})

describe('withdrawForTask', () => {
  it('D104: closes every open question of the task with the reason, and keeps the others', () => {
    const list = [
      question({ id: 'q1', task: ' Build API ' }),
      question({ id: 'q2', task: 'build api', status: 'answered', answer: 'yes', answeredAt: 2 }),
      question({ id: 'q3', task: 'deploy' })
    ]
    const { list: next, withdrawn } = withdrawForTask(list, '  BUILD api  ', '  task cancelled  ', 9)

    expect(withdrawn.map((item) => item.id)).toEqual(['q1'])
    expect(withdrawn[0]).toMatchObject({ status: 'withdrawn', answer: 'task cancelled', answeredAt: 9 })
    expect(next[1]).toBe(list[1])
    expect(next[2]).toBe(list[2])
    expect(openQuestions(next).map((item) => item.id)).toEqual(['q3'])
    expect(list[0].status).toBe('open')
  })

  it('D104: withdraws nothing for a task with no open question', () => {
    const list = [question({ id: 'q1', status: 'answered', answer: 'yes', answeredAt: 2 })]
    const { list: next, withdrawn } = withdrawForTask(list, 'task 1', 'released', 5)
    expect(withdrawn).toEqual([])
    expect(next).toEqual(list)
  })
})

describe('D122: flow approvals and expiry', () => {
  const flow = { taskId: 't1', step: 2, attempt: 1 }

  it('keeps a flow reference and an expiry when reading a stored file, and drops a broken one alone', () => {
    const stored = question({ flow, expiresAt: 500 })
    expect(parseQuestions(file([stored]))[0]).toMatchObject({ flow, expiresAt: 500 })
    expect(parseQuestions(file([question({ flow, expiresAt: Number.NaN })]))[0]?.expiresAt).toBeUndefined()

    const brokenFlow = question({ flow: { taskId: '', step: -1, attempt: 0 } as never })
    expect(parseQuestions(file([brokenFlow]))[0]?.flow).toBeUndefined()
    expect(parseQuestions(file([brokenFlow]))[0]?.id).toBe('q1')
  })

  it('adds a raised question with its flow reference and expiry', () => {
    const { question: added } = addQuestion([], { task: 't1', askedBy: 'pm', text: 'Go?', flow, expiresAt: 500 }, 'q1', 1)
    expect(added).toMatchObject({ flow, expiresAt: 500 })
    expect(() =>
      addQuestion([], { task: 't1', askedBy: 'pm', text: 'Go?', flow: { taskId: '', step: 0, attempt: 1 } }, 'q2', 1)
    ).toThrow('flow approval')
  })

  it('gives every question of a batch the same flow reference and expiry', () => {
    const { questions } = addQuestionBatch(
      [],
      { task: 't1', askedBy: 'pm', questions: [draft(), { text: 'Why?', kind: 'text' }], flow, expiresAt: 500 },
      ['q1', 'q2'],
      'b1',
      1
    )
    expect(questions.every((item) => item.flow?.taskId === 't1' && item.expiresAt === 500)).toBe(true)
  })

  it('lists only open questions whose answer-by time has come', () => {
    const list = [
      question({ id: 'q1', expiresAt: 100 }),
      question({ id: 'q2', expiresAt: 300 }),
      question({ id: 'q3' }),
      question({ id: 'q4', expiresAt: 50, status: 'answered', answer: 'yes', answeredAt: 60 })
    ]
    expect(expiredQuestions(list, 200).map((item) => item.id)).toEqual(['q1'])
    expect(expiredQuestions(list, 100).map((item) => item.id)).toEqual(['q1'])
    expect(expiredQuestions(list, 49)).toEqual([])
    expect(expiredQuestions(list, Number.NaN)).toEqual([])
  })
})
