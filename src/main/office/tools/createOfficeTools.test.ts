// The Office MCP tool lists (D101, D102, D103, D116, D119, D120, D121): which role gets which tool.

import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_OFFICE_TEMPLATES } from '../../../shared/officeTemplates'
import type { OfficeRoleTemplate } from '../../../shared/officeTypes'
import { setAskWaitMs } from '../officeTools'
import { names } from './testHelpers'

afterEach(() => {
  setAskWaitMs()
})

describe('createOfficeTools tool lists', () => {
  it('gives a developer only ask, list_tasks, report and get_task', () => {
    expect(names('developer')).toEqual(['office_ask', 'office_get_task', 'office_list_tasks', 'office_report'].sort())
  })

  it('gives the Tech Lead all of its tools', () => {
    expect(names('techlead')).toEqual(
      [
        'office_ask',
        'office_assign',
        'office_assign_developer',
        'office_create_developer',
        'office_create_task',
        'office_get_task',
        'office_list_developers',
        'office_list_questions',
        'office_list_repos',
        'office_list_tasks',
        'office_raise_question',
        'office_request_test',
        'office_resume_task',
        'office_set_task_status',
        'office_submit_plan'
      ].sort()
    )
  })

  it('gives the Tester ask, list_tasks, report, test_report, get_task and Question hub tools', () => {
    expect(names('tester')).toEqual(
      [
        'office_ask',
        'office_get_task',
        'office_list_questions',
        'office_list_tasks',
        'office_raise_question',
        'office_report',
        'office_resume_task',
        'office_test_report'
      ].sort()
    )
  })

  it('D116: gives BA ask, list_tasks, report, get_task and Question hub tools', () => {
    expect(names('ba')).toEqual(
      [
        'office_ask',
        'office_get_task',
        'office_list_questions',
        'office_list_tasks',
        'office_raise_question',
        'office_report',
        'office_resume_task'
      ].sort()
    )
  })

  it('gives sa and dba ask, list_tasks, report and get_task', () => {
    for (const role of ['sa', 'dba'] as const) {
      expect(names(role)).toEqual(['office_ask', 'office_get_task', 'office_list_tasks', 'office_report'])
    }
  })

  it('gives PM ask, list_tasks, handoff, nudge, raise_question, set_task_status and get_task', () => {
    expect(names('pm')).toEqual(
      [
        'office_ask',
        'office_get_task',
        'office_handoff',
        'office_list_tasks',
        'office_nudge',
        'office_raise_question',
        'office_set_task_status'
      ].sort()
    )
  })

  it('gives a custom adviser ask, list_tasks, report and get_task', () => {
    const po: OfficeRoleTemplate = {
      ...DEFAULT_OFFICE_TEMPLATES.ba,
      role: 'custom-po',
      title: 'Product Owner',
      hubFolder: 'po'
    }
    expect(names('custom-po', { templateOverrides: { 'custom-po': po } })).toEqual([
      'office_ask',
      'office_get_task',
      'office_list_tasks',
      'office_report'
    ])
  })

  it('D120: adds office_review_report only to the workflow reviewer', () => {
    expect(names('sa', { reviewer: 'sa' })).toContain('office_review_report')
    // Another adviser keeps its usual list; no reviewer means nobody gets the tool.
    expect(names('dba', { reviewer: 'sa' })).not.toContain('office_review_report')
    expect(names('sa')).not.toContain('office_review_report')
  })

  it('D121: lists office_review_report for every review role of the flow', () => {
    expect(names('dba', { reviewerRoles: ['sa', 'dba'] })).toContain('office_review_report')
    expect(names('sa', { reviewerRoles: ['sa', 'dba'] })).toContain('office_review_report')
    // A role outside the listed reviewers keeps its usual list.
    expect(names('ba', { reviewerRoles: ['sa', 'dba'] })).not.toContain('office_review_report')
  })
})
