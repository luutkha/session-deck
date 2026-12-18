import { describe, expect, it, vi } from 'vitest'
import type { OfficeQuestion, OfficeTaskStatus } from '../../shared/officeTypes'
import type { Session } from '../../shared/types'
import type { OfficeTask } from './officeContract'
import {
  appendLessons,
  asAcceptance,
  asAnswerInputs,
  asDeveloperAgent,
  asJiraTicketIds,
  guessOfficeTaskIntent,
  asReleaseDays,
  asSubmitOptions,
  asTaskAction,
  asTaskPriority,
  assertPromptTyped,
  briefNeedsFile,
  briefPointerText,
  expectsJiraConfirm,
  idleOfficeSessionsToRemove,
  isBareOfficeTesterName,
  isJiraGoQuestion,
  isQueuedSend,
  isTesterSessionForTask,
  isTrustRefusal,
  isUnreadableAnswer,
  isDefaultIntegrationBranch,
  nextAutoStartBacklogTask,
  OFFICE_IDLE_REMOVE_MS,
  OFFICE_TASK_DISK_TTL_MS,
  officeTasksDueForLifecycleCleanup,
  officeTesterSessionName,
  officeTesterTaskSessionName,
  PM_ROUND_MS,
  pmRoundPrompt,
  testerTestRefLine,
  buildAnswersMessage,
  createDefaultIo,
  openQuestionsForTask,
  parseDevelopersFile,
  parseLessons,
  parseTaskTemplates,
  questionsNotice,
  reportSummary,
  serializeDevelopersFile,
  serializeTaskTemplates,
  validateDeveloperConfig
} from './officeWiringLogic'

/** D105: proves the real Office IO writes through the atomic helper (temp file + rename), not file.writeFile. */
const { writeFileAtomicMock } = vi.hoisted(() => ({
  writeFileAtomicMock: vi.fn(async (_path: string, _text: string): Promise<void> => undefined)
}))
vi.mock('./safeFile', () => ({ writeFileAtomic: writeFileAtomicMock }))

const REFUSAL =
  '"Tech Lead" is asking whether to trust its folder. Nothing was typed. Ask the user, then answer with press_keys (Enter = the highlighted option), and send the prompt again.'

describe('assertPromptTyped', () => {
  it("throws Jarvis's refusal text when Claude asks about folder trust", () => {
    expect(() => assertPromptTyped('Tech Lead', REFUSAL)).toThrow(/asking whether to trust its folder/)
    expect(() => assertPromptTyped('Tech Lead', REFUSAL)).toThrow(/"Tech Lead" is asking whether to trust its folder/)
  })

  it('matches the refusal case-insensitively', () => {
    expect(() => assertPromptTyped('Tech Lead', '"Tech Lead" is ASKING WHETHER TO TRUST its folder.')).toThrow()
  })

  it('passes a normal send result', () => {
    expect(() => assertPromptTyped('Tech Lead', 'Sent to "Tech Lead"; it started working.')).not.toThrow()
    expect(() => assertPromptTyped('Tech Lead', '')).not.toThrow()
  })
})

describe('isTrustRefusal', () => {
  it('detects the folder-trust refusal substring', () => {
    expect(isTrustRefusal(REFUSAL)).toBe(true)
    expect(isTrustRefusal('Sent to "PM"; it started working.')).toBe(false)
  })
})

describe('officeTesterSessionName / isBareOfficeTesterName (D118)', () => {
  it('builds Tester · <suffix> names and rejects empty suffixes', () => {
    expect(officeTesterSessionName('SHGHL-4231')).toBe('Tester · SHGHL-4231')
    expect(officeTesterSessionName('  task-id  ')).toBe('Tester · task-id')
    expect(() => officeTesterSessionName('')).toThrow(/ticket or task id/)
  })

  it('treats bare Tester (and missing suffix) as forbidden', () => {
    expect(isBareOfficeTesterName('Tester')).toBe(true)
    expect(isBareOfficeTesterName('Tester · ')).toBe(true)
    expect(isBareOfficeTesterName('QA')).toBe(true)
    expect(isBareOfficeTesterName('Tester · SHGHL-4231')).toBe(false)
  })
})

