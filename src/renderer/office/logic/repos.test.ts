// Office mode (D106): unit tests for the office repositories and the owning session.

import { describe, expect, it } from 'vitest'
import type { OfficeRepoView } from '../../../shared/officeTypes'
import {
  defaultRepoSelection,
  taskOwnerSession,
  taskRepoArgs,
  taskReposLabel,
  toggleRepoSelection
} from './repos'
import { makeTask } from './testHelpers'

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
