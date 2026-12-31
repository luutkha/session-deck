// Office Setup screen: the adviser roster (D103, D121): the custom roles a person adds, the ready-made
// presets, the routing keywords of one adviser and the reviewer.

import { describe, expect, it } from 'vitest'
import type { OfficeCustomRole } from '../../../shared/officeTypes'
import { CUSTOM_ROLE_RE, CUSTOM_ROLES_MAX } from '../../../shared/officeTypes'
import { TEMPLATE_PROMPT_MAX, TEMPLATE_SUMMARY_MAX, TEMPLATE_TITLE_MAX } from './limits'
import { editorProblems } from './problems'
import { roleCards } from './roleCards'
import {
  EDITOR_ROLE_ORDER,
  ROLE_PRESETS,
  addCustomRole,
  addRolePreset,
  customRoleId,
  removeCustomRole,
  setReviewer,
  setRoutingKeywords,
  toggleAdviser,
  updateCustomRole
} from './roles'
import { effectiveTemplate } from './templates'
import { makeCustomRole, makeSettings } from './testHelpers'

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
        testBeforeDone: false,
        disabledRoles: [],
        routing: [
          { role: 'custom-qa', keywords: ['qa'] },
          { role: 'ba', keywords: ['scope'] }
        ],
        reviewer: 'custom-qa',
        approvePlan: false, reviewBeforeLand: false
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

describe('toggleAdviser', () => {
  it('switches an adviser off and removes it from intake and reviewer', () => {
    const settings = makeSettings({
      workflow: { intake: ['ba', 'sa'], testBeforeDone: false, disabledRoles: [], routing: [], reviewer: 'sa', approvePlan: false, reviewBeforeLand: false }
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

describe('setRoutingKeywords', () => {
  it('parses comma separated keywords into trimmed lowercase unique words', () => {
    const next = setRoutingKeywords(makeSettings(), 'dba', ' SQL, Database , sql,  ,Index ')
    expect(next.workflow.routing).toContainEqual({ role: 'dba', keywords: ['sql', 'database', 'index'] })
  })

  it('replaces an existing rule in place', () => {
    const settings = makeSettings({
      workflow: { intake: [], testBeforeDone: false, disabledRoles: [], routing: [{ role: 'ba', keywords: ['old'] }], reviewer: '', approvePlan: false, reviewBeforeLand: false }
    })
    const next = setRoutingKeywords(settings, 'ba', 'new')
    expect(next.workflow.routing).toEqual([{ role: 'ba', keywords: ['new'] }])
  })

  it('removes the rule when the field is empty', () => {
    const settings = makeSettings({
      workflow: { intake: [], testBeforeDone: false, disabledRoles: [], routing: [{ role: 'ba', keywords: ['scope'] }], reviewer: '', approvePlan: false, reviewBeforeLand: false }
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

describe('D103: the Tester is a built-in adviser', () => {
  it('sits in the editor order and in the role cards', () => {
    expect(EDITOR_ROLE_ORDER).toContain('tester')
    // D110: the PM routes first, so its card comes before the Tech Lead's.
    expect(roleCards(makeSettings()).map((card) => card.role)).toEqual([
      'pm',
      'techlead',
      'ba',
      'sa',
      'dba',
      'tester',
      'developer'
    ])
  })

  it('switches off like the other optional advisers and can be left out of the reviewer', () => {
    const settings = makeSettings({
      workflow: { intake: [], testBeforeDone: true, disabledRoles: [], routing: [], reviewer: 'tester', approvePlan: false, reviewBeforeLand: false }
    })
    const off = toggleAdviser(settings, 'tester', false)
    expect(off.workflow.disabledRoles).toEqual(['tester'])
    expect(off.workflow.reviewer).toBe('')
    // The test gate stays as the person set it: main ignores it while the Tester is off, and switching it back on
    // must not silently drop a rule they chose.
    expect(off.workflow.testBeforeDone).toBe(true)
  })
})

describe('ROLE_PRESETS', () => {
  it('offers five complete adviser presets with unique ids', () => {
    expect(ROLE_PRESETS.map((preset) => preset.title)).toEqual([
      'Security Engineer',
      'UX Designer',
      'DevOps Engineer',
      'Product Owner',
      'Technical Writer'
    ])
    expect(new Set(ROLE_PRESETS.map((preset) => preset.id)).size).toBe(ROLE_PRESETS.length)
  })

  it('writes a 6-10 line job description that ends with the knowledge-hub paragraph', () => {
    for (const preset of ROLE_PRESETS) {
      const lines = preset.systemPrompt.split('\n')
      expect(lines.length).toBeGreaterThanOrEqual(6)
      expect(lines.length).toBeLessThanOrEqual(10)
      expect(preset.systemPrompt).toContain('Knowledge hub: ')
      expect(preset.systemPrompt).toContain('{{HUB}}')
      expect(preset.title.length).toBeLessThanOrEqual(TEMPLATE_TITLE_MAX)
      expect(preset.summary.length).toBeLessThanOrEqual(TEMPLATE_SUMMARY_MAX)
      expect(preset.systemPrompt.length).toBeLessThanOrEqual(TEMPLATE_PROMPT_MAX)
    }
  })
})

describe('addRolePreset', () => {
  it('adds a preset as a custom adviser with a unique id and the default ask ladder', () => {
    const next = addRolePreset(makeSettings(), 'security-engineer')
    expect(next.customRoles).toHaveLength(1)
    expect(next.customRoles[0]).toMatchObject({
      id: 'custom-security-engineer',
      title: 'Security Engineer',
      mayAsk: ['techlead']
    })
    expect(next.customRoles[0]?.systemPrompt).toBe(ROLE_PRESETS[0]?.systemPrompt)
    expect(next.customRoles[0]?.hubFolder).toBe('custom-security-engineer')
    expect(effectiveTemplate(next, 'custom-security-engineer').singleton).toBe(true)
  })

  it('does not reuse an id and ignores an unknown preset', () => {
    const once = addRolePreset(makeSettings(), 'ux-designer')
    const twice = addRolePreset(once, 'ux-designer')
    expect(twice.customRoles.map((role) => role.id)).toEqual(['custom-ux-designer', 'custom-ux-designer-2'])
    expect(addRolePreset(twice, 'nope')).toBe(twice)
  })

  it('adds nothing when the roster is full', () => {
    const settings = makeSettings({
      customRoles: Array.from({ length: CUSTOM_ROLES_MAX }, (_unused, index) =>
        makeCustomRole(`custom-role-${String(index)}` as OfficeCustomRole['id'], { title: `Role ${String(index)}` })
      )
    })
    expect(addRolePreset(settings, 'technical-writer')).toBe(settings)
  })

  it('never produces an editor problem', () => {
    const settings = addRolePreset(makeSettings(), 'devops-engineer')
    expect(editorProblems(settings)).toEqual([])
  })
})
