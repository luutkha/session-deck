import { describe, expect, it } from 'vitest'
import { defaultOfficeSettings, parseOfficeSettings } from './officeConfigFile'
import {
  applyConfigImport,
  buildConfigExport,
  describeConfigChanges,
  parseConfigImport,
  type OfficeConfigExportWithFlow
} from './officeConfigTransfer'
import { DEFAULT_WORKFLOW } from '../../shared/officeWorkflow'
import type { OfficeCustomRole, OfficeFlowPlan, OfficeSettingsFile } from '../../shared/officeTypes'

const TITLES: Readonly<Record<string, string>> = {
  ba: 'Business Analyst',
  sa: 'Solution Architect',
  techlead: 'Tech Lead',
  dba: 'DBA',
  tester: 'Tester',
  developer: 'Developer'
}

function titleOf(role: string): string {
  return TITLES[role] ?? role
}

const base = defaultOfficeSettings()

/** D121: a valid flow: one build route with a BA advice, one test route, the build one as default. */
const FLOW: OfficeFlowPlan = {
  prompt: 'Features: BA, then a developer, then the Tester, open a PR.',
  routes: [
    {
      id: 'feature',
      name: 'Feature',
      match: { intent: 'build', keywords: ['feature'] },
      steps: [
        { kind: 'advise', role: 'ba' },
        { kind: 'develop' },
        { kind: 'test' },
        { kind: 'land', landMode: 'pr' },
        { kind: 'report' }
      ]
    },
    { id: 'qa', name: 'QA pass', match: { intent: 'test' }, steps: [{ kind: 'test' }, { kind: 'report' }] }
  ],
  defaultRouteId: 'feature',
  compiledAt: 500
}

function exportOf(settings: OfficeSettingsFile, now = 1000): OfficeConfigExportWithFlow {
  return buildConfigExport(settings, now)
}

