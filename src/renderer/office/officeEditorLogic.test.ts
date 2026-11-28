// Office mode (D102): unit tests for the Settings editors' pure logic (templates, custom adviser roles, workflow).
import { describe, expect, it } from 'vitest'
import type { OfficeCustomRole, OfficeSettingsFile } from '../../shared/officeTypes'
import { CUSTOM_ROLE_RE, CUSTOM_ROLES_MAX } from '../../shared/officeTypes'
import { DEFAULT_OFFICE_TEMPLATES } from '../../shared/officeTemplates'
import { defaultOfficeSettingsFile } from '../../shared/officeWorkflow'
import {
  DEV_INSTRUCTIONS_MAX,
  TEMPLATE_PROMPT_MAX,
  TEMPLATE_SUMMARY_MAX,
  TEMPLATE_TITLE_MAX,
  addCustomRole,
  customRoleId,
  editorProblems,
  effectiveTemplate,
  moveIntake,
  removeCustomRole,
  resetTemplate,
  setIntake,
  setReviewer,
  setRoutingKeywords,
  setTemplateOverride,
  toggleAdviser,
  updateCustomRole
} from './officeEditorLogic'

function makeSettings(overrides: Partial<OfficeSettingsFile> = {}): OfficeSettingsFile {
  return { ...defaultOfficeSettingsFile(), ...overrides }
}

function makeCustomRole(id: OfficeCustomRole['id'], overrides: Partial<OfficeCustomRole> = {}): OfficeCustomRole {
  return {
    id,
    title: 'Quality Adviser',
    summary: '',
    systemPrompt: '',
    hubFolder: id,
    mayAsk: ['techlead'],
    ...overrides
  }
}

describe('limits', () => {
  it('mirror the main config file', () => {
    expect(TEMPLATE_TITLE_MAX).toBe(60)
    expect(TEMPLATE_SUMMARY_MAX).toBe(200)
    expect(TEMPLATE_PROMPT_MAX).toBe(12000)
    expect(DEV_INSTRUCTIONS_MAX).toBe(4000)
  })
})

describe('customRoleId', () => {
  it('slugs a title into a custom role id', () => {
    expect(customRoleId('Quality Assurance', [])).toBe('custom-quality-assurance')
    expect(customRoleId('  Security & Privacy  ', [])).toBe('custom-security-privacy')
  })

  it('falls back to custom-role when the title has no usable characters', () => {
    expect(customRoleId('---', [])).toBe('custom-role')
    expect(customRoleId('', [])).toBe('custom-role')
  })

  it('appends -2, -3... while the id is taken', () => {
    expect(customRoleId('QA', ['custom-qa'])).toBe('custom-qa-2')
    expect(customRoleId('QA', ['custom-qa', 'custom-qa-2'])).toBe('custom-qa-3')
  })

  it('caps the slug at 40 characters and stays valid when the suffix is added', () => {
    const long = customRoleId('a'.repeat(80), [])
    expect(long).toBe(`custom-${'a'.repeat(40)}`)
    expect(long).toMatch(CUSTOM_ROLE_RE)
    const taken = customRoleId('a'.repeat(80), [long])
    expect(taken).toMatch(CUSTOM_ROLE_RE)
    expect(taken.length).toBeLessThanOrEqual('custom-'.length + 40)
  })

  it('always matches CUSTOM_ROLE_RE, including titles that start with punctuation', () => {
    for (const title of ['!!!', '1st line', 'QA/QE', 'a b c', '--x--']) {
      expect(customRoleId(title, [])).toMatch(CUSTOM_ROLE_RE)
    }
  })
})

describe('addCustomRole', () => {
  it('adds an adviser role with a unique id and the default ask ladder', () => {
    const next = addCustomRole(makeSettings(), 'QA Engineer')
    expect(next.customRoles).toHaveLength(1)
    expect(next.customRoles[0]).toMatchObject({
      id: 'custom-qa-engineer',
      title: 'QA Engineer',
      mayAsk: ['techlead']
    })
    expect(next.customRoles[0]?.hubFolder).toBe('custom-qa-engineer')
  })

  it('does not reuse an existing custom role id', () => {
    const once = addCustomRole(makeSettings(), 'QA')
    const twice = addCustomRole(once, 'QA')
    expect(twice.customRoles.map((role) => role.id)).toEqual(['custom-qa', 'custom-qa-2'])
  })
})

