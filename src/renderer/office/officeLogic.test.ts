// Office mode (D101): unit tests for the Office screen's pure logic.
import { describe, expect, it } from 'vitest'
import type {
  OfficeKnowledgeEntry,
  OfficeQuestion,
  OfficeSettingsFile,
  OfficeTaskStatus,
  OfficeTaskView
} from '../../shared/officeTypes'
import {
  TASK_COLUMNS,
  childTasks,
  consultedLabel,
  formatAgo,
  groupTasks,
  knowledgeFor,
  openQuestionCount,
  reportsList,
  splitQuestions,
  stateTone,
  taskCounts,
  taskMenuState,
  taskOwnerSession,
  topLevelTasks,
  unreadReports,
  validateDeveloperName,
  validateSettingsForm,
  validateTaskForm
} from './officeLogic'

let taskCounter = 0

function makeTask(overrides: Partial<OfficeTaskView> = {}): OfficeTaskView {
  taskCounter += 1
  const id = overrides.id ?? `task-${String(taskCounter)}`
  return {
    id,
    title: `Task ${id}`,
    description: '',
    status: 'planning',
    origin: 'user',
    notes: [],
    updatedAt: 0,
    ...overrides
  }
}

function makeQuestion(overrides: Partial<OfficeQuestion> = {}): OfficeQuestion {
  return {
    id: 'q-1',
    task: 'Task 1',
    askedBy: 'developer',
    text: 'Which database?',
    context: '',
    status: 'open',
    createdAt: 1,
    ...overrides
  }
}

function makeSettings(overrides: Partial<OfficeSettingsFile> = {}): OfficeSettingsFile {
  return {
    hubRoot: '',
    questionHubPath: '',
    model: '',
    developer: { model: '', extraInstructions: '' },
    templates: {},
    customRoles: [],
    workflow: {
      intake: ['ba', 'sa', 'dba'],
      testBeforeDone: false,
      disabledRoles: [],
      routing: [],
      reviewer: ''
    },
    repoIds: [],
    reportSound: true,
    ...overrides
  }
}

function withReport(
  task: OfficeTaskView,
  at: number,
  read: boolean
): OfficeTaskView {
  return { ...task, report: { summary: `Report for ${task.id}`, at, read } }
}

describe('TASK_COLUMNS', () => {
  it('lists the six board columns in order', () => {
    expect(TASK_COLUMNS.map((column) => column.status)).toEqual([
      'planning',
      'assigned',
      'in-progress',
      'pending-question',
      'review',
      'done'
    ])
  })

  it('gives every column its label', () => {
    expect(TASK_COLUMNS.map((column) => column.label)).toEqual([
      'Planning',
      'Assigned',
      'In progress',
      'Waiting for you',
      'Review',
      'Done'
    ])
  })
})

describe('groupTasks', () => {
  it('keeps every column, even with no tasks', () => {
    const columns = groupTasks([], false)
    expect(columns).toHaveLength(6)
    expect(columns.every((column) => column.tasks.length === 0)).toBe(true)
  })

  it('buckets each task under its status', () => {
    const columns = groupTasks(
      [
        makeTask({ id: 'a', status: 'planning' }),
        makeTask({ id: 'b', status: 'done' }),
        makeTask({ id: 'c', status: 'done' })
      ],
      false
    )
    expect(columns.find((column) => column.status === 'planning')?.tasks.map((task) => task.id)).toEqual(['a'])
    expect(columns.find((column) => column.status === 'done')?.tasks.map((task) => task.id)).toEqual(['b', 'c'])
  })

  it('sorts each column newest first by updatedAt', () => {
    const columns = groupTasks(
      [
        makeTask({ id: 'old', status: 'review', updatedAt: 10 }),
        makeTask({ id: 'new', status: 'review', updatedAt: 30 }),
        makeTask({ id: 'mid', status: 'review', updatedAt: 20 })
      ],
      false
    )
    expect(columns.find((column) => column.status === 'review')?.tasks.map((task) => task.id)).toEqual([
      'new',
      'mid',
      'old'
    ])
  })

  it('breaks equal timestamps by id so the order is stable', () => {
    const columns = groupTasks(
      [
        makeTask({ id: 'b', status: 'assigned', updatedAt: 5 }),
        makeTask({ id: 'a', status: 'assigned', updatedAt: 5 })
      ],
      false
    )
    expect(columns.find((column) => column.status === 'assigned')?.tasks.map((task) => task.id)).toEqual(['a', 'b'])
  })

  it('hides cancelled tasks unless asked for them', () => {
    const tasks = [makeTask({ id: 'gone', status: 'cancelled' })]
    expect(groupTasks(tasks, false).some((column) => column.status === 'cancelled')).toBe(false)
    const withCancelled = groupTasks(tasks, true)
    expect(withCancelled).toHaveLength(7)
    expect(withCancelled.at(-1)?.status).toBe('cancelled')
    expect(withCancelled.at(-1)?.label).toBe('Cancelled')
    expect(withCancelled.at(-1)?.tasks.map((task) => task.id)).toEqual(['gone'])
  })

  it('never mutates the input array or its order', () => {
    const first = makeTask({ id: 'first', status: 'planning', updatedAt: 1 })
    const second = makeTask({ id: 'second', status: 'planning', updatedAt: 9 })
    const tasks = [first, second]
    groupTasks(tasks, true)
    expect(tasks).toEqual([first, second])
  })
})