describe('buildConfigExport / parseConfigImport', () => {
  it('round-trips the templates, custom roles, flow, prompt and Developer settings', () => {
    const settings: OfficeSettingsFile = {
      ...base,
      templates: { ba: { title: 'Product Owner', systemPrompt: 'You own the product.' } },
      customRoles: [
        { id: 'custom-qa', title: 'QA Engineer', summary: 'Tests', systemPrompt: 'You test.', hubFolder: 'qa', mayAsk: ['techlead'] }
      ],
      workflow: { ...DEFAULT_WORKFLOW, approvePlan: true, reviewer: 'sa' },
      workflowPrompt: 'Review the plan first.',
      developer: { model: 'opus', extraInstructions: 'Write tests.', agent: 'opencode' }
    }
    const exported = exportOf(settings, 42)
    expect(exported).toMatchObject({ kind: 'sessiondeck-office-config', version: 1, exportedAt: 42 })

    // Only what can travel: no paths, repos, budget or phone page.
    expect('hubRoot' in exported).toBe(false)
    expect('repoIds' in exported).toBe(false)
    expect('budget' in exported).toBe(false)
    expect('remoteAnswers' in exported).toBe(false)

    const parsed = parseConfigImport(JSON.parse(JSON.stringify(exported)))
    expect(parsed).toEqual(exported)
  })

  it('refuses a file that is not one of ours, whatever the reason', () => {
    const good = exportOf(base)
    for (const raw of [null, 42, 'x', [], {}, { ...good, kind: 'other' }, { ...good, version: 2 }, { ...good, version: '1' }]) {
      expect(() => parseConfigImport(raw)).toThrow('This is not a SessionDeck Office config file.')
    }
  })

  it('names the broken part instead of applying half of it', () => {
    const good = exportOf(base)
    expect(() => parseConfigImport({ ...good, exportedAt: 'now' })).toThrow(/export time/)
    expect(() => parseConfigImport({ ...good, templates: [] })).toThrow(/templates/)
    expect(() => parseConfigImport({ ...good, workflow: 'fast' })).toThrow(/workflow/)
    expect(() => parseConfigImport({ ...good, workflowPrompt: 'x'.repeat(20001) })).toThrow(/workflow prompt/)
    expect(() => parseConfigImport({ ...good, customRoles: [{ id: 'qa', title: 'QA' }] })).toThrow(/custom roles/)
    expect(() => parseConfigImport({ ...good, customRoles: 'none' })).toThrow(/custom roles/)
    expect(() => parseConfigImport({ ...good, developer: { model: '', extraInstructions: '', agent: 'gemini' } })).toThrow(
      /Developer settings/
    )
    expect(() => parseConfigImport({ ...good, developer: null })).toThrow(/Developer settings/)
  })

  it('drops unknown template roles and custom roles the flow names but the file does not carry', () => {
    const good = exportOf(base)
    const parsed = parseConfigImport({
      ...good,
      templates: { ba: { title: 'Product Owner' }, nope: { title: 'Ghost' } },
      workflow: { ...DEFAULT_WORKFLOW, reviewer: 'custom-gone', routing: [{ role: 'custom-gone', keywords: ['x'] }] }
    })
    expect(parsed.templates).toEqual({ ba: { title: 'Product Owner' } })
    expect(parsed.workflow.reviewer).toBe('')
    expect(parsed.workflow.routing).toEqual([])
  })

  it('D120: carries the new flow fields and effort, never the machine-specific settings', () => {
    const workflow = {
      ...DEFAULT_WORKFLOW,
      autoFlow: false,
      landMode: 'pr' as const,
      autoLand: true,
      maxParallelDevelopers: 3
    }
    const settings: OfficeSettingsFile = {
      ...base,
      templates: { ba: { effort: 'low' } },
      customRoles: [
        {
          id: 'custom-qa',
          title: 'QA Engineer',
          summary: '',
          systemPrompt: '',
          hubFolder: 'qa',
          mayAsk: ['techlead'],
          effort: 'max'
        }
      ],
      workflow,
      repoCommands: { shop: { test: 'npm test', build: '', setup: '', copyFiles: ['.env'] } },
      jiraGuide: 'Use gh to read the ticket.',
      autoContinueAfterRestart: true
    }
    const exported = exportOf(settings)
    expect(exported.workflow).toEqual(workflow)
    expect(exported.templates).toEqual(settings.templates)
    expect(exported.customRoles).toEqual(settings.customRoles)
    // D120: repo commands, the Jira guide and the restart switch stay on this PC.
    expect('repoCommands' in exported).toBe(false)
    expect('jiraGuide' in exported).toBe(false)
    expect('autoContinueAfterRestart' in exported).toBe(false)
    expect(parseConfigImport(JSON.parse(JSON.stringify(exported)))).toEqual(exported)
  })

  it('D120: an old export without the new fields imports fine as the defaults', () => {
    const old = exportOf(base)
    const withoutNew = {
      ...old,
      workflow: {
        intake: [],
        testBeforeDone: false,
        disabledRoles: [],
        routing: DEFAULT_WORKFLOW.routing,
        reviewer: '',
        approvePlan: false,
        reviewBeforeLand: false
      }
    }
    const parsed = parseConfigImport(withoutNew)
    expect(parsed.workflow).toEqual(DEFAULT_WORKFLOW)
    expect(describeConfigChanges(base, parsed, titleOf)).toEqual([])
  })

  it('D121: carries the person’s flow, refuses a broken one with the reason, and lets an old file without it in', () => {
    const exported = exportOf({ ...base, flowPlan: FLOW }, 42)
    expect(exported.flowPlan).toEqual(FLOW)
    expect(parseConfigImport(JSON.parse(JSON.stringify(exported))).flowPlan).toEqual(FLOW)

    // A file from before flows: no key, no change line, the built-in flow applies.
    const old = exportOf(base)
    expect('flowPlan' in old).toBe(false)
    expect(parseConfigImport(JSON.parse(JSON.stringify(old))).flowPlan).toBeUndefined()

    expect(() => parseConfigImport({ ...exported, flowPlan: { ...FLOW, routes: [] } })).toThrow(
      /flow part is broken: The flow needs 1 to 12 routes/
    )
    // A route naming a custom role the file does not carry could never run: Import refuses it with the reason.
    const customSteps = [{ kind: 'advise', role: 'custom-qa' }, { kind: 'develop' }, { kind: 'report' }]
    expect(() =>
      parseConfigImport({ ...exported, flowPlan: { ...FLOW, routes: [{ ...FLOW.routes[0], steps: customSteps }] } })
    ).toThrow(/flow part is broken: .*role must be an adviser of this office/)
  })

  it('D122: carries the risk and small-task fields and the flow version', () => {
    const workflow = {
      ...DEFAULT_WORKFLOW,
      riskGate: false,
      riskPatterns: ['db/migrations/**'],
      reviewerRunsCode: false,
      smallTaskModel: 'claude-haiku',
      smallTaskEffort: 'low' as const
    }
    const settings: OfficeSettingsFile = { ...base, workflow, flowPlan: { ...FLOW, version: 4 } }
    const exported = exportOf(settings)
    expect(exported.workflow).toEqual(workflow)
    expect(exported.flowPlan?.version).toBe(4)

    const parsed = parseConfigImport(JSON.parse(JSON.stringify(exported)))
    expect(parsed.workflow).toEqual(workflow)
    expect(parsed.flowPlan?.version).toBe(4)

    // An old file without them imports as the defaults, unchanged.
    expect(parseConfigImport(JSON.parse(JSON.stringify(exportOf(base)))).workflow).toEqual(DEFAULT_WORKFLOW)
  })
})