describe('D119 Tester names and reclaim', () => {
  it('adds the first 6 task-id characters to a ticket name, and uses the id when there is no ticket', () => {
    expect(officeTesterTaskSessionName({ id: 'abcdef1234', ticketId: 'SHGHL-42' })).toBe('Tester · SHGHL-42 · abcdef')
    expect(officeTesterTaskSessionName({ id: 'abc', ticketId: '  ' })).toBe('Tester · abc')
  })

  it('finds an older ticket-named Tester and the new one, but never another task', () => {
    const task = { id: 'abcdef1234', ticketId: 'SHGHL-42' }
    expect(isTesterSessionForTask('Tester · SHGHL-42', task)).toBe(true)
    expect(isTesterSessionForTask('Tester · SHGHL-42 · abcdef', task)).toBe(true)
    expect(isTesterSessionForTask('Tester · SHGHL-43 · abcdef', task)).toBe(false)
    expect(isTesterSessionForTask('Tester · abcdef1234', task)).toBe(false)
    expect(isTesterSessionForTask('Tester · abcdef1234', { id: 'abcdef1234' })).toBe(true)
  })

  it('adds the checkout line to a Tester brief only when a ref is given', () => {
    expect(testerTestRefLine('release/1.2')).toBe(
      'Check out release/1.2 in your folder before testing (git fetch && git checkout release/1.2).'
    )
    expect(testerTestRefLine('  ')).toBeUndefined()
    expect(testerTestRefLine(undefined)).toBeUndefined()
  })
})

describe('D119 ask/answer result texts', () => {
  it('detects a queued send (the prompt was not typed now)', () => {
    expect(isQueuedSend('Queued for "Tech Lead" (position 1); it is typed in when the current turn finishes.')).toBe(true)
    expect(isQueuedSend('Queued as number 2 for "Tech Lead".')).toBe(true)
    expect(isQueuedSend('Sent to "Tech Lead"; it started working.')).toBe(false)
  })

  it('detects get_last_answer texts that are not an answer', () => {
    expect(isUnreadableAnswer('No saved conversation to read; "X" is idle. Its screen:')).toBe(true)
    expect(isUnreadableAnswer('The last prompt has no reply yet; "X" is working.')).toBe(true)
    expect(isUnreadableAnswer('Last reply of "X":\nAdvice')).toBe(false)
  })
})

describe('D119 long briefs', () => {
  it('writes a brief to a file only when it is over the cap', () => {
    expect(briefNeedsFile('a'.repeat(3500))).toBe(false)
    expect(briefNeedsFile('a'.repeat(3501))).toBe(true)
  })

  it('points the session at the file and repeats the first line', () => {
    const text = '\n[Office] Task t-1: do it\nmore details'
    expect(briefPointerText('C:\\data\\office\\briefs\\t-1-1.md', text)).toBe(
      '[Office] Your full brief is in this file; read it completely before you act: C:\\data\\office\\briefs\\t-1-1.md\n[Office] Task t-1: do it'
    )
  })
})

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

function question(partial: Partial<OfficeQuestion> & Pick<OfficeQuestion, 'id' | 'status' | 'createdAt'>): OfficeQuestion {
  return { task: 't-1', askedBy: 'techlead', text: partial.id, context: '', ...partial }
}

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

describe('parseDevelopersFile / serializeDevelopersFile', () => {
  it('round-trips the overrides by session id', () => {
    const developers = new Map([
      ['dev-1', { model: 'opus', extraInstructions: 'Be careful.' }],
      ['dev-2', { model: '', extraInstructions: 'Write tests first.' }]
    ])
    const text = serializeDevelopersFile(developers)
    expect(text.endsWith('\n')).toBe(true)
    expect(parseDevelopersFile(JSON.parse(text))).toEqual(developers)
  })

  it('drops broken entries one by one instead of failing the file', () => {
    const parsed = parseDevelopersFile({
      version: 1,
      developers: {
        'dev-1': { model: 'sonnet', extraInstructions: '' },
        // A bad model is normalised away and leaves an empty override, which is no override at all.
        'dev-2': { model: 'not a model!', extraInstructions: '' },
        'dev-3': 'nope',
        'dev-4': { model: 42, extraInstructions: 'x' },
        '': { model: 'haiku', extraInstructions: '' }
      }
    })
    expect([...parsed.keys()]).toEqual(['dev-1', 'dev-4'])
    expect(parsed.get('dev-4')).toEqual({ model: '', extraInstructions: 'x' })
  })

  it('treats anything but the stored shape as no overrides', () => {
    expect(parseDevelopersFile(null).size).toBe(0)
    expect(parseDevelopersFile({ version: 2, developers: {} }).size).toBe(0)
    expect(parseDevelopersFile({ version: 1, developers: [] }).size).toBe(0)
  })

  it('D106/D107: keeps a valid agent and drops an unknown one without losing the rest of the override', () => {
    const parsed = parseDevelopersFile({
      version: 1,
      developers: {
        'dev-1': { model: 'opus', extraInstructions: '', agent: 'opencode' },
        'dev-2': { model: 'sonnet-4', extraInstructions: 'Careful.', agent: 'cursor' },
        'dev-3': { model: 'gpt-5', extraInstructions: 'Unknown.', agent: 'gemini' }
      }
    })
    expect(parsed.get('dev-1')).toEqual({ model: 'opus', extraInstructions: '', agent: 'opencode' })
    expect(parsed.get('dev-2')).toEqual({ model: 'sonnet-4', extraInstructions: 'Careful.', agent: 'cursor' })
    expect(parsed.get('dev-3')).toEqual({ model: 'gpt-5', extraInstructions: 'Unknown.' })
  })
})

