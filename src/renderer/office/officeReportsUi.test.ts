import { describe, expect, it } from 'vitest'
import {
  DEFAULT_REPORTS_UI,
  loadReportsUi,
  releaseNotesUnread,
  saveReportsUi,
  toggleStatusFilter,
  type ReportsUiStorage
} from './officeReportsUi'
import { filteredReportsList, type ReportsFilter } from './officeLogic'
import type { OfficeTaskView } from '../../shared/officeTypes'

function memoryStorage(seed: Record<string, string> = {}): ReportsUiStorage & { readonly data: Record<string, string> } {
  const data = { ...seed }
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value
    }
  }
}

function task(overrides: Partial<OfficeTaskView> & { readonly id: string; readonly reportAt: number }): OfficeTaskView {
  return {
    id: overrides.id,
    title: overrides.title ?? overrides.id,
    description: '',
    status: overrides.status ?? 'done',
    origin: 'user',
    updatedAt: overrides.reportAt,
    createdAt: overrides.reportAt,
    report: { summary: 'ok', at: overrides.reportAt, read: false },
    ...overrides
  } as OfficeTaskView
}

describe('officeReportsUi', () => {
  it('loads defaults when storage is empty or broken', () => {
    expect(loadReportsUi(memoryStorage())).toEqual(DEFAULT_REPORTS_UI)
    expect(loadReportsUi(memoryStorage({ 'sessiondeck.office.reportsUi': '{' }))).toEqual(DEFAULT_REPORTS_UI)
  })

  it('round-trips expanded, filter and releaseNotesReadAt', () => {
    const storage = memoryStorage()
    const state = {
      expanded: true,
      filter: { statuses: ['done', 'review'] as const, maxAgeDays: 7 },
      releaseNotesReadAt: 1_700_000_000_000
    }
    saveReportsUi(storage, state)
    expect(loadReportsUi(storage)).toEqual(state)
  })

  it('releaseNotesUnread is true only when a newer report exists', () => {
    expect(releaseNotesUnread(0, 0)).toBe(false)
    expect(releaseNotesUnread(100, 200)).toBe(false)
    expect(releaseNotesUnread(200, 100)).toBe(true)
  })

  it('toggleStatusFilter adds and removes a status', () => {
    const empty: ReportsFilter = { statuses: [], maxAgeDays: 30 }
    const withDone = toggleStatusFilter(empty, 'done')
    expect(withDone.statuses).toEqual(['done'])
    expect(toggleStatusFilter(withDone, 'done').statuses).toEqual([])
  })
})

describe('filteredReportsList (D145)', () => {
  const now = 1_000_000_000_000
  const day = 24 * 60 * 60 * 1000
  const tasks = [
    task({ id: 'new-done', status: 'done', reportAt: now - day }),
    task({ id: 'old-done', status: 'done', reportAt: now - 40 * day }),
    task({ id: 'new-review', status: 'review', reportAt: now - day })
  ]

  it('keeps every status when the status list is empty and cuts by age', () => {
    const ids = filteredReportsList(tasks, { statuses: [], maxAgeDays: 30 }, now).map((t) => t.id)
    expect(ids).toEqual(['new-done', 'new-review'])
  })

  it('filters by status and all-time age', () => {
    const ids = filteredReportsList(tasks, { statuses: ['done'], maxAgeDays: 0 }, now).map((t) => t.id)
    expect(ids).toEqual(['new-done', 'old-done'])
  })
})