describe('taskCounts', () => {
  it('counts active, waiting for you and done, ignoring cancelled', () => {
    const statuses: readonly OfficeTaskStatus[] = [
      'planning',
      'assigned',
      'in-progress',
      'pending-question',
      'review',
      'done',
      'cancelled'
    ]
    const counts = taskCounts(statuses.map((status, index) => makeTask({ id: `t-${String(index)}`, status })))
    expect(counts).toEqual({ active: 5, waitingForYou: 1, done: 1 })
  })

  it('is all zeroes for no tasks', () => {
    expect(taskCounts([])).toEqual({ active: 0, waitingForYou: 0, done: 0 })
  })
})

describe('openQuestionCount', () => {
  it('counts only open questions', () => {
    expect(
      openQuestionCount([
        makeQuestion({ id: 'a', status: 'open' }),
        makeQuestion({ id: 'b', status: 'answered', answer: 'Postgres' }),
        makeQuestion({ id: 'c', status: 'open' })
      ])
    ).toBe(2)
  })

  it('counts zero for an empty hub', () => {
    expect(openQuestionCount([])).toBe(0)
  })
})

describe('splitQuestions', () => {
  it('splits without reordering', () => {
    const questions = [
      makeQuestion({ id: 'open-1', status: 'open' }),
      makeQuestion({ id: 'answered-1', status: 'answered', answer: 'yes' }),
      makeQuestion({ id: 'open-2', status: 'open' })
    ]
    const split = splitQuestions(questions)
    expect(split.open.map((question) => question.id)).toEqual(['open-1', 'open-2'])
    expect(split.answered.map((question) => question.id)).toEqual(['answered-1'])
  })

  it('returns two empty lists for no questions', () => {
    expect(splitQuestions([])).toEqual({ open: [], answered: [] })
  })
})

describe('stateTone', () => {
  it('maps each state word to its tone', () => {
    expect(stateTone('working')).toBe('busy')
    expect(stateTone('needs input')).toBe('warn')
    expect(stateTone('idle')).toBe('ok')
    expect(stateTone('sleeping')).toBe('muted')
    expect(stateTone('closed')).toBe('muted')
    expect(stateTone('stopped')).toBe('muted')
  })

  it('ignores case and surrounding blanks', () => {
    expect(stateTone('  Working ')).toBe('busy')
    expect(stateTone('NEEDS INPUT')).toBe('warn')
  })

  it('treats an unknown word as muted', () => {
    expect(stateTone('starting')).toBe('muted')
    expect(stateTone('')).toBe('muted')
  })
})