describe('describeConfigChanges', () => {
  it('returns nothing when the file changes nothing', () => {
    const settings = parseOfficeSettings({ version: 3, workflowPrompt: 'Mine.' })
    expect(describeConfigChanges(settings, exportOf(settings), titleOf)).toEqual([])
  })

  it('names every changed template, with the role title', () => {
    const current = base
    const imported = exportOf({
      ...base,
      templates: { ba: { title: 'Product Owner' }, sa: { systemPrompt: 'Think first.' } }
    })
    expect(describeConfigChanges(current, imported, titleOf)).toEqual([
      'Business Analyst template changed',
      'Solution Architect template changed'
    ])
  })

  it('D108: carries the agent and model of templates and custom roles, and names them in the change lines', () => {
    const settings: OfficeSettingsFile = {
      ...base,
      templates: { ba: { agent: 'opencode', model: 'anthropic/claude-sonnet-4-5' } },
      customRoles: [
        {
          id: 'custom-qa',
          title: 'QA Engineer',
          summary: 'Tests',
          systemPrompt: 'You test.',
          hubFolder: 'qa',
          mayAsk: ['techlead'],
          agent: 'cursor',
          model: 'claude-opus-4-8[context=1m]'
        }
      ]
    }
    const exported = exportOf(settings)
    expect(exported.templates).toEqual(settings.templates)
    expect(exported.customRoles).toEqual(settings.customRoles)
    expect(parseConfigImport(JSON.parse(JSON.stringify(exported)))).toEqual(exported)

    expect(describeConfigChanges(base, exportOf({ ...base, templates: { ba: { agent: 'opencode' } } }), titleOf)).toEqual([
      'Business Analyst template changed (agent opencode)'
    ])
    expect(describeConfigChanges(base, exportOf({ ...base, templates: { sa: { model: 'opus' } } }), titleOf)).toEqual([
      'Solution Architect template changed (model opus)'
    ])

    const currentCustom: OfficeSettingsFile = { ...base, customRoles: [settings.customRoles[0]] }
    const importedCustom = exportOf({
      ...base,
      customRoles: [{ ...settings.customRoles[0], agent: 'claude', model: '' }]
    })
    expect(describeConfigChanges(currentCustom, importedCustom, titleOf)).toEqual([
      'Custom role changed: QA Engineer (agent claude, model default)'
    ])
  })

  it('lists custom roles added, changed and removed, by their titles', () => {
    const keep: OfficeCustomRole = {
      id: 'custom-ux',
      title: 'UX Designer',
      summary: '',
      systemPrompt: '',
      hubFolder: 'ux',
      mayAsk: ['techlead']
    }
    const current: OfficeSettingsFile = {
      ...base,
      customRoles: [keep, { ...keep, id: 'custom-old', title: 'Old Role' }]
    }
    const imported = exportOf({
      ...base,
      customRoles: [keep, { ...keep, id: 'custom-qa', title: 'QA Engineer' }]
    })
    const unchanged = describeConfigChanges(current, imported, titleOf)
    expect(unchanged).toContain('Custom role added: QA Engineer')
    expect(unchanged).toContain('Custom role removed: Old Role')

    const changed = { ...current, customRoles: [keep] }
    const changedImport = exportOf({
      ...base,
      customRoles: [{ ...keep, systemPrompt: 'New words.' }]
    })
    expect(describeConfigChanges(changed, changedImport, titleOf)).toEqual(['Custom role changed: UX Designer'])
  })

  it('spells out each workflow switch that differs', () => {
    const current = { ...base, workflow: { ...DEFAULT_WORKFLOW } }
    const imported = exportOf({
      ...base,
      workflow: {
        ...DEFAULT_WORKFLOW,
        approvePlan: true,
        testBeforeDone: true,
        reviewBeforeLand: true,
        reviewer: 'sa',
        disabledRoles: ['dba'],
        intake: ['ba']
      }
    })
    expect(describeConfigChanges(current, imported, titleOf)).toEqual([
      'Workflow changed: approve plan on',
      'Workflow changed: test gate on',
      'Workflow changed: review changes before merge on',
      'Workflow changed: reviewer Solution Architect',
      'Workflow changed: advisers off: DBA',
      'Workflow changed: always consult: Business Analyst'
    ])
  })

  it('says whether the workflow prompt was replaced or reset', () => {
    const current = { ...base, workflowPrompt: 'Mine.' }
    expect(describeConfigChanges(current, exportOf({ ...base, workflowPrompt: 'Theirs.' }), titleOf)).toEqual([
      'Workflow prompt replaced'
    ])
    expect(describeConfigChanges(current, exportOf({ ...base, workflowPrompt: '' }), titleOf)).toEqual([
      'Workflow prompt reset to the built-in one'
    ])
  })

  it('reports changed Developer settings with the agent it would set', () => {
    const current = { ...base, developer: { model: '', extraInstructions: '', agent: 'claude' as const } }
    const imported = exportOf({ ...base, developer: { model: 'opus', extraInstructions: '', agent: 'opencode' } })
    expect(describeConfigChanges(current, imported, titleOf)).toEqual(['Developer settings changed (agent opencode)'])
  })

  it('D120: spells out the new flow fields and a role effort change in plain lines', () => {
    const qa: OfficeCustomRole = {
      id: 'custom-qa',
      title: 'QA Engineer',
      summary: '',
      systemPrompt: '',
      hubFolder: 'qa',
      mayAsk: ['techlead']
    }
    const current: OfficeSettingsFile = {
      ...base,
      templates: { ba: { title: 'Product Owner' } },
      customRoles: [qa]
    }
    const imported = exportOf({
      ...base,
      templates: { ba: { title: 'Product Owner', effort: 'low' } },
      customRoles: [{ ...qa, effort: 'max' }],
      workflow: { ...DEFAULT_WORKFLOW, autoFlow: false, landMode: 'pr', autoLand: true, maxParallelDevelopers: 3 }
    })
    expect(describeConfigChanges(current, imported, titleOf)).toEqual([
      'Business Analyst template changed',
      'Business Analyst effort: low',
      'Custom role changed: QA Engineer',
      'QA Engineer effort: max',
      'Auto flow turned off',
      'Land mode: open a PR',
      'Auto-land turned on',
      'At most 3 developers at once'
    ])

    // Turning them back says so too, and '' effort reads as the default.
    const chosen: OfficeSettingsFile = {
      ...base,
      templates: { ba: { effort: 'low' } },
      workflow: { ...DEFAULT_WORKFLOW, autoFlow: false, landMode: 'pr', autoLand: true, maxParallelDevelopers: 3 }
    }
    expect(describeConfigChanges(chosen, exportOf(base), titleOf)).toEqual([
      'Business Analyst template changed',
      'Business Analyst effort: default',
      'Auto flow turned on',
      'Land mode: merge locally',
      'Auto-land turned off',
      'No limit on parallel developers'
    ])
  })

  it('D122: spells out each new workflow field that differs, and says nothing when it is the default', () => {
    const current: OfficeSettingsFile = { ...base, workflow: { ...DEFAULT_WORKFLOW } }
    const changed = exportOf({
      ...base,
      workflow: {
        ...DEFAULT_WORKFLOW,
        riskGate: false,
        riskPatterns: ['db/migrations/**'],
        reviewerRunsCode: false,
        smallTaskModel: 'claude-haiku',
        smallTaskEffort: 'low'
      }
    })
    expect(describeConfigChanges(current, changed, titleOf)).toEqual([
      'Risk gate turned off',
      'Extra risky paths changed',
      'Reviewer runs code turned off',
      'Small-task model changed',
      'Small-task effort: low'
    ])

    const chosen: OfficeSettingsFile = {
      ...base,
      workflow: {
        ...DEFAULT_WORKFLOW,
        riskGate: false,
        riskPatterns: ['db/migrations/**'],
        reviewerRunsCode: false,
        smallTaskModel: 'claude-haiku',
        smallTaskEffort: 'low'
      }
    }
    expect(describeConfigChanges(chosen, exportOf(base), titleOf)).toEqual([
      'Risk gate turned on',
      'Extra risky paths changed',
      'Reviewer runs code turned on',
      'Small-task model changed',
      'Small-task effort: default'
    ])

    // An explicit default on one side is the same as absent: no line at all.
    const explicitDefaults: OfficeSettingsFile = {
      ...base,
      workflow: {
        ...DEFAULT_WORKFLOW,
        riskGate: true,
        riskPatterns: [],
        reviewerRunsCode: true,
        smallTaskModel: '',
        smallTaskEffort: ''
      }
    }
    expect(describeConfigChanges(explicitDefaults, exportOf(base), titleOf)).toEqual([])
  })

  it('D121: says your own flow, back to the built-in flow, or a changed flow with its route count', () => {
    const mine: OfficeSettingsFile = { ...base, flowPlan: FLOW }
    expect(describeConfigChanges(base, exportOf(mine), titleOf)).toEqual(['Flow: your own flow (2 routes)'])
    expect(describeConfigChanges(mine, exportOf(base), titleOf)).toEqual(['Flow: back to the built-in flow'])
    expect(describeConfigChanges(mine, exportOf({ ...base, flowPlan: { ...FLOW, prompt: 'Bugs only.' } }), titleOf)).toEqual([
      'Flow: changed (2 routes)'
    ])
    // The same plan exported and imported back is not a change (the compile time included).
    expect(describeConfigChanges(mine, exportOf(mine), titleOf)).toEqual([])
  })
})

