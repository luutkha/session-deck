// Office mode (D102, D103): unit tests for the setup screen's pure logic (templates, custom adviser roles, presets,
// the always-consult list, the Tester gate and the role cards).
import { describe, expect, it } from 'vitest'
import type { OfficeConfigExport, OfficeCustomRole, OfficeSettingsFile } from '../../shared/officeTypes'
import { CUSTOM_ROLE_RE, CUSTOM_ROLES_MAX } from '../../shared/officeTypes'
import { DEFAULT_OFFICE_TEMPLATES } from '../../shared/officeTemplates'
import { DEFAULT_WORKFLOW_PROMPT, effectiveWorkflowPrompt } from '../../shared/officeWorkflowPrompt'
import { defaultOfficeSettingsFile } from '../../shared/officeWorkflow'
import {
  DEV_INSTRUCTIONS_MAX,
  DEVELOPER_MODEL_MAX,
  DEFAULT_ADVISOR_AGENT,
  EDITOR_ROLE_ORDER,
  OFFICE_AGENT_LABELS,
  ROLE_PRESETS,
  TEMPLATE_PROMPT_MAX,
  TEMPLATE_SUMMARY_MAX,
  TEMPLATE_TITLE_MAX,
  addCustomRole,
  addRolePreset,
  advisorAgent,
  advisorModel,
  advisorModelProblem,
  applyImportedConfig,
  applyPreset,
  configAgent,
  currentPreset,
  customRoleId,
  developerAgent,
  developerModelHint,
  developerModelPlaceholder,
  discardDraft,
  editorProblems,
  effectiveTemplate,
  moveIntake,
  nextDraftOnSnapshot,
  removeCustomRole,
  resetTemplate,
  roleCards,
  sameOfficeSettings,
  setAdvisorAgent,
  setAdvisorModel,
  setAlwaysConsult,
  setApprovePlan,
  setBudgets,
  setCleanupDevelopers,
  setDeveloperAgent,
  setIntake,
  setReviewBeforeLand,
  setReviewer,
  setRoutingKeywords,
  setTestBeforeDone,
  setTemplateOverride,
  setWorkflowPrompt,
  toggleAdviser,
  toggleAlwaysConsult,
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
    // D111: the Tech Lead's shipped ladder also names the PM and the Tester.
    const next = setTemplateOverride(makeSettings(), 'techlead', { mayAsk: ['pm', 'tester', 'ba', 'sa', 'dba'] })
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

describe('moveIntake', () => {
  const settings = makeSettings({
    workflow: { intake: ['ba', 'sa', 'dba'], testBeforeDone: false, disabledRoles: [], routing: [], reviewer: '', approvePlan: false, reviewBeforeLand: false }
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

describe('setAlwaysConsult', () => {
  it('keeps the order, removes duplicates and never pins the Tech Lead', () => {
    const next = setAlwaysConsult(makeSettings(), ['sa', 'techlead', 'custom-qa', 'sa', 'tester'])
    expect(next.workflow.intake).toEqual(['sa', 'tester'])
  })

  it('accepts an empty list, the shipped default', () => {
    const settings = setAlwaysConsult(makeSettings(), ['ba'])
    expect(setAlwaysConsult(settings, []).workflow.intake).toEqual([])
  })
})

describe('toggleAlwaysConsult', () => {
  it('pins an adviser at the end and unpins it in place', () => {
    const pinned = toggleAlwaysConsult(makeSettings(), 'dba')
    expect(pinned.workflow.intake).toEqual(['dba'])
    const more = toggleAlwaysConsult(pinned, 'sa')
    expect(more.workflow.intake).toEqual(['dba', 'sa'])
    expect(toggleAlwaysConsult(more, 'dba').workflow.intake).toEqual(['sa'])
  })

  it('ignores the Tech Lead and returns the same settings when nothing changes', () => {
    const settings = makeSettings()
    expect(toggleAlwaysConsult(settings, 'techlead')).toBe(settings)
  })
})

describe('setTestBeforeDone', () => {
  it('turns the test gate on and off, and keeps the settings when unchanged', () => {
    const on = setTestBeforeDone(makeSettings(), true)
    expect(on.workflow.testBeforeDone).toBe(true)
    expect(setTestBeforeDone(on, false).workflow.testBeforeDone).toBe(false)
    expect(setTestBeforeDone(on, true)).toBe(on)
  })
})

describe('setApprovePlan', () => {
  it('turns plan approval on and off, and keeps the settings when unchanged', () => {
    const on = setApprovePlan(makeSettings(), true)
    expect(on.workflow.approvePlan).toBe(true)
    expect(setApprovePlan(on, false).workflow.approvePlan).toBe(false)
    expect(setApprovePlan(on, true)).toBe(on)
  })

  it('leaves the rest of the workflow alone', () => {
    const settings = makeSettings()
    expect(setApprovePlan(settings, true).workflow.intake).toEqual(settings.workflow.intake)
    expect(setApprovePlan(settings, true).workflow.reviewer).toBe(settings.workflow.reviewer)
  })
})

describe('setReviewBeforeLand', () => {
  it('D105: turns the review gate on and off, and keeps the settings when unchanged', () => {
    const on = setReviewBeforeLand(makeSettings(), true)
    expect(on.workflow.reviewBeforeLand).toBe(true)
    expect(setReviewBeforeLand(on, false).workflow.reviewBeforeLand).toBe(false)
    expect(setReviewBeforeLand(on, true)).toBe(on)
  })

  it('D105: leaves the plan approval switch alone', () => {
    const settings = makeSettings()
    expect(setReviewBeforeLand(settings, true).workflow.approvePlan).toBe(settings.workflow.approvePlan)
  })
})

describe('setBudgets', () => {
  it('D105: sets either cap and keeps the other', () => {
    const task = setBudgets(makeSettings(), { perTaskUsd: 5 })
    expect(task.budget).toEqual({ perTaskUsd: 5, perDayUsd: 0 })
    expect(setBudgets(task, { perDayUsd: 20 }).budget).toEqual({ perTaskUsd: 5, perDayUsd: 20 })
    expect(setBudgets(task, { perTaskUsd: 5 })).toBe(task)
    expect(setBudgets(task, { perTaskUsd: 0, perDayUsd: 0 }).budget).toEqual({ perTaskUsd: 0, perDayUsd: 0 })
  })
})

describe('setCleanupDevelopers', () => {
  it('D105: switches the automatic cleanup off and on', () => {
    const off = setCleanupDevelopers(makeSettings(), false)
    expect(off.cleanupDevelopers).toBe(false)
    expect(setCleanupDevelopers(off, false)).toBe(off)
    expect(setCleanupDevelopers(off, true).cleanupDevelopers).toBe(true)
  })

  it('D119: the value still round-trips through the form draft though the switch is gone', () => {
    const settings = makeSettings({ cleanupDevelopers: false })
    // The form edits another field; the cleanup value it never touches must survive the same draft and a save.
    const draft = setBudgets(settings, { perTaskUsd: 5 })
    expect(draft.cleanupDevelopers).toBe(false)
    expect(sameOfficeSettings(draft, settings)).toBe(false)
    const clean = nextDraftOnSnapshot(settings, draft, draft)
    expect(clean.draft.cleanupDevelopers).toBe(false)
    expect(clean.base.cleanupDevelopers).toBe(false)
    expect(editorProblems(draft)).toEqual([])
  })
})

describe('workflow presets', () => {
  it('applies a preset to the settings and reads it back', () => {
    const lean = applyPreset(makeSettings(), 'lean')
    expect(lean.workflow.disabledRoles).toEqual(['ba', 'sa', 'dba', 'tester'])
    expect(currentPreset(lean)).toBe('lean')

    const full = applyPreset(makeSettings(), 'full')
    // D111: the Full preset no longer forces the BA into the intake.
    expect(full.workflow).toMatchObject({ intake: [], testBeforeDone: true, disabledRoles: [], reviewer: '' })
    expect(currentPreset(full)).toBe('full')
  })

  it('reports the shipped workflow as Standard and a hand-made mix as custom', () => {
    expect(currentPreset(makeSettings())).toBe('standard')
    expect(currentPreset(toggleAlwaysConsult(makeSettings(), 'sa'))).toBeUndefined()
  })

  it('D104: preset matching ignores the plan approval switch', () => {
    const lean = applyPreset(makeSettings(), 'lean')
    expect(currentPreset(setApprovePlan(lean, true))).toBe('lean')
    expect(currentPreset(setApprovePlan(lean, true))).toBe(currentPreset(lean))
  })

  it('keeps the person\'s routing keywords and custom roles', () => {
    const settings = makeSettings({
      customRoles: [makeCustomRole('custom-qa', { title: 'QA' })],
      workflow: {
        intake: ['custom-qa'],
        testBeforeDone: true,
        disabledRoles: [],
        routing: [{ role: 'custom-qa', keywords: ['qa'] }],
        reviewer: 'sa',
        approvePlan: false, reviewBeforeLand: false
      }
    })
    const lean = applyPreset(settings, 'lean')
    expect(lean.customRoles).toHaveLength(1)
    expect(lean.workflow.routing).toEqual([{ role: 'custom-qa', keywords: ['qa'] }])
    expect(lean.workflow.intake).toEqual([])
    expect(lean.workflow.reviewer).toBe('')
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

describe('roleCards', () => {
  it('describes each role with its kind, state and override flag', () => {
    const settings = makeSettings({
      customRoles: [makeCustomRole('custom-qa', { title: 'QA', summary: 'Owns the test plan.' })],
      templates: { sa: { title: 'Architect' } },
      workflow: { intake: [], testBeforeDone: false, disabledRoles: ['dba'], routing: [], reviewer: '', approvePlan: false, reviewBeforeLand: false }
    })
    const cards = roleCards(settings)
    const byRole = new Map(cards.map((card) => [card.role, card]))

    expect(byRole.get('techlead')).toMatchObject({ kind: 'fixed', enabled: true, overridden: false })
    expect(byRole.get('ba')).toMatchObject({ kind: 'optional', enabled: true })
    expect(byRole.get('dba')).toMatchObject({ kind: 'optional', enabled: false })
    expect(byRole.get('tester')).toMatchObject({ kind: 'optional', enabled: true })
    expect(byRole.get('sa')).toMatchObject({ title: 'Architect', overridden: true })
    expect(byRole.get('custom-qa')).toMatchObject({
      kind: 'custom',
      title: 'QA',
      summary: 'Owns the test plan.',
      enabled: true,
      overridden: false
    })
    expect(byRole.get('developer')).toMatchObject({ kind: 'developer', enabled: true })
  })

  it('puts the custom roles between the built-in advisers and the Developer', () => {
    const settings = makeSettings({
      customRoles: [makeCustomRole('custom-qa', { title: 'QA' }), makeCustomRole('custom-ops', { title: 'Ops' })]
    })
    expect(roleCards(settings).map((card) => card.role)).toEqual([
      'pm',
      'techlead',
      'ba',
      'sa',
      'dba',
      'tester',
      'custom-qa',
      'custom-ops',
      'developer'
    ])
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

  it('flags an unusable developer model name', () => {
    const tooLong = makeSettings({ developer: { model: 'm'.repeat(DEVELOPER_MODEL_MAX + 1), extraInstructions: '' } })
    expect(editorProblems(tooLong)).toContain(
      `The developer model name must be ${String(DEVELOPER_MODEL_MAX)} characters or fewer.`
    )
    const illegal = makeSettings({ developer: { model: 'claude sonnet', extraInstructions: '' } })
    expect(editorProblems(illegal)).toContain(
      'The developer model name may use letters, digits and . _ : [ ] = - only.'
    )
    const ok = makeSettings({ developer: { model: 'claude-sonnet-4-5[1m]', extraInstructions: '' } })
    expect(editorProblems(ok)).toEqual([])
  })
})

/** D106: an exported config whose fields are easy to tell apart from the current settings. */
function makeExport(overrides: Partial<OfficeConfigExport> = {}): OfficeConfigExport {
  return {
    kind: 'sessiondeck-office-config',
    version: 1,
    exportedAt: 1000,
    templates: { ba: { title: 'Business Analyst (QA)' } },
    customRoles: [makeCustomRole('custom-qa', { title: 'Quality Adviser' })],
    workflow: {
      ...defaultOfficeSettingsFile().workflow,
      intake: ['sa'],
      testBeforeDone: true,
      reviewer: 'ba'
    },
    workflowPrompt: 'Mine: {{TASK_TITLE}}',
    developer: { model: 'opencode-go/deepseek-v4.1-flash', extraInstructions: 'Keep it small.', agent: 'opencode' },
    ...overrides
  }
}

describe('applyImportedConfig', () => {
  it('D106: replaces the templates, custom roles, workflow, prompt and developer settings', () => {
    const current = makeSettings({ workflowPrompt: 'Old prompt' })
    const imported = makeExport()
    const next = applyImportedConfig(current, imported)
    expect(next.templates).toEqual(imported.templates)
    expect(next.customRoles).toEqual(imported.customRoles)
    expect(next.workflow).toEqual(imported.workflow)
    expect(next.workflowPrompt).toBe('Mine: {{TASK_TITLE}}')
    expect(next.developer).toEqual(imported.developer)
  })

  it('D106: keeps every local field: paths, repos, model, sounds, phone page and budgets', () => {
    const current = makeSettings({
      hubRoot: 'C:\hubs',
      questionHubPath: 'C:\questions.json',
      model: 'sonnet',
      repoIds: ['r1', 'r2'],
      reportSound: false,
      remoteAnswers: { enabled: true, port: 5000 },
      budget: { perTaskUsd: 5, perDayUsd: 20 },
      cleanupDevelopers: false
    })
    const next = applyImportedConfig(current, makeExport())
    expect(next.hubRoot).toBe(current.hubRoot)
    expect(next.questionHubPath).toBe(current.questionHubPath)
    expect(next.model).toBe(current.model)
    expect(next.repoIds).toEqual(['r1', 'r2'])
    expect(next.reportSound).toBe(false)
    expect(next.remoteAnswers).toEqual({ enabled: true, port: 5000 })
    expect(next.budget).toEqual({ perTaskUsd: 5, perDayUsd: 20 })
    expect(next.cleanupDevelopers).toBe(false)
  })

  it('D106: an export with no custom roles clears the current ones', () => {
    const current = makeSettings({ customRoles: [makeCustomRole('custom-old')] })
    expect(applyImportedConfig(current, makeExport({ customRoles: [] })).customRoles).toEqual([])
  })
})

describe('setWorkflowPrompt', () => {
  it('D106: stores the built-in prompt as empty so later improvements reach the person', () => {
    const stored = setWorkflowPrompt(makeSettings(), DEFAULT_WORKFLOW_PROMPT)
    expect(stored.workflowPrompt).toBe('')
    expect(effectiveWorkflowPrompt(stored.workflowPrompt)).toBe(DEFAULT_WORKFLOW_PROMPT)
  })

  it('D106: stores an edited prompt as written and resets to empty', () => {
    const edited = setWorkflowPrompt(makeSettings(), 'Mine: {{TASK_TITLE}}')
    expect(edited.workflowPrompt).toBe('Mine: {{TASK_TITLE}}')
    expect(edited.workflowPrompt).not.toBe(DEFAULT_WORKFLOW_PROMPT)
    expect(setWorkflowPrompt(edited, '').workflowPrompt).toBe('')
  })

  it('D106: keeps the settings object when the text did not change', () => {
    const settings = makeSettings({ workflowPrompt: 'Mine' })
    expect(setWorkflowPrompt(settings, 'Mine')).toBe(settings)
  })
})

describe('developer agent', () => {
  it('D106: defaults to Claude when the settings do not name an agent', () => {
    expect(configAgent({ model: '', extraInstructions: '' })).toBe('claude')
    const legacy = makeSettings({ developer: { model: '', extraInstructions: '' } })
    expect(developerAgent(legacy)).toBe('claude')
  })

  it('D106/D107: stores the chosen agent and reads it back', () => {
    const opencode = setDeveloperAgent(makeSettings(), 'opencode')
    expect(opencode.developer.agent).toBe('opencode')
    expect(developerAgent(opencode)).toBe('opencode')
    expect(setDeveloperAgent(opencode, 'opencode')).toBe(opencode)
    expect(setDeveloperAgent(opencode, 'claude').developer.agent).toBe('claude')
    const cursor = setDeveloperAgent(makeSettings(), 'cursor')
    expect(cursor.developer.agent).toBe('cursor')
    expect(developerAgent(cursor)).toBe('cursor')
  })

  it('D107: names every agent the Developer settings offer', () => {
    expect(OFFICE_AGENT_LABELS).toEqual({ claude: 'Claude Code', opencode: 'OpenCode', cursor: 'Cursor' })
  })

  it('D106: an OpenCode model may be provider/model; a Claude one may not', () => {
    const opencode = makeSettings({ developer: { model: 'opencode-go/deepseek-v4.1-flash', extraInstructions: '', agent: 'opencode' } })
    expect(editorProblems(opencode)).toEqual([])
    const claude = makeSettings({ developer: { model: 'opencode-go/deepseek-v4.1-flash', extraInstructions: '', agent: 'claude' } })
    expect(editorProblems(claude)).not.toEqual([])
  })

  it('D107: a Cursor model is a plain name or a bracket form', () => {
    for (const model of ['sonnet-4', 'gpt-5', 'claude-opus-4-8[context=1m]']) {
      const cursor = makeSettings({ developer: { model, extraInstructions: '', agent: 'cursor' } })
      expect(editorProblems(cursor)).toEqual([])
    }
    const bad = makeSettings({ developer: { model: 'sonnet 4', extraInstructions: '', agent: 'cursor' } })
    expect(editorProblems(bad)).not.toEqual([])
  })

  it('D107: hints and placeholders follow the agent', () => {
    expect(developerModelHint('cursor')).toBe("Cursor model, e.g. sonnet-4 or gpt-5; empty = Cursor's default.")
    expect(developerModelHint('opencode')).toBe(
      "provider/model, e.g. opencode-go/deepseek-v4.1-flash; empty = OpenCode's default."
    )
    expect(developerModelHint('claude')).toBe(
      "Empty uses the Office model; when that is empty too, Claude's default."
    )
    expect(developerModelPlaceholder('cursor')).toBe('sonnet-4')
  })
})

describe('D108: an adviser picks its agent and model', () => {
  it('defaults every adviser to Claude with no model of its own', () => {
    expect(DEFAULT_ADVISOR_AGENT).toBe('claude')
    for (const role of ['techlead', 'ba', 'sa', 'dba', 'tester'] as const) {
      expect(advisorAgent(makeSettings(), role)).toBe('claude')
      expect(advisorModel(makeSettings(), role)).toBe('')
    }
  })

  it('stores the agent and model of a built-in adviser in its override', () => {
    const opencode = setAdvisorAgent(makeSettings(), 'techlead', 'opencode')
    expect(opencode.templates.techlead).toEqual({ agent: 'opencode' })
    expect(advisorAgent(opencode, 'techlead')).toBe('opencode')
    const modeled = setAdvisorModel(opencode, 'techlead', 'opencode-go/deepseek-v4.1-flash')
    expect(modeled.templates.techlead).toEqual({ agent: 'opencode', model: 'opencode-go/deepseek-v4.1-flash' })
    expect(advisorModel(modeled, 'techlead')).toBe('opencode-go/deepseek-v4.1-flash')
  })

  it('drops the defaults again, so a built-in override stays minimal', () => {
    const edited = setAdvisorModel(setAdvisorAgent(makeSettings(), 'ba', 'cursor'), 'ba', 'sonnet-4')
    expect(edited.templates.ba).toEqual({ agent: 'cursor', model: 'sonnet-4' })
    // Back to Claude keeps the model, which still differs from the default.
    const backToClaude = setAdvisorAgent(edited, 'ba', 'claude')
    expect(backToClaude.templates.ba).toEqual({ model: 'sonnet-4' })
    const cleared = setAdvisorModel(backToClaude, 'ba', '')
    expect(cleared.templates.ba).toBeUndefined()
  })

  it('stores the agent and model on a custom role and reads them back', () => {
    const settings = makeSettings({ customRoles: [makeCustomRole('custom-qa')] })
    const opencode = setAdvisorAgent(settings, 'custom-qa', 'opencode')
    expect(opencode.customRoles[0]?.agent).toBe('opencode')
    expect(advisorAgent(opencode, 'custom-qa')).toBe('opencode')
    const modeled = setAdvisorModel(opencode, 'custom-qa', 'opencode-go/deepseek-v4.1-flash')
    expect(modeled.customRoles[0]?.model).toBe('opencode-go/deepseek-v4.1-flash')
    expect(advisorModel(modeled, 'custom-qa')).toBe('opencode-go/deepseek-v4.1-flash')
    expect(advisorAgent(modeled, 'ba')).toBe('claude')
  })

  it('leaves the settings alone for a custom role that is not there', () => {
    const settings = makeSettings()
    expect(setAdvisorAgent(settings, 'custom-gone', 'opencode')).toBe(settings)
    expect(setAdvisorModel(settings, 'custom-gone', 'sonnet-4')).toBe(settings)
  })

  it('validates an adviser model per agent', () => {
    expect(advisorModelProblem('opencode-go/deepseek-v4.1-flash', 'opencode')).toBeNull()
    expect(advisorModelProblem('opencode-go/deepseek-v4.1-flash', 'claude')).toBe(
      'The adviser model name may use letters, digits and . _ : [ ] = - only.'
    )
    expect(advisorModelProblem('claude-opus-4-8[context=1m]', 'cursor')).toBeNull()
    expect(advisorModelProblem('sonnet 4', 'cursor')).toBe(
      'The adviser model name may use letters, digits and . _ : [ ] = - only.'
    )
    expect(advisorModelProblem('m'.repeat(DEVELOPER_MODEL_MAX + 1), 'opencode')).toBe(
      `The adviser model name must be ${String(DEVELOPER_MODEL_MAX)} characters or fewer.`
    )
    expect(advisorModelProblem('', 'claude')).toBeNull()
  })

  it('flags an adviser model its agent refuses before Save', () => {
    const opencode = setAdvisorModel(
      setAdvisorAgent(makeSettings(), 'sa', 'opencode'),
      'sa',
      'opencode-go/deepseek-v4.1-flash'
    )
    expect(editorProblems(opencode)).toEqual([])
    const claude = setAdvisorModel(makeSettings(), 'sa', 'opencode-go/deepseek-v4.1-flash')
    expect(editorProblems(claude)).toContain('The adviser model name may use letters, digits and . _ : [ ] = - only.')
  })

  it('puts each adviser card\'s agent on the card, but not on the Developer', () => {
    const settings = setAdvisorAgent(
      makeSettings({ customRoles: [makeCustomRole('custom-qa')] }),
      'custom-qa',
      'cursor'
    )
    const byRole = new Map(roleCards(settings).map((card) => [card.role, card]))
    expect(byRole.get('techlead')?.agent).toBe('claude')
    expect(byRole.get('custom-qa')?.agent).toBe('cursor')
    expect(byRole.get('developer')?.agent).toBeUndefined()
  })
})

describe('D109: the setup screen follows an outside change', () => {
  it('replaces a clean draft and its base with the new settings', () => {
    const base = makeSettings()
    const incoming = makeSettings({ model: 'sonnet' })
    const next = nextDraftOnSnapshot(base, base, incoming)
    expect(next.base).toBe(incoming)
    expect(next.draft).toBe(incoming)
    expect(next.conflict).toBe(false)
  })

  it('keeps a dirty draft and its base and flags the conflict', () => {
    const base = makeSettings()
    const draft = setBudgets(base, { perTaskUsd: 5 })
    const incoming = makeSettings({ model: 'sonnet' })
    const next = nextDraftOnSnapshot(base, draft, incoming)
    expect(next.base).toBe(base)
    expect(next.draft).toBe(draft)
    expect(next.conflict).toBe(true)
  })

  it('changes nothing when the incoming settings equal the base', () => {
    const base = makeSettings()
    const draft = setBudgets(base, { perTaskUsd: 5 })
    const next = nextDraftOnSnapshot(base, draft, makeSettings())
    expect(next.base).toBe(base)
    expect(next.draft).toBe(draft)
    expect(next.conflict).toBe(false)
  })

  it('follows a snapshot that already equals the dirty draft (the person saved it)', () => {
    const base = makeSettings()
    const draft = setBudgets(base, { perTaskUsd: 5 })
    const saved = setBudgets(makeSettings(), { perTaskUsd: 5 })
    const next = nextDraftOnSnapshot(base, draft, saved)
    expect(next.base).toBe(saved)
    expect(next.draft).toBe(saved)
    expect(next.conflict).toBe(false)
  })

  it('resets to the new settings after a conflict', () => {
    const base = makeSettings()
    const draft = setBudgets(base, { perTaskUsd: 5 })
    const incoming = makeSettings({ model: 'sonnet' })
    expect(nextDraftOnSnapshot(base, draft, incoming).conflict).toBe(true)

    const reset = discardDraft(incoming)
    expect(reset).toEqual({ base: incoming, draft: incoming, conflict: false })
    // A later push of the same snapshot then changes nothing.
    expect(nextDraftOnSnapshot(reset.base, reset.draft, incoming)).toEqual(reset)
  })
})
