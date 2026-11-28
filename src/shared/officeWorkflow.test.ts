import { describe, expect, it } from 'vitest'
import { DEFAULT_WORKFLOW, activeAdvisorRoles, defaultOfficeSettingsFile, routeByWorkflow } from './officeWorkflow'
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
    expect(activeAdvisorRoles(settings)).toEqual(['techlead', 'ba', 'sa', 'dba', 'custom-qa'])
    expect(activeAdvisorRoles({ ...settings, workflow: { ...DEFAULT_WORKFLOW, disabledRoles: ['ba', 'dba'] } })).toEqual([
      'techlead',
      'sa',
      'custom-qa'
    ])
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

  it('resolves a custom role from its definition, and a missing one to a generic adviser', () => {
    const config = { hubRoot: '', questionHubPath: '', templates: {}, customRoles: [qa] }
    expect(resolveTemplate('custom-qa', config)).toEqual({ role: 'custom-qa', singleton: true, ...{
      title: 'QA Engineer', summary: 'Owns the test plan.', systemPrompt: 'You are QA.', hubFolder: 'qa', mayAsk: ['techlead']
    } })
    const generic = resolveTemplate('custom-security-review', config)
    expect(generic.title).toBe('security review')
    expect(generic.singleton).toBe(true)
    expect(generic.hubFolder).toBe('custom-security-review')
    expect(generic.mayAsk).toEqual(['techlead'])
  })
})