describe('updateCustomRole', () => {
  it('applies the patch and keeps the id', () => {
    const settings = makeSettings({ customRoles: [makeCustomRole('custom-qa')] })
    const next = updateCustomRole(settings, 'custom-qa', {
      title: 'QA Lead',
      summary: 'Checks the build',
      mayAsk: ['techlead', 'ba']
    })
    expect(next.customRoles[0]).toMatchObject({
      id: 'custom-qa',
      title: 'QA Lead',
      summary: 'Checks the build',
      mayAsk: ['techlead', 'ba']
    })
  })

  it('leaves the settings alone for an unknown id', () => {
    const settings = makeSettings()
    expect(updateCustomRole(settings, 'custom-qa', { title: 'QA' })).toBe(settings)
  })
})

describe('removeCustomRole', () => {
  it('drops the role and every reference to it', () => {
    const settings = makeSettings({
      customRoles: [
        makeCustomRole('custom-qa', { mayAsk: ['techlead', 'custom-ops'] }),
        makeCustomRole('custom-ops', { title: 'Ops' })
      ],
      templates: {
        techlead: { mayAsk: ['custom-qa', 'ba'] },
        ba: { mayAsk: ['techlead', 'custom-qa'] }
      },
      workflow: {
        intake: ['ba', 'custom-qa'],
        disabledRoles: [],
        routing: [
          { role: 'custom-qa', keywords: ['qa'] },
          { role: 'ba', keywords: ['scope'] }
        ],
        reviewer: 'custom-qa'
      }
    })

    const next = removeCustomRole(settings, 'custom-qa')

    expect(next.customRoles.map((role) => role.id)).toEqual(['custom-ops'])
    expect(next.customRoles[0]?.mayAsk).toEqual(['techlead'])
    expect(next.workflow.intake).toEqual(['ba'])
    expect(next.workflow.routing).toEqual([{ role: 'ba', keywords: ['scope'] }])
    expect(next.workflow.reviewer).toBe('')
    expect(next.templates.techlead).toEqual({ mayAsk: ['ba'] })
    // The BA override only differed through the removed role, so it collapses to the default and disappears.
    expect(next.templates.ba).toBeUndefined()
  })

  it('leaves the settings alone for an unknown id', () => {
    const settings = makeSettings()
    expect(removeCustomRole(settings, 'custom-qa')).toBe(settings)
  })
})

describe('setTemplateOverride', () => {
  it('stores only the fields that differ from the default', () => {
    const next = setTemplateOverride(makeSettings(), 'techlead', {
      title: 'Chief Engineer',
      summary: DEFAULT_OFFICE_TEMPLATES.techlead.summary
    })
    expect(next.templates.techlead).toEqual({ title: 'Chief Engineer' })
  })

  it('treats a blank field as "back to the default"', () => {
    const withTitle = setTemplateOverride(makeSettings(), 'techlead', { title: 'Chief Engineer' })
    const cleared = setTemplateOverride(withTitle, 'techlead', { title: '   ' })
    expect(cleared.templates.techlead).toBeUndefined()
  })

  it('keeps an empty mayAsk list, which means "asks nobody"', () => {
    const next = setTemplateOverride(makeSettings(), 'techlead', { mayAsk: [] })
    expect(next.templates.techlead?.mayAsk).toEqual([])
  })

  it('treats the same mayAsk set in another order as the default', () => {
    const next = setTemplateOverride(makeSettings(), 'techlead', { mayAsk: ['ba', 'sa', 'dba'] })
    expect(next.templates.techlead).toBeUndefined()
  })

  it('merges fields and removes the role key when the last difference goes', () => {
    const one = setTemplateOverride(makeSettings(), 'sa', { title: 'Architect', summary: 'Owns the stack' })
    expect(one.templates.sa).toEqual({ title: 'Architect', summary: 'Owns the stack' })
    const two = setTemplateOverride(one, 'sa', { title: undefined })
    expect(two.templates.sa).toEqual({ summary: 'Owns the stack' })
    const three = setTemplateOverride(two, 'sa', { summary: '' })
    expect(three.templates.sa).toBeUndefined()
  })

  it('stores a changed hub folder and removes it when it resolves to the default', () => {
    const changed = setTemplateOverride(makeSettings(), 'ba', { hubFolder: 'requirements' })
    expect(changed.templates.ba?.hubFolder).toBe('requirements')
    const back = setTemplateOverride(changed, 'ba', { hubFolder: 'BA' })
    expect(back.templates.ba).toBeUndefined()
  })
})

