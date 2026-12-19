// Office mode (D101): the fixtures the Office logic tests share. Not a suite: the file name keeps vitest
// off it, so it only holds the makers the split test files import.

import type {
  OfficeKnowledgeEntry,
  OfficeQuestion,
  OfficeSettingsFile,
  OfficeTaskView
} from '../../../shared/officeTypes'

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

function makeKnowledge(overrides: Partial<OfficeKnowledgeEntry> = {}): OfficeKnowledgeEntry {
  return { folder: 'C:\\work\\app', status: 'ready', startedAt: 1, ...overrides }
}

export { makeKnowledge, makeQuestion, makeSettings, makeTask, withReport }