describe('validateDeveloperConfig', () => {
  it('accepts a model and instructions and trims them', () => {
    expect(validateDeveloperConfig({ model: ' anthropic-claude-3[1m] ', extraInstructions: ' Use TDD. ' })).toEqual({
      model: 'anthropic-claude-3[1m]',
      extraInstructions: 'Use TDD.'
    })
  })

  it('refuses a bad model, non-text fields and oversized instructions', () => {
    expect(() => validateDeveloperConfig({ model: 'opus!', extraInstructions: '' })).toThrow(/developer model/)
    expect(() => validateDeveloperConfig({ model: 42, extraInstructions: '' })).toThrow(/developer model/)
    expect(() => validateDeveloperConfig({ model: '', extraInstructions: 1 })).toThrow(/instructions/)
    expect(() => validateDeveloperConfig({ model: '', extraInstructions: 'x'.repeat(4001) })).toThrow(/4000/)
    expect(() => validateDeveloperConfig(null)).toThrow(/object/)
  })

  it('D106/D107: keeps an optional agent and refuses an unknown one', () => {
    expect(validateDeveloperConfig({ model: '', extraInstructions: '', agent: 'opencode' })).toEqual({
      model: '',
      extraInstructions: '',
      agent: 'opencode'
    })
    expect(validateDeveloperConfig({ model: 'sonnet-4', extraInstructions: '', agent: 'cursor' })).toEqual({
      model: 'sonnet-4',
      extraInstructions: '',
      agent: 'cursor'
    })
    // D107: a Cursor bracket form keeps its '='.
    expect(
      validateDeveloperConfig({ model: 'claude-opus-4-8[context=1m]', extraInstructions: '', agent: 'cursor' })
    ).toEqual({ model: 'claude-opus-4-8[context=1m]', extraInstructions: '', agent: 'cursor' })
    expect(validateDeveloperConfig({ model: '', extraInstructions: '', agent: null })).toEqual({
      model: '',
      extraInstructions: ''
    })
    expect(() => validateDeveloperConfig({ model: '', extraInstructions: '', agent: 'gemini' })).toThrow(/developer agent/)
  })
})