describe('resetTemplate', () => {
  it('drops the override of one role only', () => {
    const settings = makeSettings({ templates: { ba: { title: 'Analyst' }, sa: { title: 'Architect' } } })
    const next = resetTemplate(settings, 'ba')
    expect(next.templates.ba).toBeUndefined()
    expect(next.templates.sa).toEqual({ title: 'Architect' })
  })

  it('returns the same settings when there was no override', () => {
    const settings = makeSettings()
    expect(resetTemplate(settings, 'ba')).toBe(settings)
  })
})

describe('effectiveTemplate', () => {
  it('returns the shipped template without an override', () => {
    expect(effectiveTemplate(makeSettings(), 'ba').title).toBe(DEFAULT_OFFICE_TEMPLATES.ba.title)
  })

  it('merges an override over the shipped template', () => {
    const settings = setTemplateOverride(makeSettings(), 'ba', { title: 'Analyst', hubFolder: 'reqs' })
    const template = effectiveTemplate(settings, 'ba')
    expect(template.title).toBe('Analyst')
    expect(template.hubFolder).toBe('reqs')
    expect(template.summary).toBe(DEFAULT_OFFICE_TEMPLATES.ba.summary)
  })

  it('reads a custom role from the stored definition', () => {
    const settings = makeSettings({ customRoles: [makeCustomRole('custom-qa', { title: 'QA' })] })
    expect(effectiveTemplate(settings, 'custom-qa').title).toBe('QA')
    expect(effectiveTemplate(settings, 'custom-qa').singleton).toBe(true)
  })
})

describe('toggleAdviser', () => {
  it('switches an adviser off and removes it from intake and reviewer', () => {
    const settings = makeSettings({
      workflow: { intake: ['ba', 'sa'], disabledRoles: [], routing: [], reviewer: 'sa' }
    })
    const next = toggleAdviser(settings, 'sa', false)
    expect(next.workflow.disabledRoles).toEqual(['sa'])
    expect(next.workflow.intake).toEqual(['ba'])
    expect(next.workflow.reviewer).toBe('')
  })

  it('switches it back on without restoring old workflow entries', () => {
    const off = toggleAdviser(makeSettings(), 'ba', false)
    const on = toggleAdviser(off, 'ba', true)
    expect(on.workflow.disabledRoles).toEqual([])
    expect(on.workflow.intake).not.toContain('ba')
  })

  it('returns the same settings when nothing changes', () => {
    const settings = makeSettings()
    expect(toggleAdviser(settings, 'ba', true)).toBe(settings)
    const off = toggleAdviser(settings, 'ba', false)
    expect(toggleAdviser(off, 'ba', false)).toBe(off)
  })
})

describe('moveIntake', () => {
  const settings = makeSettings({
    workflow: { intake: ['ba', 'sa', 'dba'], disabledRoles: [], routing: [], reviewer: '' }
  })

  it('moves a role up and down', () => {
    expect(moveIntake(settings, 'sa', -1).workflow.intake).toEqual(['sa', 'ba', 'dba'])
    expect(moveIntake(settings, 'sa', 1).workflow.intake).toEqual(['ba', 'dba', 'sa'])
  })

  it('clamps at the edges and ignores unknown roles', () => {
    expect(moveIntake(settings, 'ba', -1)).toBe(settings)
    expect(moveIntake(settings, 'dba', 1)).toBe(settings)
    expect(moveIntake(settings, 'custom-qa', 1)).toBe(settings)
    expect(moveIntake(settings, 'ba', 0)).toBe(settings)
  })
})