describe('validateDeveloperName', () => {
  it('accepts a normal trimmed name', () => {
    expect(validateDeveloperName('Ada Lovelace')).toBeNull()
    expect(validateDeveloperName('  Ada  ')).toBeNull()
  })

  it('rejects empty and whitespace-only names', () => {
    expect(validateDeveloperName('')).not.toBeNull()
    expect(validateDeveloperName('   ')).not.toBeNull()
  })

  it('accepts 60 characters and rejects 61', () => {
    expect(validateDeveloperName('a'.repeat(60))).toBeNull()
    expect(validateDeveloperName('a'.repeat(61))).not.toBeNull()
  })

  it('measures the trimmed value', () => {
    expect(validateDeveloperName(`  ${'a'.repeat(60)}  `)).toBeNull()
  })
})

describe('validateSettingsForm', () => {
  it('accepts the empty defaults', () => {
    expect(validateSettingsForm(makeSettings())).toBeNull()
  })

  it('accepts plausible paths and a model id', () => {
    expect(
      validateSettingsForm(
        makeSettings({
          hubRoot: 'C:\\Users\\me\\office-hub',
          questionHubPath: 'C:\\Users\\me\\office\\questions.json',
          model: 'claude-sonnet-4-5[1m]'
        })
      )
    ).toBeNull()
  })

  it('rejects a hub root over 500 characters', () => {
    expect(validateSettingsForm(makeSettings({ hubRoot: 'a'.repeat(500) }))).toBeNull()
    expect(validateSettingsForm(makeSettings({ hubRoot: 'a'.repeat(501) }))).not.toBeNull()
  })

  it('rejects a question hub path over 500 characters', () => {
    expect(validateSettingsForm(makeSettings({ questionHubPath: 'b'.repeat(500) }))).toBeNull()
    expect(validateSettingsForm(makeSettings({ questionHubPath: 'b'.repeat(501) }))).not.toBeNull()
  })

  it('rejects a model over 80 characters', () => {
    expect(validateSettingsForm(makeSettings({ model: 'm'.repeat(80) }))).toBeNull()
    expect(validateSettingsForm(makeSettings({ model: 'm'.repeat(81) }))).not.toBeNull()
  })

  it('rejects model characters outside letters, digits and ._:[]-', () => {
    expect(validateSettingsForm(makeSettings({ model: 'claude sonnet' }))).not.toBeNull()
    expect(validateSettingsForm(makeSettings({ model: 'model/alias' }))).not.toBeNull()
    expect(validateSettingsForm(makeSettings({ model: 'model@1' }))).not.toBeNull()
  })

  it('validates the model trimmed', () => {
    expect(validateSettingsForm(makeSettings({ model: '  claude-opus-4-5  ' }))).toBeNull()
  })
})

describe('validateTaskForm', () => {
  it('accepts a normal title and description', () => {
    expect(validateTaskForm('Add dark mode', 'Toggle the theme in settings.')).toBeNull()
    expect(validateTaskForm('  Add dark mode  ', '  Details  ')).toBeNull()
  })

  it('rejects an empty or whitespace-only title first', () => {
    expect(validateTaskForm('', 'Details')).not.toBeNull()
    expect(validateTaskForm('   ', 'Details')).not.toBeNull()
  })

  it('rejects an empty or whitespace-only description', () => {
    expect(validateTaskForm('Add dark mode', '')).not.toBeNull()
    expect(validateTaskForm('Add dark mode', '   ')).not.toBeNull()
  })

  it('accepts a 120-char title and rejects 121', () => {
    expect(validateTaskForm('a'.repeat(120), 'Details')).toBeNull()
    expect(validateTaskForm('a'.repeat(121), 'Details')).not.toBeNull()
  })

  it('accepts an 8000-char description and rejects 8001', () => {
    expect(validateTaskForm('Add dark mode', 'd'.repeat(8000))).toBeNull()
    expect(validateTaskForm('Add dark mode', 'd'.repeat(8001))).not.toBeNull()
  })

  it('measures both fields trimmed', () => {
    expect(validateTaskForm(`  ${'a'.repeat(120)}  `, `  ${'d'.repeat(8000)}  `)).toBeNull()
  })
})