describe('asDeveloperAgent', () => {
  it('reads null and undefined as no agent and accepts the known ones', () => {
    expect(asDeveloperAgent(null)).toBeUndefined()
    expect(asDeveloperAgent(undefined)).toBeUndefined()
    expect(asDeveloperAgent('claude')).toBe('claude')
    expect(asDeveloperAgent('opencode')).toBe('opencode')
    expect(asDeveloperAgent('cursor')).toBe('cursor')
  })

  it('refuses anything else with a plain error', () => {
    expect(() => asDeveloperAgent('gemini')).toThrow('Invalid developer agent')
    expect(() => asDeveloperAgent(42)).toThrow(/claude/)
    expect(() => asDeveloperAgent('')).toThrow(/claude/)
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

describe('asTaskAction', () => {
  it('accepts every action the screen offers and refuses anything else', () => {
    for (const action of ['retry', 'nudge', 'reroute', 'cancel', 'reopen', 'release', 'approve-plan', 'land'] as const) {
      expect(asTaskAction(action)).toBe(action)
    }
    expect(() => asTaskAction('delete')).toThrow(/retry/)
    expect(() => asTaskAction(42)).toThrow(/task action/)
  })
})

describe('appendLessons / parseLessons', () => {
  it('writes a new file with the header and one "- " line per lesson', () => {
    const text = appendLessons(null, ['2026-11-29 [shop] Run the tests first.'], 200)
    expect(text).toBe('# Project memory (lessons from finished tasks)\n- 2026-11-29 [shop] Run the tests first.\n')
    expect(parseLessons(text)).toEqual(['2026-11-29 [shop] Run the tests first.'])
  })

  it('appends to the lessons of an existing file and reads them oldest first', () => {
    const first = appendLessons(null, ['first'], 200)
    const second = appendLessons(first, ['second'], 200)
    expect(parseLessons(second)).toEqual(['first', 'second'])
  })

  it('keeps one line per lesson and drops blank ones', () => {
    const text = appendLessons(null, ['  a\nlesson  with\nlines ', '   '], 200)
    expect(parseLessons(text)).toEqual(['a lesson with lines'])
  })

  it('keeps only the newest lessons and never duplicates the header', () => {
    const text = appendLessons(null, ['one', 'two', 'three'], 2)
    expect(text.split('\n').filter((line) => line.startsWith('# '))).toHaveLength(1)
    expect(parseLessons(text)).toEqual(['two', 'three'])
  })

  it('rebuilds the file from its lessons, so a hand edit cannot add a second header', () => {
    const handEdited = '# My own header\n- old lesson\n\nsome stray note\n- another lesson\n'
    const text = appendLessons(handEdited, ['new lesson'], 200)
    expect(text).toBe(
      '# Project memory (lessons from finished tasks)\n- old lesson\n- another lesson\n- new lesson\n'
    )
  })

  it('reads a missing or empty file as no lessons, and ignores lines that are not lessons', () => {
    expect(parseLessons(null)).toEqual([])
    expect(parseLessons('')).toEqual([])
    expect(parseLessons('# Header\n\nplain text\n* not a lesson\n- real one\n')).toEqual(['real one'])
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

describe('reportSummary', () => {
  it('uses the first non-empty, non-heading lines as one plain line', () => {
    const markdown = [
      '# Report',
      '',
      '## What changed',
      '- Added the dark theme.',
      '- **Fixed** the settings toggle.',
      '',
      '## Tests',
      '48 unit tests pass.'
    ].join('\n')
    expect(reportSummary(markdown)).toBe(
      'Added the dark theme. Fixed the settings toggle. 48 unit tests pass.'
    )
  })

  it('is empty when the report is only headings, and capped at 300 characters', () => {
    expect(reportSummary('# Only\n## Headings')).toBe('')
    expect(reportSummary('x'.repeat(1000))).toHaveLength(300)
  })
})

describe('createDefaultIo writeFile', () => {
  it('writes every Office file through the atomic helper', async () => {
    const io = createDefaultIo('1.0.0')
    await io.writeFile('C:\\office\\tasks.json', '{"version":1}')
    expect(writeFileAtomicMock).toHaveBeenCalledWith('C:\\office\\tasks.json', '{"version":1}')
  })
})

describe('asSubmitOptions', () => {
  it('reads null as no options and keeps the backlog flag and priority', () => {
    expect(asSubmitOptions(null)).toEqual({})
    expect(asSubmitOptions(undefined)).toEqual({})
    expect(asSubmitOptions({ backlog: true, priority: 2 })).toEqual({ backlog: true, priority: 2 })
    expect(asSubmitOptions({ backlog: false })).toEqual({ backlog: false })
    expect(asSubmitOptions({ intent: 'test' })).toEqual({ intent: 'test' })
  })

  it('refuses a non-object, an unknown key, a non-boolean backlog and a bad priority', () => {
    expect(() => asSubmitOptions('backlog')).toThrow(/object/)
    expect(() => asSubmitOptions({ backlog: true, urgent: true })).toThrow(/Unknown task options: urgent/)
    expect(() => asSubmitOptions({ backlog: 'yes' })).toThrow(/backlog option/)
    expect(() => asSubmitOptions({ priority: 4 })).toThrow(/priority/)
    expect(() => asSubmitOptions({ intent: 'qa' })).toThrow(/intent/)
  })

  it('D106: accepts 1 to 10 repo ids, trimmed and deduplicated', () => {
    expect(asSubmitOptions({ repoIds: [' r1 ', 'r2', 'r1'] })).toEqual({ repoIds: ['r1', 'r2'] })
    expect(asSubmitOptions({ backlog: true, repoIds: ['r1'] })).toEqual({ backlog: true, repoIds: ['r1'] })
    const ten = Array.from({ length: 10 }, (_, index) => `r${index}`)
    expect(asSubmitOptions({ repoIds: ten }).repoIds).toEqual(ten)
  })

  it('D106: refuses a broken repo list', () => {
    expect(() => asSubmitOptions({ repoIds: 'r1' })).toThrow(/repos/)
    expect(() => asSubmitOptions({ repoIds: [] })).toThrow(/1 to 10/)
    expect(() =>
      asSubmitOptions({ repoIds: Array.from({ length: 11 }, (_, index) => `r${index}`) })
    ).toThrow(/1 to 10/)
    expect(() => asSubmitOptions({ repoIds: ['r1', '  '] })).toThrow(/repo id/)
    expect(() => asSubmitOptions({ repoIds: [42] })).toThrow(/repo id/)
    expect(() => asSubmitOptions({ repoIds: ['x'.repeat(101)] })).toThrow(/repo id/)
  })

  it('D119: takes a test ref as a short ref without whitespace', () => {
    expect(asSubmitOptions({ testRef: '  release/1.2  ' })).toEqual({ testRef: 'release/1.2' })
    expect(asSubmitOptions({ testRef: '  ' })).toEqual({})
    expect(asSubmitOptions({ testRef: 'a'.repeat(200) }).testRef).toHaveLength(200)
    expect(() => asSubmitOptions({ testRef: 42 })).toThrow(/test ref must be text/)
    expect(() => asSubmitOptions({ testRef: 'a'.repeat(201) })).toThrow(/200 characters/)
    expect(() => asSubmitOptions({ testRef: 'release 1' })).toThrow(/whitespace/)
  })
})

describe('asTaskPriority / asReleaseDays', () => {
  it('accepts 0..3 and whole days 1..365', () => {
    for (const value of [0, 1, 2, 3] as const) expect(asTaskPriority(value)).toBe(value)
    expect(asReleaseDays(1)).toBe(1)
    expect(asReleaseDays(365)).toBe(365)
  })

  it('refuses fractional, out-of-range and non-number values', () => {
    for (const value of [4, -1, 1.5, '2', null]) expect(() => asTaskPriority(value)).toThrow(/0, 1, 2 or 3/)
    for (const value of [0, 366, 2.5, '7']) expect(() => asReleaseDays(value)).toThrow(/1 to 365/)
  })
})

describe('D120 asAcceptance', () => {
  it('trims the criteria and drops the empty ones', () => {
    expect(asAcceptance(['  Login works  ', '', '   ', 'Errors are shown'])).toEqual(['Login works', 'Errors are shown'])
    expect(() => asAcceptance('nothing')).toThrow(/list of text/)
    expect(asAcceptance(null)).toBeUndefined()
    expect(asAcceptance(undefined)).toBeUndefined()
  })

  it('reads an all-empty list as no criteria and refuses a non-text entry', () => {
    expect(asAcceptance(['', '  '])).toBeUndefined()
    expect(asAcceptance([])).toBeUndefined()
    expect(() => asAcceptance(['ok', 42])).toThrow(/must be text/)
  })

  it('refuses too many criteria and one that is too long', () => {
    expect(asAcceptance(Array.from({ length: 20 }, (_, index) => `c${index}`))).toHaveLength(20)
    expect(() => asAcceptance(Array.from({ length: 21 }, (_, index) => `c${index}`))).toThrow(/at most 20/)
    expect(asAcceptance(['x'.repeat(300)])).toHaveLength(1)
    expect(() => asAcceptance(['x'.repeat(301)])).toThrow(/at most 300/)
  })
})

describe('D120 guessOfficeTaskIntent', () => {
  it('routes a plain description that mentions tests to build', () => {
    expect(guessOfficeTaskIntent('Fix the login test', '')).toBe('build')
    expect(guessOfficeTaskIntent('Add retry', 'Write tests for the parser')).toBe('build')
  })

  it('routes a clear testing phrase to test', () => {
    expect(guessOfficeTaskIntent('Test only: login', '')).toBe('test')
    expect(guessOfficeTaskIntent('retest SHGHL-1', '')).toBe('test')
    expect(guessOfficeTaskIntent('Regression testing', '')).toBe('test')
  })
})

describe('D120 asJiraTicketIds', () => {
  it('keeps valid ticket keys, trimmed and deduplicated', () => {
    expect(asJiraTicketIds([' SHGHL-1 ', 'ABC-42', 'SHGHL-1'])).toEqual(['SHGHL-1', 'ABC-42'])
    expect(asJiraTicketIds(Array.from({ length: 50 }, (_, index) => `ABC-${index + 1}`))).toHaveLength(50)
  })

  it('refuses a bad id and more than 50 tickets', () => {
    expect(() => asJiraTicketIds(['not-a-ticket'])).toThrow(/ABC-123/)
    expect(() => asJiraTicketIds(['shghl-1'])).toThrow(/ABC-123/)
    expect(() => asJiraTicketIds([])).toThrow(/1 to 50/)
    expect(() => asJiraTicketIds(Array.from({ length: 51 }, (_, index) => `ABC-${index + 1}`))).toThrow(/1 to 50/)
  })
})

describe('parseTaskTemplates / serializeTaskTemplates', () => {
  const template = { id: 'tpl-1', title: 'Dark mode', description: 'Follow the system theme.', repoId: 'r1', priority: 2 as const }

  it('round-trips the templates and ends with a newline', () => {
    const text = serializeTaskTemplates([template])
    expect(text.endsWith('\n')).toBe(true)
    expect(parseTaskTemplates(JSON.parse(text))).toEqual([template])
  })

  it('drops a broken entry alone and keeps a template without repo or priority', () => {
    const parsed = parseTaskTemplates({
      version: 1,
      templates: [
        { id: 'ok', title: 'Plain', description: '' },
        { id: '', title: 'No id', description: '' },
        { id: 'no-title', title: '   ', description: '' },
        { id: 'no-body', title: 'T', description: 42 },
        { id: 'bad-priority', title: 'T', description: '', priority: 9 }
      ]
    })
    expect(parsed).toEqual([
      { id: 'ok', title: 'Plain', description: '' },
      { id: 'bad-priority', title: 'T', description: '' }
    ])
  })

  it('treats anything but the stored shape as no templates and keeps the newest 50', () => {
    expect(parseTaskTemplates(null)).toEqual([])
    expect(parseTaskTemplates({ version: 2, templates: [] })).toEqual([])
    expect(parseTaskTemplates({ version: 1, templates: {} })).toEqual([])
    const many = Array.from({ length: 60 }, (_, index) => ({ id: `t-${index}`, title: `T${index}`, description: '' }))
    const kept = parseTaskTemplates({ version: 1, templates: many })
    expect(kept).toHaveLength(50)
    expect(kept[0]?.id).toBe('t-10')
    expect(kept.at(-1)?.id).toBe('t-59')
  })
})

// ---- D123: the PM round and the idle Office sessions -------------------------------------------------------------

const HOUR_MS = 60 * 60_000

function task(partial: Partial<OfficeTask> & Pick<OfficeTask, 'id' | 'title'> & { readonly status: OfficeTaskStatus }): OfficeTask {
  return { description: 'Do it.', notes: [], createdAt: 1, updatedAt: 1, origin: 'user', ...partial }
}

function officeSession(
  partial: Partial<Session> & Pick<Session, 'id' | 'name'> & { readonly createdAt: number }
): Session {
  return { cwd: 'C:\\work', groupId: null, statusId: null, order: 0, claudeArgs: [], ...partial }
}

describe('D123 pmRoundPrompt', () => {
  const now = 100 * HOUR_MS

  it('starts with the PM-round header and lists every open task with owner, silence and flags', () => {
    const prompt = pmRoundPrompt(
      [
        task({
          id: 't-1',
          title: 'Fix the login',
          status: 'in-progress',
          ownerRole: 'techlead',
          lastStep: { sessionId: 'tl-1', label: 'Hand-off', prompt: 'Do it.', at: now - 12 * 60_000 }
        }),
        task({
          id: 't-2',
          title: 'Dark mode',
          status: 'pending-question',
          updatedAt: now - 40 * 60_000,
          paused: { reason: 'quota', at: 1 },
          stuck: { role: 'pm', message: 'No progress for 40m; nudged owner', at: 1, count: 1 }
        }),
        task({ id: 't-done', title: 'Already done', status: 'done' }),
        task({ id: 't-backlog', title: 'Not started', status: 'backlog' })
      ],
      now
    )

    expect(PM_ROUND_MS).toBe(15 * 60_000)
    expect(prompt.startsWith('[Office] PM round (every 15 min):')).toBe(true)
    expect(prompt).toContain('2 open tasks on the board')
    expect(prompt).toContain('t-1')
    expect(prompt).toContain('Fix the login')
    expect(prompt).toContain('in-progress, owner techlead, 12m since last progress')
    expect(prompt).toContain('t-2')
    expect(prompt).toContain('pending-question, owner pm, 40m since last progress')
    expect(prompt).toContain('waiting for the person')
    expect(prompt).toContain('paused (quota)')
    expect(prompt).toContain('stuck (No progress for 40m; nudged owner)')
    expect(prompt).not.toContain('t-done')
    expect(prompt).not.toContain('t-backlog')
    // The instructions name the tool, the person wait, and the 1-3 line answer.
    expect(prompt).toContain('office_nudge')
    expect(prompt).toContain('office_handoff')
    expect(prompt).toContain('paused tasks alone')
    expect(prompt).toContain('1-3 line summary')
  })

  it('keeps the title short and says one task in the singular', () => {
    const prompt = pmRoundPrompt([task({ id: 't-1', title: 'x'.repeat(200), status: 'planning' })], now)

    expect(prompt).toContain('1 open task on the board')
    expect(prompt).not.toContain('x'.repeat(100))
  })
})

describe('D145 office lifecycle cleanup selection', () => {
  const day = 24 * 60 * 60_000
  const now = 10 * day

  it('names main and master as integration branches', () => {
    expect(isDefaultIntegrationBranch('main')).toBe(true)
    expect(isDefaultIntegrationBranch('Master')).toBe(true)
    expect(isDefaultIntegrationBranch('develop')).toBe(false)
    expect(OFFICE_TASK_DISK_TTL_MS).toBe(3 * day)
  })

  it('selects done/cancelled tasks past the 3-day TTL that still have sessions', () => {
    const due = officeTasksDueForLifecycleCleanup(
      [
        task({
          id: 'old-done',
          title: 'Old',
          status: 'done',
          updatedAt: now - 3 * day,
          developerSession: 'dev-1'
        }),
        task({
          id: 'fresh-done',
          title: 'Fresh',
          status: 'done',
          updatedAt: now - day,
          developerSession: 'dev-2'
        }),
        task({
          id: 'old-open',
          title: 'Open',
          status: 'in-progress',
          updatedAt: now - 10 * day,
          developerSession: 'dev-3'
        }),
        task({ id: 'no-session', title: 'Bare', status: 'cancelled', updatedAt: now - 10 * day })
      ],
      now
    )
    expect(due.map((item) => item.id)).toEqual(['old-done'])
  })

  it('includes tasks just merged into main/master even before the TTL', () => {
    const due = officeTasksDueForLifecycleCleanup(
      [
        task({
          id: 'merged',
          title: 'Merged',
          status: 'done',
          updatedAt: now,
          developerSession: 'dev-1'
        })
      ],
      now,
      new Set(['merged'])
    )
    expect(due.map((item) => item.id)).toEqual(['merged'])
  })
})

describe('D145 nextAutoStartBacklogTask', () => {
  it('returns undefined when auto-start is off or the board still has open work', () => {
    const backlog = task({ id: 'b-1', title: 'Backlog', status: 'backlog', createdAt: 10 })
    expect(nextAutoStartBacklogTask([backlog], false)).toBeUndefined()
    expect(
      nextAutoStartBacklogTask(
        [backlog, task({ id: 'open', title: 'Open', status: 'planning', createdAt: 1 })],
        true
      )
    ).toBeUndefined()
  })

  it('picks priority high first, then oldest createdAt within a priority (FIFO)', () => {
    const tasks = [
      task({ id: 'none-new', title: 'n', status: 'backlog', createdAt: 60 }),
      task({ id: 'high-new', title: 'h', status: 'backlog', priority: 3, createdAt: 40 }),
      task({ id: 'high-old', title: 'h', status: 'backlog', priority: 3, createdAt: 20 }),
      task({ id: 'done', title: 'd', status: 'done', createdAt: 1 }),
      task({ id: 'normal', title: 'm', status: 'backlog', priority: 2, createdAt: 30 })
    ]
    expect(nextAutoStartBacklogTask(tasks, true)?.id).toBe('high-old')
  })

  it('returns undefined when the backlog is empty', () => {
    expect(nextAutoStartBacklogTask([task({ id: 'done', title: 'd', status: 'done' })], true)).toBeUndefined()
  })
})

describe('D123 idleOfficeSessionsToRemove', () => {
  const now = 100 * HOUR_MS
  const idleDev = officeSession({
    id: 'dev-1',
    name: 'Dev',
    officeRole: 'developer',
    createdAt: now - 5 * HOUR_MS
  })
  const doneTask = task({ id: 't-1', title: 'Done work', status: 'done', developerSession: 'dev-1' })

  const decide = (
    sessions: readonly Session[],
    tasks: readonly OfficeTask[],
    cleanableDeveloperIds: readonly string[] = [],
    activeOf: (id: string) => string | null | undefined = () => undefined
  ): readonly string[] => idleOfficeSessionsToRemove({ sessions, tasks, cleanableDeveloperIds, activeOf, now })

  it('removes an idle, cleanable developer and uses the 4h window', () => {
    expect(OFFICE_IDLE_REMOVE_MS).toBe(4 * HOUR_MS)
    expect(decide([idleDev], [doneTask], ['dev-1'])).toEqual(['dev-1'])
  })

  it('keeps a developer with unfinished work and one that is not cleanable', () => {
    const open = task({ id: 't-1', title: 'Open work', status: 'in-progress', developerSession: 'dev-1' })
    expect(decide([idleDev], [open], [])).toEqual([])
    // Done but not landed worktree work is not cleanable either (the wiring passes cleanableDevelopers' list).
    expect(decide([idleDev], [doneTask], [])).toEqual([])
  })

  it('removes an idle developer that never got a task (cleanableDevelopers skips those)', () => {
    expect(decide([idleDev], [], [])).toEqual(['dev-1'])
  })

  it('keeps a developer idle only 3h59m', () => {
    const almost = officeSession({
      id: 'dev-1',
      name: 'Dev',
      officeRole: 'developer',
      createdAt: now - 10 * HOUR_MS,
      lastActiveAt: now - (4 * HOUR_MS - 60_000)
    })
    expect(decide([almost], [doneTask], ['dev-1'])).toEqual([])
  })

  it('keeps a working session, however old', () => {
    expect(decide([idleDev], [doneTask], ['dev-1'], () => 'working')).toEqual([])
  })

  it('keeps a Tester of an open task and removes one whose tasks are finished', () => {
    const tester = officeSession({
      id: 'tester-1',
      name: 'Tester · SHGHL-9',
      officeRole: 'tester',
      createdAt: now - 5 * HOUR_MS
    })
    const openTest = task({ id: 't-1', title: 'QA', status: 'in-progress', testerSession: 'tester-1' })
    expect(decide([tester], [openTest])).toEqual([])
    expect(decide([tester], [task({ id: 't-2', title: 'QA done', status: 'done', testerSession: 'tester-1' })])).toEqual([
      'tester-1'
    ])
  })

  it('removes an idle adviser only when no non-backlog task is open', () => {
    const pm = officeSession({ id: 'pm-1', name: 'Project Manager', officeRole: 'pm', createdAt: now - 5 * HOUR_MS })
    expect(decide([pm], [])).toEqual(['pm-1'])
    expect(decide([pm], [task({ id: 't-1', title: 'Later', status: 'backlog' })])).toEqual(['pm-1'])
    expect(decide([pm], [doneTask])).toEqual(['pm-1'])
    expect(decide([pm], [task({ id: 't-2', title: 'Open', status: 'review' })])).toEqual([])
  })

  it('never removes Jarvis or a session that is not an Office session', () => {
    const jarvis = officeSession({
      id: 'jarvis-1',
      name: 'Jarvis',
      role: 'jarvis',
      officeRole: 'pm',
      createdAt: now - 5 * HOUR_MS
    })
    const plain = officeSession({ id: 'plain-1', name: 'Normal', createdAt: now - 5 * HOUR_MS })
    expect(decide([jarvis, plain], [])).toEqual([])
  })
})
