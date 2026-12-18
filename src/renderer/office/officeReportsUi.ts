// D145: persisted UI state for the Office Reports card (collapsed panel, filters, release-notes read mark).
// localStorage only — no main process. Pure helpers stay unit-testable with an injected storage.

import type { OfficeTaskStatus } from '../../shared/officeTypes'
import {
  DEFAULT_REPORTS_FILTER,
  REPORT_AGE_DAYS,
  REPORT_FILTER_STATUSES,
  type ReportsFilter
} from './officeLogic'

export const REPORTS_UI_STORAGE_KEY = 'sessiondeck.office.reportsUi'

export interface OfficeReportsUiState {
  /** D145: full Reports/Metrics body is hidden until the person opens it. */
  readonly expanded: boolean
  readonly filter: ReportsFilter
  /** Epoch ms of the last time release notes were opened or marked read. */
  readonly releaseNotesReadAt: number
}

export const DEFAULT_REPORTS_UI: OfficeReportsUiState = {
  expanded: false,
  filter: DEFAULT_REPORTS_FILTER,
  releaseNotesReadAt: 0
}

export interface ReportsUiStorage {
  readonly getItem: (key: string) => string | null
  readonly setItem: (key: string, value: string) => void
}

function asStatusList(raw: unknown): readonly OfficeTaskStatus[] {
  if (!Array.isArray(raw)) return []
  const allowed = new Set<string>(REPORT_FILTER_STATUSES)
  return raw.filter((value): value is OfficeTaskStatus => typeof value === 'string' && allowed.has(value))
}

function asAgeDays(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_REPORTS_FILTER.maxAgeDays
  return REPORT_AGE_DAYS.includes(raw) ? raw : DEFAULT_REPORTS_FILTER.maxAgeDays
}

/** Reads the Reports UI state; a missing or broken value becomes the defaults. */
export function loadReportsUi(storage: ReportsUiStorage): OfficeReportsUiState {
  try {
    const raw = storage.getItem(REPORTS_UI_STORAGE_KEY)
    if (raw === null || raw.trim() === '') return DEFAULT_REPORTS_UI
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object') return DEFAULT_REPORTS_UI
    const record = parsed as Record<string, unknown>
    const filterRaw =
      record.filter !== null && typeof record.filter === 'object'
        ? (record.filter as Record<string, unknown>)
        : {}
    return {
      expanded: record.expanded === true,
      filter: {
        statuses: asStatusList(filterRaw.statuses),
        maxAgeDays: asAgeDays(filterRaw.maxAgeDays)
      },
      releaseNotesReadAt:
        typeof record.releaseNotesReadAt === 'number' && Number.isFinite(record.releaseNotesReadAt)
          ? Math.max(0, Math.floor(record.releaseNotesReadAt))
          : 0
    }
  } catch {
    return DEFAULT_REPORTS_UI
  }
}

export function saveReportsUi(storage: ReportsUiStorage, state: OfficeReportsUiState): void {
  storage.setItem(REPORTS_UI_STORAGE_KEY, JSON.stringify(state))
}

/** True when any filtered report is newer than the last time release notes were marked read. */
export function releaseNotesUnread(newestReportAt: number, readAt: number): boolean {
  return newestReportAt > 0 && newestReportAt > readAt
}

export function toggleStatusFilter(
  filter: ReportsFilter,
  status: OfficeTaskStatus
): ReportsFilter {
  const has = filter.statuses.includes(status)
  return {
    ...filter,
    statuses: has ? filter.statuses.filter((value) => value !== status) : [...filter.statuses, status]
  }
}