describe('formatAgo', () => {
  const now = 1_000_000_000

  it('reads a fresh or future timestamp as just now', () => {
    expect(formatAgo(now, now)).toBe('just now')
    expect(formatAgo(now, now - 59_000)).toBe('just now')
    expect(formatAgo(now, now + 5_000)).toBe('just now')
    expect(formatAgo(Number.NaN, now)).toBe('just now')
  })

  it('uses minutes under an hour', () => {
    expect(formatAgo(now, now - 60_000)).toBe('1 min ago')
    expect(formatAgo(now, now - 5 * 60_000)).toBe('5 min ago')
    expect(formatAgo(now, now - 59 * 60_000)).toBe('59 min ago')
  })

  it('uses hours under a day', () => {
    expect(formatAgo(now, now - 60 * 60_000)).toBe('1 h ago')
    expect(formatAgo(now, now - 2 * 60 * 60_000)).toBe('2 h ago')
    expect(formatAgo(now, now - 23 * 60 * 60_000)).toBe('23 h ago')
  })

  it('uses days from 24 hours on', () => {
    expect(formatAgo(now, now - 24 * 60 * 60_000)).toBe('1 d ago')
    expect(formatAgo(now, now - 3 * 24 * 60 * 60_000)).toBe('3 d ago')
  })
})

describe('taskMenuState', () => {
  it('offers retry, nudge and cancel while a step can still run', () => {
    const state = taskMenuState(
      makeTask({ status: 'in-progress', lastStep: { label: 'Assignment to Ada', sessionId: 's-1', at: 1 } })
    )
    expect(state).toEqual({ canRetry: true, canNudge: true, canCancel: true, hasReport: false })
  })

  it('cannot retry without a last step', () => {
    expect(taskMenuState(makeTask({ status: 'assigned' })).canRetry).toBe(false)
  })

  it('disables retry and nudge while a question holds the task', () => {
    const state = taskMenuState(
      makeTask({ status: 'pending-question', lastStep: { label: 'Step', sessionId: 's-1', at: 1 } })
    )
    expect(state).toEqual({ canRetry: false, canNudge: false, canCancel: true, hasReport: false })
  })

  it('disables every action on done and cancelled tasks', () => {
    for (const status of ['done', 'cancelled'] as const) {
      const state = taskMenuState(
        makeTask({ status, lastStep: { label: 'Step', sessionId: 's-1', at: 1 }, report: { summary: '', at: 1, read: true } })
      )
      expect(state).toEqual({ canRetry: false, canNudge: false, canCancel: false, hasReport: true })
    }
  })

  it('reports a report without a last step', () => {
    const state = taskMenuState(makeTask({ status: 'review', report: { summary: '', at: 1, read: false } }))
    expect(state.hasReport).toBe(true)
    expect(state.canRetry).toBe(false)
    expect(state.canCancel).toBe(true)
  })
})

describe('taskOwnerSession', () => {
  it('uses the developer while one owns the task', () => {
    expect(taskOwnerSession(makeTask({ status: 'assigned', developerSession: 'dev-1' }), 'lead')).toBe('dev-1')
    expect(taskOwnerSession(makeTask({ status: 'in-progress', developerSession: 'dev-1' }), 'lead')).toBe('dev-1')
    expect(taskOwnerSession(makeTask({ status: 'review', developerSession: 'dev-1' }), 'lead')).toBe('dev-1')
  })

  it('uses the Tech Lead before assignment, on hold and after the work', () => {
    for (const status of ['planning', 'pending-question', 'done', 'cancelled'] as const) {
      expect(taskOwnerSession(makeTask({ status, developerSession: 'dev-1' }), 'lead')).toBe('lead')
    }
  })

  it('is undefined when there is no Tech Lead session', () => {
    expect(taskOwnerSession(makeTask({ status: 'planning' }), undefined)).toBeUndefined()
  })
})