describe('setIntake', () => {
  it('dedupes and never puts the Tech Lead in its own review list', () => {
    const next = setIntake(makeSettings(), ['sa', 'techlead', 'sa', 'ba'])
    expect(next.workflow.intake).toEqual(['sa', 'ba'])
  })
})

describe('setRoutingKeywords', () => {
  it('parses comma separated keywords into trimmed lowercase unique words', () => {
    const next = setRoutingKeywords(makeSettings(), 'dba', ' SQL, Database , sql,  ,Index ')
    expect(next.workflow.routing).toContainEqual({ role: 'dba', keywords: ['sql', 'database', 'index'] })
  })

  it('replaces an existing rule in place', () => {
    const settings = makeSettings({
      workflow: { intake: [], disabledRoles: [], routing: [{ role: 'ba', keywords: ['old'] }], reviewer: '' }
    })
    const next = setRoutingKeywords(settings, 'ba', 'new')
    expect(next.workflow.routing).toEqual([{ role: 'ba', keywords: ['new'] }])
  })

  it('removes the rule when the field is empty', () => {
    const settings = makeSettings({
      workflow: { intake: [], disabledRoles: [], routing: [{ role: 'ba', keywords: ['scope'] }], reviewer: '' }
    })
    const next = setRoutingKeywords(settings, 'ba', ' , ')
    expect(next.workflow.routing).toEqual([])
  })
})

describe('setReviewer', () => {
  it('sets and clears the reviewer', () => {
    expect(setReviewer(makeSettings(), 'sa').workflow.reviewer).toBe('sa')
    expect(setReviewer(setReviewer(makeSettings(), 'sa'), '').workflow.reviewer).toBe('')
  })
})

describe('editorProblems', () => {
  it('is empty for the default settings', () => {
    expect(editorProblems(makeSettings())).toEqual([])
  })

  it('flags a custom role without a title', () => {
    const settings = addCustomRole(makeSettings(), 'QA')
    const blank = updateCustomRole(settings, 'custom-qa', { title: '  ' })
    expect(editorProblems(blank)).toContain('The custom role "custom-qa" needs a title.')
  })

  it('flags title, summary and prompt over the limits', () => {
    const longTitle = setTemplateOverride(makeSettings(), 'ba', { title: 'x'.repeat(TEMPLATE_TITLE_MAX + 1) })
    expect(editorProblems(longTitle)).toContain(
      `The "${'x'.repeat(TEMPLATE_TITLE_MAX + 1)}" title must be ${String(TEMPLATE_TITLE_MAX)} characters or fewer.`
    )

    const longSummary = setTemplateOverride(makeSettings(), 'sa', { summary: 'x'.repeat(TEMPLATE_SUMMARY_MAX + 1) })
    expect(editorProblems(longSummary).some((problem) => problem.includes('summary must be'))).toBe(true)

    const longPrompt = setTemplateOverride(makeSettings(), 'dba', {
      systemPrompt: 'x'.repeat(TEMPLATE_PROMPT_MAX + 1)
    })
    expect(editorProblems(longPrompt).some((problem) => problem.includes('job description must be'))).toBe(true)
  })

  it('flags too many custom roles', () => {
    const customRoles = Array.from({ length: CUSTOM_ROLES_MAX + 1 }, (_unused, index) =>
      makeCustomRole(`custom-role-${String(index)}` as OfficeCustomRole['id'], { title: `Role ${String(index)}` })
    )
    expect(editorProblems(makeSettings({ customRoles }))).toContain(`At most ${String(CUSTOM_ROLES_MAX)} custom roles.`)
  })

  it('flags developer instructions over the limit', () => {
    const settings = makeSettings({
      developer: { model: '', extraInstructions: 'x'.repeat(DEV_INSTRUCTIONS_MAX + 1) }
    })
    expect(editorProblems(settings)).toContain(
      `Developer instructions must be ${String(DEV_INSTRUCTIONS_MAX)} characters or fewer.`
    )
  })
})
