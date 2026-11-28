import { describe, expect, it } from 'vitest'
import {
  DEFAULT_OFFICE_TEMPLATES,
  HUB_PLACEHOLDER,
  hubFolderName,
  renderPrompt,
  resolveTemplate
} from './officeTemplates'
import { OFFICE_ROLES, type OfficeConfig, type OfficeRoleTemplate } from './officeTypes'

function configWith(templates: OfficeConfig['templates']): OfficeConfig {
  return { hubRoot: '', questionHubPath: '', templates }
}

describe('default office templates', () => {
  it('defines all five roles with their designed singleton flag and hub folder', () => {
    expect(Object.keys(DEFAULT_OFFICE_TEMPLATES).sort()).toEqual([...OFFICE_ROLES].sort())
    for (const role of OFFICE_ROLES) {
      const template = DEFAULT_OFFICE_TEMPLATES[role]
      expect(template.role, role).toBe(role)
      expect(template.hubFolder, role).toBe(role)
      expect(template.singleton, role).toBe(role !== 'developer')
      expect(template.title.length, role).toBeGreaterThan(0)
      expect(template.summary.length, role).toBeGreaterThan(0)
    }
    expect(DEFAULT_OFFICE_TEMPLATES.techlead.singleton).toBe(true)
    expect(DEFAULT_OFFICE_TEMPLATES.developer.singleton).toBe(false)
  })

  it('routes each role only to the designed ask targets', () => {
    expect(DEFAULT_OFFICE_TEMPLATES.developer.mayAsk).toEqual(['techlead'])
    expect(DEFAULT_OFFICE_TEMPLATES.techlead.mayAsk).toEqual(['sa', 'dba', 'ba'])
    expect(DEFAULT_OFFICE_TEMPLATES.ba.mayAsk).toEqual(['techlead'])
    expect(DEFAULT_OFFICE_TEMPLATES.sa.mayAsk).toEqual(['techlead'])
    expect(DEFAULT_OFFICE_TEMPLATES.dba.mayAsk).toEqual(['techlead'])
  })

  it('writes a real job description whose last paragraph is the knowledge hub', () => {
    for (const role of OFFICE_ROLES) {
      const prompt = DEFAULT_OFFICE_TEMPLATES[role].systemPrompt
      expect(prompt.startsWith('You are'), role).toBe(true)
      expect(prompt).toContain(HUB_PLACEHOLDER)
      expect(prompt.split('\n').length, role).toBeGreaterThanOrEqual(8)
      expect(prompt.split('\n').length, role).toBeLessThanOrEqual(20)
      const lastLine = prompt.split('\n').at(-1) ?? ''
      expect(lastLine, role).toMatch(/^Knowledge hub: /)
      expect(lastLine).toContain(HUB_PLACEHOLDER)
    }
  })
})

describe('resolveTemplate', () => {
  it('returns the default when the config has no override for the role', () => {
    expect(resolveTemplate('techlead', configWith({}))).toEqual(DEFAULT_OFFICE_TEMPLATES.techlead)
    expect(resolveTemplate('ba', configWith({ sa: { title: 'Architect' } }))).toEqual(
      DEFAULT_OFFICE_TEMPLATES.ba
    )
  })

  it('merges the override fields the user may edit', () => {
    const config = configWith({
      techlead: {
        title: 'Lead',
        summary: 'Leads.',
        systemPrompt: 'You are a custom lead.',
        hubFolder: 'my-lead',
        mayAsk: ['sa']
      }
    })
    const template = resolveTemplate('techlead', config)
    expect(template).toEqual({
      role: 'techlead',
      singleton: true,
      title: 'Lead',
      summary: 'Leads.',
      systemPrompt: 'You are a custom lead.',
      hubFolder: 'my-lead',
      mayAsk: ['sa']
    })
  })

  it('ignores empty strings and falls back to the default text', () => {
    const config = configWith({ ba: { title: '', summary: '   ', systemPrompt: '', hubFolder: '' } })
    const template = resolveTemplate('ba', config)
    expect(template.title).toBe(DEFAULT_OFFICE_TEMPLATES.ba.title)
    expect(template.summary).toBe(DEFAULT_OFFICE_TEMPLATES.ba.summary)
    expect(template.systemPrompt).toBe(DEFAULT_OFFICE_TEMPLATES.ba.systemPrompt)
    expect(template.hubFolder).toBe('ba')
  })

  it('can never change the role or the singleton flag', () => {
    const malformed = { role: 'developer', singleton: false } as unknown as Partial<OfficeRoleTemplate>
    const config = configWith({ techlead: malformed })
    const template = resolveTemplate('techlead', config)
    expect(template.role).toBe('techlead')
    expect(template.singleton).toBe(true)
  })

  it('sanitises a hub folder override and rejects mayAsk entries that are not roles', () => {
    const config = configWith({
      dba: {
        hubFolder: '../My DB!',
        mayAsk: ['sa', 'nobody'] as unknown as OfficeRoleTemplate['mayAsk']
      }
    })
    const template = resolveTemplate('dba', config)
    expect(template.hubFolder).toBe('my-db')
    expect(template.mayAsk).toEqual(['techlead'])
  })

  it('does not mutate the defaults', () => {
    const config = configWith({ sa: { title: 'Changed' } })
    resolveTemplate('sa', config)
    expect(DEFAULT_OFFICE_TEMPLATES.sa.title).toBe('Solution Architect')
  })
})

describe('renderPrompt', () => {
  it('replaces every {{HUB}} occurrence with the hub path', () => {
    const template: OfficeRoleTemplate = {
      ...DEFAULT_OFFICE_TEMPLATES.ba,
      systemPrompt: 'Read {{HUB}}.\nWork.\nKnowledge hub: keep files in {{HUB}}.'
    }
    expect(renderPrompt(template, 'C:\\hub\\ba')).toBe(
      'Read C:\\hub\\ba.\nWork.\nKnowledge hub: keep files in C:\\hub\\ba.'
    )
    expect(renderPrompt(template, 'x')).not.toContain(HUB_PLACEHOLDER)
  })

  it('leaves a prompt without the placeholder unchanged', () => {
    const template: OfficeRoleTemplate = { ...DEFAULT_OFFICE_TEMPLATES.ba, systemPrompt: 'No hub here.' }
    expect(renderPrompt(template, 'C:\\hub\\ba')).toBe('No hub here.')
  })
})

describe('hubFolderName', () => {
  it('strips path traversal, spaces, punctuation and dots', () => {
    expect(hubFolderName('../evil')).toBe('evil')
    expect(hubFolderName('My Hub!')).toBe('my-hub')
    expect(hubFolderName('a.b/c')).toBe('a-b-c')
    expect(hubFolderName('C:\\Users\\x')).toBe('c-users-x')
    expect(hubFolderName('--dash--')).toBe('dash')
  })

  it('falls back to "role" when nothing usable is left', () => {
    expect(hubFolderName('')).toBe('role')
    expect(hubFolderName('   ')).toBe('role')
    expect(hubFolderName('...')).toBe('role')
  })

  it('always returns one safe folder name', () => {
    for (const raw of ['../evil', 'My Hub!', '', 'a b', 'UPPER_case-1']) {
      expect(hubFolderName(raw), raw).toMatch(/^[a-z0-9_-]+$/)
      expect(hubFolderName(raw)).not.toContain('.')
      expect(hubFolderName(raw)).not.toContain('/')
      expect(hubFolderName(raw)).not.toContain('\\')
    }
  })
})