describe('reportsList and unreadReports', () => {
  it('lists every report newest first and ignores tasks without one', () => {
    const tasks = [
      withReport(makeTask({ id: 'old' }), 10, true),
      makeTask({ id: 'none' }),
      withReport(makeTask({ id: 'new' }), 30, false),
      withReport(makeTask({ id: 'mid' }), 20, true)
    ]
    expect(reportsList(tasks).map((task) => task.id)).toEqual(['new', 'mid', 'old'])
  })

  it('lists only unread reports of user tasks, newest first', () => {
    const tasks = [
      withReport(makeTask({ id: 'read', origin: 'user' }), 40, true),
      withReport(makeTask({ id: 'unread-old', origin: 'user' }), 10, false),
      withReport(makeTask({ id: 'sub', origin: 'techlead' }), 50, false),
      withReport(makeTask({ id: 'unread-new', origin: 'user' }), 30, false)
    ]
    expect(unreadReports(tasks).map((task) => task.id)).toEqual(['unread-new', 'unread-old'])
  })

  it('breaks equal report times by id', () => {
    const tasks = [
      withReport(makeTask({ id: 'b' }), 10, false),
      withReport(makeTask({ id: 'a' }), 10, false)
    ]
    expect(reportsList(tasks).map((task) => task.id)).toEqual(['a', 'b'])
  })

  it('never mutates the input array', () => {
    const first = withReport(makeTask({ id: 'first' }), 1, false)
    const second = withReport(makeTask({ id: 'second' }), 2, false)
    const tasks = [first, second]
    reportsList(tasks)
    expect(tasks).toEqual([first, second])
  })
})

describe('childTasks and topLevelTasks', () => {
  it('splits sub-tasks from the tasks the person submitted', () => {
    const tasks = [
      makeTask({ id: 'parent', origin: 'user' }),
      makeTask({ id: 'sub-1', origin: 'techlead', parentId: 'parent' }),
      makeTask({ id: 'sub-2', origin: 'techlead', parentId: 'parent' }),
      makeTask({ id: 'other', origin: 'user' })
    ]
    expect(childTasks(tasks, 'parent').map((task) => task.id)).toEqual(['sub-1', 'sub-2'])
    expect(childTasks(tasks, 'missing')).toEqual([])
    expect(topLevelTasks(tasks).map((task) => task.id)).toEqual(['parent', 'other'])
  })
})

function makeKnowledge(overrides: Partial<OfficeKnowledgeEntry> = {}): OfficeKnowledgeEntry {
  return { folder: 'C:\\work\\app', status: 'ready', startedAt: 1, ...overrides }
}

describe('knowledgeFor', () => {
  it('finds the build of a repo folder', () => {
    const entries = [makeKnowledge({ folder: 'C:\\work\\app' }), makeKnowledge({ folder: 'D:\\other' })]
    expect(knowledgeFor(entries, 'C:\\work\\app')?.folder).toBe('C:\\work\\app')
  })

  it('matches the way Windows compares folders: case and a trailing separator do not matter', () => {
    const entries = [makeKnowledge({ folder: 'C:\\Work\\App\\' })]
    expect(knowledgeFor(entries, 'c:\\work\\app')).toBe(entries[0])
    expect(knowledgeFor(entries, 'C:\\WORK\\APP\\\\')).toBe(entries[0])
  })

  it('is undefined when the folder was never built', () => {
    expect(knowledgeFor([makeKnowledge()], 'D:\\other')).toBeUndefined()
    expect(knowledgeFor([], 'C:\\work\\app')).toBeUndefined()
    expect(knowledgeFor([makeKnowledge({ folder: '  ' })], '   ')).toBeUndefined()
  })
})

describe('consultedLabel', () => {
  it('is null when nobody was asked, so the card stays small', () => {
    expect(consultedLabel(undefined)).toBeNull()
    expect(consultedLabel([])).toBeNull()
  })

  it('upper-cases the role ids when the office has no titles to pass', () => {
    expect(consultedLabel(['ba', 'sa'])).toBe('Asked: BA, SA')
    expect(consultedLabel(['tester'])).toBe('Asked: TESTER')
    expect(consultedLabel(['custom-ux'])).toBe('Asked: CUSTOM-UX')
  })

  it('prefers the titles passed in, and falls back per role', () => {
    expect(consultedLabel(['ba', 'custom-ux'], { ba: 'Business Analyst', 'custom-ux': 'UX Expert' })).toBe(
      'Asked: Business Analyst, UX Expert'
    )
    expect(consultedLabel(['ba', 'sa'], { ba: ' Business Analyst ' })).toBe('Asked: Business Analyst, SA')
    expect(consultedLabel(['ba'], { ba: '   ' })).toBe('Asked: BA')
  })
})
