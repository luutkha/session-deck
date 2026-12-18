import { describe, expect, it } from 'vitest'
import {
  DEFAULT_WORKFLOW,
  activeAdvisorRoles,
  applyWorkflowPreset,
  defaultOfficeSettingsFile,
  matchingPreset,
  routeByWorkflow
} from './officeWorkflow'
import { resolveTemplate } from './officeTemplates'
import type { OfficeCustomRole } from './officeTypes'

const qa: OfficeCustomRole = {
  id: 'custom-qa',
  title: 'QA Engineer',
  summary: 'Owns the test plan.',
  systemPrompt: 'You are QA.',
  hubFolder: 'qa',
  mayAsk: ['techlead']
}

describe('officeWorkflow', () => {
  it('lists the Tech Lead first, then enabled built-ins, then custom roles', () => {
    const settings = { ...defaultOfficeSettingsFile(), customRoles: [qa] }
    expect(activeAdvisorRoles(settings)).toEqual(['pm', 'techlead', 'ba', 'sa', 'dba', 'tester', 'custom-qa'])
    expect(activeAdvisorRoles({ ...settings, workflow: { ...DEFAULT_WORKFLOW, disabledRoles: ['ba', 'dba'] } })).toEqual([
      'pm',
      'techlead',
      'sa',
      'tester',
      'custom-qa'
    ])
  })

  it('D103: nobody is always consulted by default; presets switch advisers, intake, test gate and reviewer only', () => {
    expect(DEFAULT_WORKFLOW.intake).toEqual([])
    const custom = { ...DEFAULT_WORKFLOW, routing: [{ role: 'sa' as const, keywords: ['aws'] }] }
    const lean = applyWorkflowPreset(custom, 'lean')
    expect(lean).toMatchObject({ intake: [], testBeforeDone: false, disabledRoles: ['ba', 'sa', 'dba', 'tester'], reviewer: '' })
    expect(lean.routing).toEqual(custom.routing)
    expect(applyWorkflowPreset(custom, 'full')).toMatchObject({ intake: [], testBeforeDone: true, disabledRoles: [] })
    expect(matchingPreset(DEFAULT_WORKFLOW)).toBe('standard')
    expect(matchingPreset(lean)).toBe('lean')
    expect(matchingPreset({ ...DEFAULT_WORKFLOW, intake: ['sa'] })).toBeUndefined()
  })

  it('D103: the Tester is a built-in adviser with a job description', () => {
    const tester = resolveTemplate('tester', { hubRoot: '', questionHubPath: '', templates: {} })
    expect(tester.singleton).toBe(false)
    expect(tester.systemPrompt).toMatch(/run the relevant ones/)
    expect(tester.systemPrompt).toMatch(/never change product code/)
  })

  it('routes by the first matching rule of an active adviser', () => {
    const settings = {
      ...defaultOfficeSettingsFile(),
      customRoles: [qa],
      workflow: { ...DEFAULT_WORKFLOW, routing: [{ role: 'custom-qa' as const, keywords: ['test'] }, ...DEFAULT_WORKFLOW.routing] }
    }
    expect(routeByWorkflow('Which TEST framework?', settings)).toBe('custom-qa')
    expect(routeByWorkflow('Add an index to the users table', settings)).toBe('dba')
    expect(routeByWorkflow('What colour is the logo?', settings)).toBeUndefined()
    const noDba = { ...settings, workflow: { ...settings.workflow, disabledRoles: ['dba' as const] } }
    expect(routeByWorkflow('Add an index to the users table', noDba)).toBeUndefined()
  })

  it('D120: the defaults carry the flow fields and the machine-specific settings', () => {
    expect(DEFAULT_WORKFLOW).toMatchObject({
      autoFlow: true,
      landMode: 'merge',
      autoLand: false,
      maxParallelDevelopers: 0,
      autoStartBacklog: true
    })
    expect(defaultOfficeSettingsFile()).toMatchObject({
      repoCommands: {},
      jiraGuide: '',
      autoContinueAfterRestart: false
    })
    // A preset keeps the D120 flow choices: it only switches advisers, the test gate and the reviewer.
    const chosen = { ...DEFAULT_WORKFLOW, autoFlow: false, landMode: 'pr' as const, autoLand: true, maxParallelDevelopers: 3 }
    expect(applyWorkflowPreset(chosen, 'lean')).toMatchObject({
      autoFlow: false,
      landMode: 'pr',
      autoLand: true,
      maxParallelDevelopers: 3
    })
  })

  it('resolves a custom role from its definition, and a missing one to a generic adviser', () => {
    const config = { hubRoot: '', questionHubPath: '', templates: {}, customRoles: [qa] }
    expect(resolveTemplate('custom-qa', config)).toEqual({ role: 'custom-qa', singleton: true, ...{
      title: 'QA Engineer', summary: 'Owns the test plan.', systemPrompt: 'You are QA.', hubFolder: 'qa', mayAsk: ['techlead'],
      agent: 'claude', model: ''
    } })
    const generic = resolveTemplate('custom-security-review', config)
    expect(generic.title).toBe('security review')
    expect(generic.singleton).toBe(true)
    expect(generic.hubFolder).toBe('custom-security-review')
    expect(generic.mayAsk).toEqual(['techlead'])
  })
})