describe('applyConfigImport', () => {
  it('replaces the setup and keeps the person’s paths, repos, model, sounds, phone page, budget and cleanup choice', () => {
    const current: OfficeSettingsFile = {
      ...base,
      hubRoot: 'C:\\hubs',
      questionHubPath: 'C:\\answers.json',
      model: 'claude-sonnet-4-5',
      repoIds: ['shop', 'api'],
      reportSound: false,
      remoteAnswers: { enabled: true, port: 5050 },
      budget: { perTaskUsd: 5, perDayUsd: 25 },
      cleanupDevelopers: false,
      workflowPrompt: 'Mine.'
    }
    const imported = exportOf({
      ...base,
      templates: { ba: { title: 'Product Owner' } },
      customRoles: [],
      workflow: { ...DEFAULT_WORKFLOW, approvePlan: true },
      workflowPrompt: 'Theirs.',
      developer: { model: 'opus', extraInstructions: 'Write tests.', agent: 'opencode' }
    })

    const applied = applyConfigImport(current, imported)
    expect(applied).toEqual({
      ...current,
      templates: imported.templates,
      customRoles: imported.customRoles,
      workflow: imported.workflow,
      workflowPrompt: 'Theirs.',
      developer: imported.developer
    })
    expect(applied.hubRoot).toBe('C:\\hubs')
    expect(applied.questionHubPath).toBe('C:\\answers.json')
    expect(applied.repoIds).toEqual(['shop', 'api'])
    expect(applied.model).toBe('claude-sonnet-4-5')
    expect(applied.reportSound).toBe(false)
    expect(applied.remoteAnswers).toEqual({ enabled: true, port: 5050 })
    expect(applied.budget).toEqual({ perTaskUsd: 5, perDayUsd: 25 })
    expect(applied.cleanupDevelopers).toBe(false)
  })

  it('D121: replaces the person’s flow, and a file without one resets to the built-in flow', () => {
    const current: OfficeSettingsFile = { ...base, flowPlan: FLOW }
    const applied = applyConfigImport(current, exportOf({ ...base, flowPlan: { ...FLOW, prompt: 'Theirs.' } }))
    expect(applied.flowPlan?.prompt).toBe('Theirs.')

    const reset = applyConfigImport(current, exportOf(base))
    expect(reset.flowPlan).toBeUndefined()
    // Removed, not an undefined key: the next save writes no flow at all.
    expect('flowPlan' in reset).toBe(false)
  })
})
