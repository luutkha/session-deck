// Office mode (D101): unit tests for the Office screen's pure logic.
import { describe, expect, it } from 'vitest'
import type {
  OfficeKnowledgeEntry,
  OfficeQuestion,
  OfficeRepoView,
  OfficeSettingsFile,
  OfficeTaskStatus,
  OfficeTaskView
} from '../../shared/officeTypes'
import {
  ADVISOR_TURNS_HINT_AT,
  METRIC_UNKNOWN,
  OFFICE_RISK_PATTERN_MAX,
  OFFICE_RISK_PATTERNS_MAX,
  PLAN_FEEDBACK_MAX,
  PRIORITY_LABELS,
  RELEASE_HOLD_CONFIRM,
  REVIEW_GATE_HINT,
  TASK_COLUMNS,
  TEST_REF_MAX,
  advisorTurnsHint,
  applyTemplate,
  badgeAction,
  childTasks,
  consultedLabel,
  continueConfirmText,
  costText,
  dayCapWarningText,
  detectTaskIntent,
  defaultRepoChoice,
  defaultRepoSelection,
  developerAgentBadgeLabel,
  developerSlotsText,
  formatAgo,
  formatCost,
  formatMinutes,
  formatPercent,
  formatTime,
  formatUsd,
  groupTasks,
  jiraImportTooLarge,
  knowledgeFor,
  landAllConfirmText,
  landAllGroups,
  landConfirmText,
  openQuestionCount,
  parseAcceptance,
  parseJiraTicketIds,
  parseRiskPatterns,
  pausedLabel,
  prBadge,
  prChecksLabel,
  priorityLabel,
  restartPausedCount,
  reportsList,
  riskPatternsProblem,
  splitQuestions,
  stateTone,
  taskBadges,
  taskCounts,
  taskMenuItems,
  taskMenuState,
  taskOwnerSession,
  taskRepoArgs,
  taskReposLabel,
  taskTimeline,
  toPriority,
  todayCostText,
  toggleRepoSelection,
  topLevelTasks,
  unreadReports,
  validateAcceptance,
  validateDeveloperName,
  validatePlanFeedback,
  validateSettingsForm,
  validateTaskForm,
  validateTestRef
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
    createdAt: 0,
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
    developer: { model: '', extraInstructions: '', agent: 'claude' },
    templates: {},
    customRoles: [],
    workflow: {
      intake: ['ba', 'sa', 'dba'],
      testBeforeDone: false,
      disabledRoles: [],
      routing: [],
      reviewer: '',
      approvePlan: false,
      reviewBeforeLand: false
    },
    repoIds: [],
    reportSound: true,
    remoteAnswers: { enabled: false, port: 47821 },
    budget: { perTaskUsd: 0, perDayUsd: 0 },
    cleanupDevelopers: true,
    workflowPrompt: '',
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
  it('lists the seven board columns with the backlog first', () => {
    expect(TASK_COLUMNS.map((column) => column.status)).toEqual([
      'backlog',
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
      'Backlog',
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
    expect(columns).toHaveLength(7)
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
    expect(withCancelled).toHaveLength(8)
    expect(withCancelled.at(-1)?.status).toBe('cancelled')
    expect(withCancelled.at(-1)?.label).toBe('Cancelled')
    expect(withCancelled.at(-1)?.tasks.map((task) => task.id)).toEqual(['gone'])
  })

  it('D145: sorts the backlog by priority (high first) then oldest createdAt (FIFO)', () => {
    const columns = groupTasks(
      [
        makeTask({ id: 'none-old', status: 'backlog', createdAt: 10, updatedAt: 10 }),
        makeTask({ id: 'low-new', status: 'backlog', priority: 1, createdAt: 50, updatedAt: 50 }),
        makeTask({ id: 'high-old', status: 'backlog', priority: 3, createdAt: 20, updatedAt: 20 }),
        makeTask({ id: 'normal', status: 'backlog', priority: 2, createdAt: 30, updatedAt: 30 }),
        makeTask({ id: 'high-new', status: 'backlog', priority: 3, createdAt: 40, updatedAt: 40 }),
        makeTask({ id: 'none-new', status: 'backlog', createdAt: 60, updatedAt: 60 })
      ],
      false
    )
    expect(columns[0]?.status).toBe('backlog')
    expect(columns[0]?.tasks.map((task) => task.id)).toEqual([
      'high-old',
      'high-new',
      'normal',
      'low-new',
      'none-old',
      'none-new'
    ])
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
      'backlog',
      'planning',
      'assigned',
      'in-progress',
      'pending-question',
      'review',
      'done',
      'cancelled'
    ]
    const counts = taskCounts(statuses.map((status, index) => makeTask({ id: `t-${String(index)}`, status })))
    expect(counts).toEqual({ active: 6, waitingForYou: 1, done: 1 })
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

describe('developerAgentBadgeLabel', () => {
  it('D107: badges a non-Claude agent with its label and leaves Claude plain', () => {
    expect(developerAgentBadgeLabel(undefined)).toBeNull()
    expect(developerAgentBadgeLabel('claude')).toBeNull()
    expect(developerAgentBadgeLabel('opencode')).toBe('OpenCode')
    expect(developerAgentBadgeLabel('cursor')).toBe('Cursor')
  })

  it('D108: adviser cards reuse the same label, so a Claude adviser shows no badge', () => {
    expect(developerAgentBadgeLabel('claude')).toBeNull()
    expect(developerAgentBadgeLabel('opencode')).toBe('OpenCode')
    expect(developerAgentBadgeLabel('cursor')).toBe('Cursor')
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

  it('D104: accepts a phone page port from 1024 to 65535 and rejects anything else', () => {
    expect(validateSettingsForm(makeSettings({ remoteAnswers: { enabled: true, port: 1024 } }))).toBeNull()
    expect(validateSettingsForm(makeSettings({ remoteAnswers: { enabled: true, port: 65535 } }))).toBeNull()
    expect(validateSettingsForm(makeSettings({ remoteAnswers: { enabled: true, port: 1023 } }))).not.toBeNull()
    expect(validateSettingsForm(makeSettings({ remoteAnswers: { enabled: true, port: 65536 } }))).not.toBeNull()
    expect(validateSettingsForm(makeSettings({ remoteAnswers: { enabled: true, port: 1.5 } }))).not.toBeNull()
  })

  it('D105: accepts both budgets from 0 to 10000 USD and rejects anything else', () => {
    expect(validateSettingsForm(makeSettings({ budget: { perTaskUsd: 0, perDayUsd: 0 } }))).toBeNull()
    expect(validateSettingsForm(makeSettings({ budget: { perTaskUsd: 2.5, perDayUsd: 10000 } }))).toBeNull()
    expect(
      validateSettingsForm(makeSettings({ budget: { perTaskUsd: 0, perDayUsd: 10000 } }))
    ).toBeNull()
    expect(
      validateSettingsForm(makeSettings({ budget: { perTaskUsd: -1, perDayUsd: 0 } }))
    ).toContain('budget per task')
    expect(
      validateSettingsForm(makeSettings({ budget: { perTaskUsd: 10001, perDayUsd: 0 } }))
    ).toContain('budget per task')
    expect(
      validateSettingsForm(makeSettings({ budget: { perTaskUsd: 0, perDayUsd: -0.01 } }))
    ).toContain('budget per day')
    expect(
      validateSettingsForm(makeSettings({ budget: { perTaskUsd: 0, perDayUsd: Number.NaN } }))
    ).toContain('budget per day')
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

describe('D119: validateTestRef', () => {
  it('accepts an empty ref (the repo current branch) and a normal branch or commit', () => {
    expect(validateTestRef('')).toBeNull()
    expect(validateTestRef('   ')).toBeNull()
    expect(validateTestRef('feature/login')).toBeNull()
    expect(validateTestRef('a1b2c3d')).toBeNull()
    expect(validateTestRef(`  feature/login  `)).toBeNull()
  })

  it('rejects a ref with a space inside', () => {
    expect(validateTestRef('feature login')).not.toBeNull()
    expect(validateTestRef('feature/login\nmore')).not.toBeNull()
  })

  it('accepts 200 characters and rejects 201', () => {
    expect(validateTestRef('a'.repeat(TEST_REF_MAX))).toBeNull()
    expect(validateTestRef('a'.repeat(TEST_REF_MAX + 1))).not.toBeNull()
  })
})

describe('D119: advisorTurnsHint', () => {
  it('stays quiet below the threshold and without a turn count', () => {
    expect(advisorTurnsHint(undefined)).toBeNull()
    expect(advisorTurnsHint(ADVISOR_TURNS_HINT_AT - 1)).toBeNull()
    expect(advisorTurnsHint(Number.NaN)).toBeNull()
  })

  it('suggests starting fresh from 40 turns on', () => {
    expect(advisorTurnsHint(ADVISOR_TURNS_HINT_AT)).toBe(
      'Long conversation (40 turns): start fresh to save tokens'
    )
    expect(advisorTurnsHint(97)).toBe('Long conversation (97 turns): start fresh to save tokens')
  })
})

describe('detectTaskIntent', () => {
  it('detects testing intent from common QA keywords', () => {
    const detected = detectTaskIntent('Please retest signup', 'Run qa regression for SHGHL-1 before release.')
    expect(detected.intent).toBe('test')
    expect(detected.confidence).toBe('high')
  })

  it('defaults to build when test keywords are absent', () => {
    const detected = detectTaskIntent('Build campaign settings page', 'Add filters and persist form values.')
    expect(detected.intent).toBe('build')
    expect(detected.confidence).toBe('low')
  })

  it('D120: a lone test, qa or verify word is only a low-confidence hint', () => {
    for (const text of ['Add a test for the form', 'Check qa notes', 'Verify the layout']) {
      const detected = detectTaskIntent(text, '')
      expect(detected.intent).toBe('test')
      expect(detected.confidence).toBe('low')
    }
  })

  it('D120: a testing phrase is high confidence', () => {
    for (const text of [
      'Test only the login page',
      'Testing only: signup',
      'QA only for this ticket',
      'Only test the checkout',
      'Just test the export',
      'Retest signup',
      'Run a regression test',
      'Verify ticket ABC-123',
      'Verify the fix'
    ]) {
      expect(detectTaskIntent(text, '').confidence).toBe('high')
    }
  })
})

describe('D120: acceptance criteria parsing', () => {
  it('trims, drops blank lines and keeps the order', () => {
    expect(parseAcceptance('  Login works  \n\n Errors show in red \r\n')).toEqual([
      'Login works',
      'Errors show in red'
    ])
  })

  it('accepts at most 20 criteria of 300 characters', () => {
    expect(validateAcceptance('')).toBeNull()
    expect(validateAcceptance(Array.from({ length: 20 }, (_, i) => `criterion ${String(i)}`).join('\n'))).toBeNull()
    expect(validateAcceptance(Array.from({ length: 21 }, (_, i) => `criterion ${String(i)}`).join('\n'))).toContain(
      '20 acceptance criteria'
    )
    expect(validateAcceptance('x'.repeat(301))).toContain('300 characters')
  })
})

describe('D120: Jira ticket parsing', () => {
  it('splits on commas, spaces and newlines and keeps valid unique ids', () => {
    const parsed = parseJiraTicketIds('ABC-1, ABC-2\nABC-1  XYZ-9')
    expect(parsed.ids).toEqual(['ABC-1', 'ABC-2', 'XYZ-9'])
    expect(parsed.invalid).toEqual([])
  })

  it('reports the bad tokens', () => {
    const parsed = parseJiraTicketIds('ABC-1 nope abc-2 ABC-0')
    expect(parsed.ids).toEqual(['ABC-1'])
    expect(parsed.invalid).toEqual(['nope', 'abc-2', 'ABC-0'])
  })

  it('flags more than 50 tickets', () => {
    expect(jiraImportTooLarge(50)).toBe(false)
    expect(jiraImportTooLarge(51)).toBe(true)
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
    expect(state).toEqual({
      canRetry: true,
      canNudge: true,
      canReroute: false,
      canCancel: true,
      hasReport: false,
      canViewChanges: false,
      canLand: false,
      canReopen: false,
      canReleaseHold: false,
      canContinue: false,
      canStart: false,
      canMarkReviewed: false,
      canOpenPr: false,
      canViewPr: false
    })
  })

  it('cannot retry without a last step', () => {
    expect(taskMenuState(makeTask({ status: 'assigned' })).canRetry).toBe(false)
  })

  it('disables retry and nudge while a question holds the task', () => {
    const state = taskMenuState(
      makeTask({ status: 'pending-question', lastStep: { label: 'Step', sessionId: 's-1', at: 1 } })
    )
    expect(state).toEqual({
      canRetry: false,
      canNudge: false,
      canReroute: false,
      canCancel: true,
      hasReport: false,
      canViewChanges: false,
      canLand: false,
      canReopen: false,
      canReleaseHold: true,
      canContinue: false,
      canStart: false,
      canMarkReviewed: false,
      canOpenPr: false,
      canViewPr: false
    })
  })

  it('disables every action on done and cancelled tasks', () => {
    for (const status of ['done', 'cancelled'] as const) {
      const state = taskMenuState(
        makeTask({ status, lastStep: { label: 'Step', sessionId: 's-1', at: 1 }, report: { summary: '', at: 1, read: true } })
      )
      expect(state).toEqual({
        canRetry: false,
        canNudge: false,
        canReroute: false,
        canCancel: false,
        hasReport: true,
        canViewChanges: false,
        canLand: false,
        canReopen: status === 'cancelled',
        canReleaseHold: false,
        canContinue: false,
        canStart: false,
        canMarkReviewed: false,
        canOpenPr: false,
        canViewPr: false
      })
    }
  })

  it('reports a report without a last step', () => {
    const state = taskMenuState(makeTask({ status: 'review', report: { summary: '', at: 1, read: false } }))
    expect(state.hasReport).toBe(true)
    expect(state.canRetry).toBe(false)
    expect(state.canCancel).toBe(true)
  })

  it('D104: enables landing only for finished work with a worktree that was not merged yet', () => {
    expect(taskMenuState(makeTask({ status: 'review', worktreeId: 'wt-1' })).canLand).toBe(true)
    expect(taskMenuState(makeTask({ status: 'done', worktreeId: 'wt-1' })).canLand).toBe(true)
    expect(taskMenuState(makeTask({ status: 'in-progress', worktreeId: 'wt-1' })).canLand).toBe(false)
    expect(taskMenuState(makeTask({ status: 'review' })).canLand).toBe(false)
    expect(
      taskMenuState(
        makeTask({ status: 'review', worktreeId: 'wt-1', landed: { at: 1, message: 'Merged.' } })
      ).canLand
    ).toBe(false)
  })

  it('D104: View changes only needs a worktree; Reopen and Release hold follow the status', () => {
    expect(taskMenuState(makeTask({ status: 'planning', worktreeId: 'wt-1' })).canViewChanges).toBe(true)
    expect(taskMenuState(makeTask({ status: 'planning' })).canViewChanges).toBe(false)
    expect(taskMenuState(makeTask({ status: 'cancelled' })).canReopen).toBe(true)
    expect(taskMenuState(makeTask({ status: 'done' })).canReopen).toBe(false)
    expect(taskMenuState(makeTask({ status: 'pending-question' })).canReleaseHold).toBe(true)
    expect(taskMenuState(makeTask({ status: 'review' })).canReleaseHold).toBe(false)
  })

  it('D105: a paused task can continue, a backlog task can start', () => {
    expect(taskMenuState(makeTask({ status: 'in-progress', paused: { reason: 'quota', at: 1 } })).canContinue).toBe(
      true
    )
    expect(taskMenuState(makeTask({ status: 'backlog' })).canStart).toBe(true)
    expect(taskMenuState(makeTask({ status: 'planning' })).canStart).toBe(false)
    // Nothing runs on finished work, even if an old file kept a pause flag on it.
    for (const status of ['done', 'cancelled'] as const) {
      expect(taskMenuState(makeTask({ status, paused: { reason: 'restart', at: 1 } })).canContinue).toBe(false)
    }
  })

  it('D105: mark reviewed needs a worktree and no review yet', () => {
    expect(taskMenuState(makeTask({ status: 'review', worktreeId: 'wt-1' })).canMarkReviewed).toBe(true)
    expect(taskMenuState(makeTask({ status: 'review' })).canMarkReviewed).toBe(false)
    expect(
      taskMenuState(makeTask({ status: 'review', worktreeId: 'wt-1', reviewed: { at: 1 } })).canMarkReviewed
    ).toBe(false)
  })

  it('D105: the review gate holds Merge into base back until the changes are reviewed', () => {
    const unreviewed = makeTask({ status: 'review', worktreeId: 'wt-1' })
    expect(taskMenuState(unreviewed, { reviewBeforeLand: true }).canLand).toBe(false)
    expect(taskMenuState(unreviewed, { reviewBeforeLand: false }).canLand).toBe(true)
    expect(
      taskMenuState(
        makeTask({ status: 'review', worktreeId: 'wt-1', reviewed: { at: 1 } }),
        { reviewBeforeLand: true }
      ).canLand
    ).toBe(true)
  })
})

describe('taskMenuItems', () => {
  it('builds the base menu with retry, nudge, reroute, open, details, changes, land, reviewed, template and cancel', () => {
    const items = taskMenuItems(makeTask({ status: 'planning' }), 'lead')
    expect(items.map((item) => item.id)).toEqual([
      'retry',
      'nudge',
      'reroute',
      'open',
      'details',
      'changes',
      'land',
      'reviewed',
      'template',
      'cancel'
    ])
    expect(items.find((item) => item.id === 'open')?.enabled).toBe(true)
    expect(items.find((item) => item.id === 'reroute')?.enabled).toBe(false)
    expect(items.find((item) => item.id === 'reviewed')?.enabled).toBe(false)
    expect(items.find((item) => item.id === 'cancel')?.destructive).toBe(true)
  })

  it('enables reroute only when the task is stuck', () => {
    const stuck = taskMenuItems(
      makeTask({ status: 'planning', stuck: { role: 'sa', message: 'timed out', at: 1, count: 2 } }),
      'lead'
    )
    expect(stuck.find((item) => item.id === 'reroute')?.enabled).toBe(true)
  })

  it('disables open when the office has no owner session', () => {
    const items = taskMenuItems(makeTask({ status: 'planning' }), undefined)
    expect(items.find((item) => item.id === 'open')?.enabled).toBe(false)
  })

  it('adds View report, Merge into base, Reopen and Release hold only when they apply', () => {
    const task = makeTask({
      status: 'cancelled',
      report: { summary: 'Done', at: 1, read: false },
      worktreeId: 'wt-1',
      landed: { at: 2, message: 'Merged.' }
    })
    const ids = taskMenuItems(task, 'lead').map((item) => item.id)
    expect(ids).toContain('report')
    expect(ids).toContain('changes')
    expect(ids).toContain('land')
    expect(ids).toContain('reopen')
    expect(ids).not.toContain('release')
  })

  it('keeps Merge into base visible but disabled on work that cannot land', () => {
    const items = taskMenuItems(makeTask({ status: 'in-progress', worktreeId: 'wt-1' }), 'lead')
    expect(items.find((item) => item.id === 'land')?.enabled).toBe(false)
  })

  it('adds Release hold on a task on hold', () => {
    const items = taskMenuItems(makeTask({ status: 'pending-question' }), 'lead')
    expect(items.find((item) => item.id === 'release')).toMatchObject({ label: 'Release hold', enabled: true })
  })

  it('labels Retry with the last step', () => {
    const items = taskMenuItems(
      makeTask({ status: 'in-progress', lastStep: { label: 'Assignment to Ada', sessionId: 's-1', at: 1 } }),
      'lead'
    )
    expect(items.find((item) => item.id === 'retry')?.label).toBe('Retry: Assignment to Ada')
  })

  it('D105: adds Continue only while paused and Start only in the backlog', () => {
    const paused = taskMenuItems(
      makeTask({ status: 'in-progress', paused: { reason: 'budget', at: 1 } }),
      'lead'
    )
    expect(paused.find((item) => item.id === 'continue')).toMatchObject({ label: 'Continue', enabled: true })
    expect(paused.some((item) => item.id === 'start')).toBe(false)

    const backlog = taskMenuItems(makeTask({ status: 'backlog' }), 'lead')
    expect(backlog.find((item) => item.id === 'start')).toMatchObject({ label: 'Start task', enabled: true })
    expect(backlog.some((item) => item.id === 'continue')).toBe(false)

    expect(taskMenuItems(makeTask({ status: 'planning' }), 'lead').some((item) => item.id === 'continue')).toBe(
      false
    )
  })

  it('D105: offers Mark changes reviewed once a worktree exists and the review is missing', () => {
    const unreviewed = taskMenuItems(makeTask({ status: 'review', worktreeId: 'wt-1' }), 'lead')
    expect(unreviewed.find((item) => item.id === 'reviewed')).toMatchObject({
      label: 'Mark changes reviewed',
      enabled: true
    })
    const reviewed = taskMenuItems(
      makeTask({ status: 'review', worktreeId: 'wt-1', reviewed: { at: 1 } }),
      'lead'
    )
    expect(reviewed.find((item) => item.id === 'reviewed')).toMatchObject({ enabled: false })
    expect(taskMenuItems(makeTask({ status: 'planning' }), 'lead').find((item) => item.id === 'reviewed'))
      .toMatchObject({ enabled: false })
  })

  it('D105: disables Merge into base behind the review gate with its hint', () => {
    const task = makeTask({ status: 'review', worktreeId: 'wt-1' })
    const gated = taskMenuItems(task, 'lead', { reviewBeforeLand: true })
    expect(gated.find((item) => item.id === 'land')).toMatchObject({
      enabled: false,
      hint: REVIEW_GATE_HINT
    })
    expect(gated.find((item) => item.id === 'land')?.hint).toBe('Mark the changes reviewed first')
    const free = taskMenuItems(task, 'lead', { reviewBeforeLand: false })
    expect(free.find((item) => item.id === 'land')).toMatchObject({ enabled: true })
    expect(free.find((item) => item.id === 'land')?.hint).toBeUndefined()
  })

  it('D105: always offers Save as template', () => {
    expect(
      taskMenuItems(makeTask({ status: 'done' }), 'lead').find((item) => item.id === 'template')
    ).toMatchObject({ label: 'Save as template', enabled: true })
  })
})

describe('landConfirmText', () => {
  const task = makeTask({ id: 'land-me', title: 'Add dark mode' })

  it('D104: the release confirm says the questions are withdrawn', () => {
    expect(RELEASE_HOLD_CONFIRM).toContain('withdrawn')
    expect(RELEASE_HOLD_CONFIRM).toContain('Tech Lead decides')
  })

  it('names the task and what landing does', () => {
    const text = landConfirmText(task, false)
    expect(text).toContain('"Add dark mode"')
    expect(text).toContain('base branch')
  })

  it('mentions a failing test only while the gate is on', () => {
    const failing = makeTask({ id: 'f', test: { verdict: 'fail', summary: 'Two tests fail.', at: 1 } })
    expect(landConfirmText(failing, false)).not.toContain('test gate')
    expect(landConfirmText(failing, true)).toContain('test gate')
    const passing = makeTask({ id: 'p', test: { verdict: 'pass', summary: 'All good.', at: 1 } })
    expect(landConfirmText(passing, true)).not.toContain('test gate')
    expect(landConfirmText(makeTask({ id: 'none' }), true)).toContain('test gate')
  })
})

describe('continueConfirmText', () => {
  const task = makeTask({ id: 'resume-me', title: 'Add dark mode' })

  it('names the task and says the last step is sent again', () => {
    const text = continueConfirmText({ ...task, paused: { reason: 'restart', at: 1 } })
    expect(text).toContain('"Add dark mode"')
    expect(text).toContain('last step is sent again')
    expect(text).not.toContain('budget')
  })

  it('D105: a budget pause says Continue raises the budget', () => {
    const text = continueConfirmText({ ...task, paused: { reason: 'budget', at: 1 } })
    expect(text).toContain("Continue raises this task's budget by one more per-task budget.")
  })
})

describe('taskBadges', () => {
  it('has no badge for a plain task', () => {
    expect(taskBadges(makeTask())).toEqual([])
  })

  it('shows the block count, the waiting plan, the landing and the cost in order', () => {
    const badges = taskBadges(
      makeTask({
        blockedBy: ['a', 'b'],
        plan: { text: 'Do it', at: 1, status: 'waiting' },
        landed: { at: 2, message: 'Merged.' },
        costUsd: 1.234
      })
    )
    expect(badges.map((badge) => badge.id)).toEqual(['blocked', 'plan', 'landed', 'cost'])
    expect(badges.find((badge) => badge.id === 'blocked')?.label).toBe('Blocked by 2')
    expect(badges.find((badge) => badge.id === 'plan')).toMatchObject({ label: 'Plan waiting', tone: 'amber' })
    expect(badges.find((badge) => badge.id === 'landed')).toMatchObject({ label: 'Landed', tone: 'done' })
    expect(badges.find((badge) => badge.id === 'cost')).toMatchObject({
      label: '$1.23',
      title: 'Developer turns on this task'
    })
  })

  it('keeps a zero cost (it is known) and skips an unusable one', () => {
    expect(taskBadges(makeTask({ costUsd: 0 })).map((badge) => badge.label)).toEqual(['$0.00'])
    expect(taskBadges(makeTask({ costUsd: Number.NaN }))).toEqual([])
  })

  it('marks the hold-without-questions badge as the release action', () => {
    const badges = taskBadges(makeTask({ holdWithoutQuestions: true }))
    expect(badges).toHaveLength(1)
    expect(badges[0]).toMatchObject({
      id: 'hold',
      label: 'No open questions: release the hold',
      actionable: true
    })
  })

  it('does not call an approved or changed plan "waiting"', () => {
    for (const status of ['approved', 'changes-requested'] as const) {
      expect(taskBadges(makeTask({ plan: { text: 'Plan', at: 1, status } }))).toEqual([])
    }
  })

  it('D105: names the pause reason', () => {
    expect(taskBadges(makeTask({ paused: { reason: 'restart', at: 1 } }))).toEqual([
      { id: 'paused', label: 'Paused: app restart', tone: 'amber' }
    ])
    expect(taskBadges(makeTask({ paused: { reason: 'quota', at: 1 } }))[0]?.label).toBe('Paused: quota limit')
    expect(taskBadges(makeTask({ paused: { reason: 'budget', at: 1 } }))[0]?.label).toBe('Paused: budget reached')
  })

  it('shows a stuck adviser badge with failure count and message', () => {
    const badges = taskBadges(makeTask({ stuck: { role: 'sa', message: 'timed out at 300 s', at: 1, count: 2 } }))
    expect(badges[0]).toMatchObject({
      id: 'stuck',
      label: 'Stuck: sa (2)',
      tone: 'amber',
      title: 'timed out at 300 s'
    })
  })

  it('says when the watchdog tries next, and "needs you" once it reached the person (D143)', () => {
    const at = new Date(2026, 11, 12, 14, 5).getTime()
    const next = taskBadges(makeTask({ stuck: { role: 'ba', message: 'No progress for 6m; nudged the owner', at: 1, count: 1 }, autoCheckAt: at }))
    expect(next[0]?.label).toBe('Stuck: ba (1) · next try 14:05')
    const left = taskBadges(makeTask({ stuck: { role: 'pm', message: 'No progress for 20m; left for the person', at: 1, count: 3 } }))
    expect(left[0]?.label).toBe('Stuck: needs you')
    expect(left[0]?.title).toContain('left for the person')
  })

  it('shows a Blocked badge from a BLOCKED: note when stuck is not set', () => {
    const badges = taskBadges(makeTask({ notes: ['Earlier note', 'BLOCKED: Nothing on staging.'] }))
    expect(badges[0]).toMatchObject({
      id: 'blocked-note',
      label: 'Blocked',
      tone: 'amber',
      title: 'BLOCKED: Nothing on staging.'
    })
  })

  it('does not duplicate Blocked when stuck is already set', () => {
    const badges = taskBadges(
      makeTask({
        notes: ['BLOCKED: Waiting on person.'],
        stuck: { role: 'tester', message: 'Waiting on person.', at: 1, count: 1 }
      })
    )
    expect(badges.map((badge) => badge.id)).toEqual(['stuck'])
  })

  it('shows the current owner after PM handoff', () => {
    expect(taskBadges(makeTask({ ownerRole: 'techlead' }))[0]).toMatchObject({
      id: 'owner',
      label: 'Owner: techlead',
      tone: 'muted'
    })
  })

  it('D105: shows a stale test, the review and the priority', () => {
    const badges = taskBadges(
      makeTask({ testStale: true, reviewed: { at: 1 }, priority: 2, costUsd: 0 })
    )
    expect(badges.map((badge) => badge.id)).toEqual(['stale', 'reviewed', 'priority', 'cost'])
    expect(badges.find((badge) => badge.id === 'stale')).toMatchObject({ label: 'Test again', tone: 'amber' })
    expect(badges.find((badge) => badge.id === 'reviewed')).toMatchObject({ label: 'Reviewed', tone: 'done' })
    expect(badges.find((badge) => badge.id === 'priority')).toMatchObject({ label: 'Normal', tone: 'muted' })
  })

  it('D105: gives a high priority an amber badge and hides priority 0', () => {
    expect(taskBadges(makeTask({ priority: 3 }))[0]).toMatchObject({ label: 'High', tone: 'amber' })
    expect(taskBadges(makeTask({ priority: 1 }))[0]).toMatchObject({ label: 'Low', tone: 'muted' })
    expect(taskBadges(makeTask({ priority: 0 }))).toEqual([])
  })

  it('D105: links the imported GitHub issue', () => {
    const badges = taskBadges(
      makeTask({ issue: { number: 42, url: 'https://github.com/acme/app/issues/42' } })
    )
    expect(badges).toEqual([
      {
        id: 'issue',
        label: '#42',
        tone: 'muted',
        title: 'https://github.com/acme/app/issues/42',
        href: 'https://github.com/acme/app/issues/42'
      }
    ])
  })

  it('D105: shows the cap beside the cost when the task has one', () => {
    expect(taskBadges(makeTask({ costUsd: 1.2, budgetCapUsd: 5 }))).toEqual([
      {
        id: 'cost',
        label: '$1.20 / $5.00',
        tone: 'muted',
        title: 'Developer turns on this task'
      }
    ])
    expect(taskBadges(makeTask({ costUsd: 1.2, budgetCapUsd: 0 }))[0]?.label).toBe('$1.20')
  })

  it('D119: shows the branch, tag or commit a test-only task tests', () => {
    expect(taskBadges(makeTask({ testRef: 'feature/login' }))).toEqual([
      {
        id: 'test-ref',
        label: 'Test: feature/login',
        tone: 'muted',
        title: 'Branch, tag or commit this task tests'
      }
    ])
    expect(taskBadges(makeTask({ testRef: '   ' }))).toEqual([])
  })

  it('D119: gives a done task that still needs a merge an amber, clickable badge', () => {
    const badges = taskBadges(makeTask({ status: 'done', needsMerge: true }))
    expect(badges).toHaveLength(1)
    expect(badges[0]).toEqual({
      id: 'needs-merge',
      label: 'Needs merge',
      tone: 'amber',
      title: 'The branch was not merged into its base yet',
      actionable: true
    })
    expect(taskBadges(makeTask({ status: 'done', needsMerge: false }))).toEqual([])
  })

  it('D119: maps an actionable badge to the action its click runs', () => {
    expect(badgeAction('needs-merge')).toBe('land')
    expect(badgeAction('hold')).toBe('release')
    expect(badgeAction('paused')).toBeNull()
    expect(badgeAction('landed')).toBeNull()
  })
})

describe('taskTimeline', () => {
  it('uses the events, oldest first', () => {
    const entries = taskTimeline(
      makeTask({
        events: [
          { at: 30, text: 'Done' },
          { at: 10, text: 'Created' },
          { at: 20, text: 'Assigned to Ada' }
        ]
      })
    )
    expect(entries).toEqual([
      { at: 10, text: 'Created' },
      { at: 20, text: 'Assigned to Ada' },
      { at: 30, text: 'Done' }
    ])
  })

  it('falls back to the notes, oldest first as stored, when there are no events', () => {
    expect(taskTimeline(makeTask({ notes: ['One', 'Two'] }))).toEqual([
      { at: null, text: 'One' },
      { at: null, text: 'Two' }
    ])
    expect(taskTimeline(makeTask({ notes: [], events: [] }))).toEqual([])
  })
})

describe('formatTime, formatCost and defaultRepoChoice', () => {
  it('formats a local time and blanks an unusable one', () => {
    expect(formatTime(Date.UTC(2026, 10, 29, 12, 5))).toMatch(/\d{1,2}:\d{2}/)
    expect(formatTime(Number.NaN)).toBe('')
  })

  it('formats money with two decimals', () => {
    expect(formatCost(0)).toBe('$0.00')
    expect(formatCost(1.2)).toBe('$1.20')
    expect(formatCost(12.345)).toBe('$12.35')
  })

  it('D105: adds the cap to the cost only when there is one', () => {
    expect(costText(1.2, 5)).toBe('$1.20 / $5.00')
    expect(costText(1.2, undefined)).toBe('$1.20')
    expect(costText(1.2, 0)).toBe('$1.20')
    expect(costText(0, Number.NaN)).toBe('$0.00')
  })

  it('D105: the header line shows the day cap only when one is set', () => {
    expect(todayCostText(3.5, 0)).toBe('Today $3.50')
    expect(todayCostText(3.5, 20)).toBe('Today $3.50 / $20.00')
  })

  it('starts with the first repository when there is at least one', () => {
    expect(defaultRepoChoice([])).toBeNull()
    expect(defaultRepoChoice([{ id: 'r1', name: 'One', path: 'C:\\one' }])).toBe('r1')
    expect(
      defaultRepoChoice([
        { id: 'r1', name: 'One', path: 'C:\\one' },
        { id: 'r2', name: 'Two', path: 'C:\\two' }
      ])
    ).toBe('r1')
  })
})

describe('D105: priority helpers and templates', () => {
  it('labels 1..3 and hides 0', () => {
    expect(PRIORITY_LABELS[3]).toBe('High')
    expect(priorityLabel(undefined)).toBeNull()
    expect(priorityLabel(0)).toBeNull()
    expect(priorityLabel(1)).toBe('Low')
    expect(priorityLabel(2)).toBe('Normal')
    expect(priorityLabel(3)).toBe('High')
  })

  it('reads a select value as a priority without trusting the text', () => {
    expect(toPriority('0')).toBe(0)
    expect(toPriority('1')).toBe(1)
    expect(toPriority('2')).toBe(2)
    expect(toPriority('3')).toBe(3)
    expect(toPriority('7')).toBe(0)
    expect(toPriority('high')).toBe(0)
  })

  it('uses the stored pause reason for the badge', () => {
    expect(pausedLabel({ reason: 'restart', at: 1 })).toBe('Paused: app restart')
    expect(pausedLabel({ reason: 'quota', at: 1 })).toBe('Paused: quota limit')
    expect(pausedLabel({ reason: 'budget', at: 1 })).toBe('Paused: budget reached')
  })

  it('fills the form from a template', () => {
    expect(
      applyTemplate(
        {
          id: 't-1',
          title: 'Add dark mode',
          description: 'Toggle the theme.',
          repoId: 'r1',
          priority: 3
        },
        ['r1', 'r2']
      )
    ).toEqual({ title: 'Add dark mode', description: 'Toggle the theme.', repoId: 'r1', priority: 3 })
  })

  it('drops a template repo that is gone and defaults the priority to none', () => {
    expect(
      applyTemplate({ id: 't-2', title: 'Old', description: '', repoId: 'missing' }, ['r1'])
    ).toEqual({ title: 'Old', description: '', repoId: null, priority: 0 })
  })
})

describe('validatePlanFeedback', () => {
  it('accepts a normal request', () => {
    expect(validatePlanFeedback('Split the migration into two steps.')).toBeNull()
  })

  it('rejects empty and whitespace-only feedback', () => {
    expect(validatePlanFeedback('')).not.toBeNull()
    expect(validatePlanFeedback('   ')).not.toBeNull()
  })

  it('accepts 4000 characters and rejects 4001', () => {
    expect(PLAN_FEEDBACK_MAX).toBe(4000)
    expect(validatePlanFeedback('a'.repeat(4000))).toBeNull()
    expect(validatePlanFeedback('a'.repeat(4001))).not.toBeNull()
  })

  it('measures the trimmed value', () => {
    expect(validatePlanFeedback(`  ${'a'.repeat(4000)}  `)).toBeNull()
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

describe('repo multi-select (D106)', () => {
  const repos: readonly OfficeRepoView[] = [
    { id: 'app', name: 'App', path: 'C:\app' },
    { id: 'site', name: 'Site', path: 'C:\site' },
    { id: 'docs', name: 'Docs', path: 'C:\docs' }
  ]

  it('starts with the first office repo checked, as before', () => {
    expect(defaultRepoSelection(repos)).toEqual(['app'])
    expect(defaultRepoSelection([])).toEqual([])
  })

  it('checks on and off, keeping the order of the others', () => {
    expect(toggleRepoSelection([], 'site')).toEqual(['site'])
    expect(toggleRepoSelection(['app', 'site'], 'docs')).toEqual(['app', 'site', 'docs'])
    expect(toggleRepoSelection(['app', 'site'], 'app')).toEqual(['site'])
  })

  it('makes the first checked repo the primary and keeps the rest behind it', () => {
    expect(taskRepoArgs(['site', 'app'], repos)).toEqual({ repoId: 'site', repoIds: ['site', 'app'] })
    expect(taskRepoArgs(['app'], repos)).toEqual({ repoId: 'app', repoIds: ['app'] })
  })

  it('sends no repo when none is checked', () => {
    expect(taskRepoArgs([], repos)).toEqual({ repoId: null, repoIds: [] })
  })

  it('drops a repo that no longer exists and counts a repeated pick once', () => {
    expect(taskRepoArgs(['app', 'gone', 'app'], repos)).toEqual({ repoId: 'app', repoIds: ['app'] })
  })

  it('labels a multi-repo task with every repo name', () => {
    const task = makeTask({ repoId: 'app', repoIds: ['app', 'site'] })
    expect(taskReposLabel(task, { app: 'App', site: 'Site' })).toBe('Repos: App, Site')
  })

  it('shows no repo line for a task without repoIds, and an id when the name is unknown', () => {
    expect(taskReposLabel(makeTask(), {})).toBeNull()
    expect(taskReposLabel(makeTask({ repoIds: ['gone'] }), {})).toBe('Repos: gone')
  })
})

describe('D120: taskBadges for PR, queue, budget, review and acceptance', () => {
  it('shows the PR number, state and checks; failing checks are red and a merge is green', () => {
    const failing = prBadge({
      url: 'https://github.com/acme/app/pull/7',
      number: 7,
      state: 'open',
      checks: 'fail',
      failing: ['build', 'lint'],
      checkedAt: 1
    })
    expect(failing.label).toBe('PR #7 · open · checks failing')
    expect(failing.tone).toBe('danger')
    expect(failing.title).toContain('build, lint')

    expect(
      prBadge({ url: 'u', number: 8, state: 'merged', checks: 'pass', checkedAt: 1 }).tone
    ).toBe('done')
    expect(prChecksLabel('pending')).toBe('checks pending')
    expect(prChecksLabel('pass')).toBe('checks passing')
    expect(prChecksLabel('none')).toBeNull()
  })

  it('shows Queued, the 80% warning, a review verdict and the acceptance progress', () => {
    const task = makeTask({
      queuedDeveloper: { name: 'Ada', at: 1 },
      budgetWarn: true,
      review: { verdict: 'changes', summary: 'Needs work', at: 1, by: 'techlead' },
      test: {
        verdict: 'fail',
        summary: 'One failed',
        at: 1,
        criteria: [
          { index: 0, pass: true, note: '' },
          { index: 1, pass: false, note: 'Missing' },
          { index: 2, pass: true, note: '' },
          { index: 3, pass: false, note: 'Broken' }
        ]
      }
    })
    const badges = taskBadges(task)
    expect(badges.find((badge) => badge.id === 'queued')?.label).toBe('Queued')
    expect(badges.find((badge) => badge.id === 'budget-warn')).toMatchObject({
      label: '80% of budget',
      tone: 'amber'
    })
    expect(badges.find((badge) => badge.id === 'review-verdict')).toMatchObject({
      label: 'Changes requested',
      tone: 'amber'
    })
    expect(badges.find((badge) => badge.id === 'acceptance')?.label).toBe('2/4 criteria')
  })

  it('says Reviewed for an approving review', () => {
    const badge = taskBadges(
      makeTask({ review: { verdict: 'approve', summary: 'Looks good', at: 1, by: 'techlead' } })
    ).find((candidate) => candidate.id === 'review-verdict')
    expect(badge).toMatchObject({ label: 'Reviewed', tone: 'done' })
  })
})

describe('D120: task menu PR actions', () => {
  it('offers Open PR on a finished branch with no PR and no landing', () => {
    const task = makeTask({ status: 'done', worktreeId: 'wt-1' })
    expect(taskMenuItems(task, 'lead').find((item) => item.id === 'open-pr')).toMatchObject({
      label: 'Open PR',
      enabled: true
    })
  })

  it('offers View PR when a PR exists, and no Open PR then', () => {
    const task = makeTask({
      status: 'done',
      worktreeId: 'wt-1',
      pr: { url: 'u', number: 3, state: 'open', checks: 'none', checkedAt: 1 }
    })
    const items = taskMenuItems(task, 'lead')
    expect(items.find((item) => item.id === 'view-pr')?.enabled).toBe(true)
    expect(items.some((item) => item.id === 'open-pr')).toBe(false)
  })

  it('offers neither on an unfinished task or a landed one', () => {
    expect(taskMenuItems(makeTask({ status: 'in-progress', worktreeId: 'wt-1' }), 'lead').some((item) => item.id === 'open-pr')).toBe(false)
    expect(
      taskMenuItems(
        makeTask({ status: 'done', worktreeId: 'wt-1', landed: { at: 1, message: 'Merged.' } }),
        'lead'
      ).some((item) => item.id === 'open-pr')
    ).toBe(false)
  })
})

describe('D120: board header counts', () => {
  it('counts only live tasks paused by an app restart', () => {
    expect(
      restartPausedCount([
        makeTask({ status: 'in-progress', paused: { reason: 'restart', at: 1 } }),
        makeTask({ status: 'done', paused: { reason: 'restart', at: 1 } }),
        makeTask({ status: 'planning', paused: { reason: 'budget', at: 1 } }),
        makeTask({ status: 'assigned' })
      ])
    ).toBe(1)
  })

  it('groups needs-merge tasks by repo, named and alphabetically', () => {
    const groups = landAllGroups(
      [
        makeTask({ status: 'done', needsMerge: true, repoId: 'site' }),
        makeTask({ status: 'done', needsMerge: true, repoId: 'app' }),
        makeTask({ status: 'done', needsMerge: true, repoId: 'app' }),
        makeTask({ status: 'done', repoId: 'app' })
      ],
      { app: 'App', site: 'Site' }
    )
    expect(groups).toEqual([
      { repoId: 'app', name: 'App', count: 2 },
      { repoId: 'site', name: 'Site', count: 1 }
    ])
  })

  it('names the count and the land mode in the confirm', () => {
    expect(landAllConfirmText(2, 'merge')).toContain('2 tasks')
    expect(landAllConfirmText(2, 'merge')).toContain('merged into the base branch locally')
    expect(landAllConfirmText(1, 'pr')).toContain('1 task')
    expect(landAllConfirmText(1, 'pr')).toContain('pull requests')
  })

  it('shows developer slots only with a cap', () => {
    expect(developerSlotsText(undefined)).toBeNull()
    expect(developerSlotsText({ running: 1, max: 0, queued: 0 })).toBeNull()
    expect(developerSlotsText({ running: 2, max: 4, queued: 1 })).toBe('Developers 2/4 · 1 queued')
  })

  it('warns at 80% of the day cap and only with a cap', () => {
    expect(dayCapWarningText(9, undefined)).toBeNull()
    expect(dayCapWarningText(7.9, 10)).toBeNull()
    expect(dayCapWarningText(8, 10)).toContain('80% of today')
  })
})

describe('D122: metrics formatting', () => {
  it('shows a share as a whole percent, and an unknown one as a dash', () => {
    expect(formatPercent(0)).toBe('0%')
    expect(formatPercent(0.726)).toBe('73%')
    expect(formatPercent(1)).toBe('100%')
    expect(formatPercent(undefined)).toBe(METRIC_UNKNOWN)
    expect(formatPercent(Number.NaN)).toBe(METRIC_UNKNOWN)
  })

  it('shows minutes under an hour, then hours and minutes', () => {
    expect(formatMinutes(0)).toBe('<1 min')
    expect(formatMinutes(0.4)).toBe('<1 min')
    expect(formatMinutes(12.4)).toBe('12 min')
    expect(formatMinutes(59.6)).toBe('1 h')
    expect(formatMinutes(90)).toBe('1 h 30 min')
    expect(formatMinutes(120)).toBe('2 h')
  })

  it('blanks an absent or unusable length', () => {
    expect(formatMinutes(undefined)).toBe(METRIC_UNKNOWN)
    expect(formatMinutes(-1)).toBe(METRIC_UNKNOWN)
    expect(formatMinutes(Number.NaN)).toBe(METRIC_UNKNOWN)
  })

  it('shows USD with two decimals, and an absent cost as a dash', () => {
    expect(formatUsd(0)).toBe('$0.00')
    expect(formatUsd(1.206)).toBe('$1.21')
    expect(formatUsd(undefined)).toBe(METRIC_UNKNOWN)
    expect(formatUsd(Number.NaN)).toBe(METRIC_UNKNOWN)
  })
})

describe('D122: extra risky paths', () => {
  it('reads one glob per line, trimmed, blanks dropped and duplicates collapsed', () => {
    expect(parseRiskPatterns('db/**\r\n\r\n  infra/**  \ndb/**\n')).toEqual(['db/**', 'infra/**'])
    expect(parseRiskPatterns('')).toEqual([])
  })

  it('accepts up to the limits and names the first one broken', () => {
    expect(riskPatternsProblem('a/**\nb/**')).toBeNull()
    const thirty = Array.from({ length: OFFICE_RISK_PATTERNS_MAX }, (_value, index) => `p${String(index)}/**`)
    expect(riskPatternsProblem(thirty.join('\n'))).toBeNull()
    expect(riskPatternsProblem([...thirty, 'one-too-many/**'].join('\n'))).toContain(
      `${String(OFFICE_RISK_PATTERNS_MAX)} extra paths`
    )
    expect(riskPatternsProblem('x'.repeat(OFFICE_RISK_PATTERN_MAX + 1))).toContain(
      `${String(OFFICE_RISK_PATTERN_MAX)} characters`
    )
  })
})
