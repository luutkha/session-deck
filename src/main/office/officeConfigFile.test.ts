import { describe, expect, it } from 'vitest'
import {
  defaultOfficeSettings,
  flowLoadWarnings,
  parseOfficeSettings,
  serializeOfficeSettings,
  validateOfficeSettings
} from './officeConfigFile'
import { DEFAULT_WORKFLOW } from '../../shared/officeWorkflow'
import {
  OFFICE_REMOTE_DEFAULT_PORT,
  type OfficeFlowPlan,
  type OfficeSettingsFile
} from '../../shared/officeTypes'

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

function full(patch: Partial<Record<keyof OfficeSettingsFile, unknown>> = {}): Record<string, unknown> {
  return { ...base, ...patch }
}

describe('officeConfigFile', () => {
  it('defaults: empty paths and model, default developer and workflow, no custom roles or repos, report sound on', () => {
    expect(base.hubRoot).toBe('')
    expect(base.questionHubPath).toBe('')
    expect(base.model).toBe('')
    expect(base.developer).toEqual({ model: '', extraInstructions: '', agent: 'claude' })
    expect(base.templates).toEqual({})
    expect(base.customRoles).toEqual([])
    expect(base.workflow).toEqual(DEFAULT_WORKFLOW)
    expect(base.repoIds).toEqual([])
    expect(base.reportSound).toBe(true)
    expect(base.workflow.approvePlan).toBe(false)
    expect(base.workflow.reviewBeforeLand).toBe(false)
    expect(base.remoteAnswers).toEqual({ enabled: false, port: OFFICE_REMOTE_DEFAULT_PORT })
    expect(base.budget).toEqual({ perTaskUsd: 0, perDayUsd: 0 })
    expect(base.cleanupDevelopers).toBe(true)
    expect(base.workflowPrompt).toBe('')
  })

  it('treats garbage, arrays and null as all defaults', () => {
    for (const raw of [null, 42, 'x', [], true]) {
      expect(parseOfficeSettings(raw)).toEqual(base)
    }
  })

  it('reads an old v1 file (three fields) with defaults for everything new', () => {
    expect(parseOfficeSettings({ version: 1, hubRoot: '  C:\\hubs  ', questionHubPath: 12, model: 'claude-sonnet-4-5' })).toEqual({
      ...base,
      hubRoot: 'C:\\hubs',
      model: 'claude-sonnet-4-5'
    })
  })

  it('refuses paths that are too long or contain a NUL', () => {
    const long = 'a'.repeat(501)
    expect(parseOfficeSettings({ hubRoot: long, questionHubPath: 'ok\0path', model: '' })).toEqual(base)
  })

  it('refuses a model with spaces or other characters', () => {
    expect(parseOfficeSettings({ model: 'claude sonnet' }).model).toBe('')
    expect(parseOfficeSettings({ model: 'x'.repeat(81) }).model).toBe('')
    // D106: OpenCode ids are "provider/model".
    expect(parseOfficeSettings({ model: 'opencode-go/deepseek-v4.1-flash' }).model).toBe('opencode-go/deepseek-v4.1-flash')
    expect(parseOfficeSettings({ model: 'a\b' }).model).toBe('')
    expect(parseOfficeSettings({ model: 'claude-4.1:fast[1m]_x' }).model).toBe('claude-4.1:fast[1m]_x')
  })

  it('keeps the developer config, template overrides and valid custom roles', () => {
    const parsed = parseOfficeSettings({
      developer: { model: 'opus', extraInstructions: '  Write tests.  ' },
      templates: { ba: { title: 'Product Owner', systemPrompt: '' }, nope: { title: 'x' } },
      customRoles: [
        { id: 'custom-qa', title: 'QA', summary: 'Tests', systemPrompt: 'You test.', hubFolder: '../QA', mayAsk: ['techlead', 'bogus'] },
        { id: 'qa', title: 'bad id' },
        { id: 'custom-qa', title: 'duplicate' }
      ]
    })
    expect(parsed.developer).toEqual({ model: 'opus', extraInstructions: 'Write tests.', agent: 'claude' })
    expect(parsed.templates).toEqual({ ba: { title: 'Product Owner' } })
    expect(parsed.customRoles).toEqual([
      { id: 'custom-qa', title: 'QA', summary: 'Tests', systemPrompt: 'You test.', hubFolder: 'qa', mayAsk: ['techlead'] }
    ])
  })

  it('drops workflow entries that name a custom role that does not exist, and the Tech Lead from intake', () => {
    const parsed = parseOfficeSettings({
      version: 3,
      customRoles: [{ id: 'custom-qa', title: 'QA' }],
      workflow: {
        intake: ['techlead', 'ba', 'custom-qa', 'custom-gone'],
        disabledRoles: ['dba', 'techlead'],
        routing: [
          { role: 'custom-qa', keywords: [' Test ', 'test', ''] },
          { role: 'custom-gone', keywords: ['x'] },
          { role: 'sa', keywords: [] }
        ],
        reviewer: 'custom-gone'
      }
    })
    expect(parsed.workflow).toEqual({
      intake: ['ba', 'custom-qa'],
      testBeforeDone: false,
      disabledRoles: ['dba'],
      routing: [{ role: 'custom-qa', keywords: ['test'] }],
      reviewer: '',
      approvePlan: false,
      reviewBeforeLand: false,
      // D120: the new fields default even in a file that predates them.
      autoFlow: true,
      landMode: 'merge',
      autoLand: false,
      maxParallelDevelopers: 0,
      // D145: auto-start backlog defaults on.
      autoStartBacklog: true
    })
  })

  it('D104: reads the plan switch, and an old file without it stays off', () => {
    expect(parseOfficeSettings({ version: 3, workflow: { approvePlan: true } }).workflow.approvePlan).toBe(true)
    expect(parseOfficeSettings({ version: 3, workflow: { approvePlan: 'yes' } }).workflow.approvePlan).toBe(false)
    expect(parseOfficeSettings({ version: 2 }).workflow.approvePlan).toBe(false)
    expect(parseOfficeSettings({ version: 1, hubRoot: '', questionHubPath: '', model: '' }).workflow.approvePlan).toBe(false)
  })

  it('D104: reads the phone page settings, falling back to off on the default port when broken', () => {
    expect(parseOfficeSettings({ remoteAnswers: { enabled: true, port: 5050 } }).remoteAnswers).toEqual({ enabled: true, port: 5050 })
    expect(parseOfficeSettings({ remoteAnswers: {} }).remoteAnswers).toEqual({ enabled: false, port: OFFICE_REMOTE_DEFAULT_PORT })
    expect(parseOfficeSettings({ remoteAnswers: 'on' }).remoteAnswers).toEqual({ enabled: false, port: OFFICE_REMOTE_DEFAULT_PORT })
    for (const port of [1023, 65536, 0, 47821.5, '47821', null, undefined]) {
      expect(parseOfficeSettings({ remoteAnswers: { enabled: true, port } }).remoteAnswers).toEqual({
        enabled: true,
        port: OFFICE_REMOTE_DEFAULT_PORT
      })
    }
    expect(parseOfficeSettings({}).remoteAnswers).toEqual({ enabled: false, port: OFFICE_REMOTE_DEFAULT_PORT })
  })

  it('D105: reads the review-before-merge switch, off for every file written before it', () => {
    expect(parseOfficeSettings({ version: 3, workflow: { reviewBeforeLand: true } }).workflow.reviewBeforeLand).toBe(true)
    expect(parseOfficeSettings({ version: 3, workflow: { reviewBeforeLand: 'yes' } }).workflow.reviewBeforeLand).toBe(false)
    expect(parseOfficeSettings({ version: 2 }).workflow.reviewBeforeLand).toBe(false)
    expect(parseOfficeSettings({ workflow: {} }).workflow.reviewBeforeLand).toBe(false)
  })

  it('D105: reads the spend caps, falling back to 0 (no cap) when absent or broken', () => {
    expect(parseOfficeSettings({ budget: { perTaskUsd: 5, perDayUsd: 25.5 } }).budget).toEqual({ perTaskUsd: 5, perDayUsd: 25.5 })
    expect(parseOfficeSettings({ budget: { perTaskUsd: 0, perDayUsd: 10000 } }).budget).toEqual({
      perTaskUsd: 0,
      perDayUsd: 10000
    })
    expect(parseOfficeSettings({}).budget).toEqual({ perTaskUsd: 0, perDayUsd: 0 })
    expect(parseOfficeSettings({ budget: 'on' }).budget).toEqual({ perTaskUsd: 0, perDayUsd: 0 })
    for (const value of [-1, 10000.5, Number.NaN, Number.POSITIVE_INFINITY, '5', null, undefined]) {
      expect(parseOfficeSettings({ budget: { perTaskUsd: value, perDayUsd: value } }).budget).toEqual({
        perTaskUsd: 0,
        perDayUsd: 0
      })
    }
    // One broken cap does not reset the other one.
    expect(parseOfficeSettings({ budget: { perTaskUsd: 3, perDayUsd: -2 } }).budget).toEqual({ perTaskUsd: 3, perDayUsd: 0 })
  })

  it('D105: cleanup of developers is on unless the file turns it off', () => {
    expect(parseOfficeSettings({}).cleanupDevelopers).toBe(true)
    expect(parseOfficeSettings({ cleanupDevelopers: false }).cleanupDevelopers).toBe(false)
    expect(parseOfficeSettings({ cleanupDevelopers: 'no' }).cleanupDevelopers).toBe(true)
  })

  it('D106: reads the workflow prompt, trimmed at the end only, and old or broken files mean the built-in one', () => {
    expect(parseOfficeSettings({ workflowPrompt: '  Follow the plan.  \n  ' }).workflowPrompt).toBe('  Follow the plan.')
    expect(parseOfficeSettings({ workflowPrompt: '   ' }).workflowPrompt).toBe('')
    expect(parseOfficeSettings({ workflowPrompt: 42 }).workflowPrompt).toBe('')
    expect(parseOfficeSettings({ workflowPrompt: 'x'.repeat(20001) }).workflowPrompt).toBe('')
    expect(parseOfficeSettings({ version: 3 }).workflowPrompt).toBe('')
    expect(parseOfficeSettings({ workflowPrompt: 'x'.repeat(20000) }).workflowPrompt).toHaveLength(20000)
  })

  it('D106/D107: reads the developer agent, defaulting to Claude for an old or unknown value', () => {
    expect(parseOfficeSettings({ developer: { model: '', extraInstructions: '', agent: 'opencode' } }).developer.agent).toBe(
      'opencode'
    )
    expect(parseOfficeSettings({ developer: { model: '', extraInstructions: '', agent: 'cursor' } }).developer.agent).toBe(
      'cursor'
    )
    expect(parseOfficeSettings({ developer: { model: '', extraInstructions: '' } }).developer.agent).toBe('claude')
    expect(parseOfficeSettings({ developer: { model: '', extraInstructions: '', agent: 'gemini' } }).developer.agent).toBe(
      'claude'
    )
    expect(parseOfficeSettings({ version: 3 }).developer).toEqual({ model: '', extraInstructions: '', agent: 'claude' })
    expect(parseOfficeSettings({ developer: { model: 'opus', extraInstructions: '', agent: 'gemini' } }).developer).toEqual({
      model: 'opus',
      extraInstructions: '',
      agent: 'claude'
    })
    // D107: a Cursor bracket form keeps its '='.
    expect(
      parseOfficeSettings({
        developer: { model: 'claude-opus-4-8[context=1m]', extraInstructions: '', agent: 'cursor' }
      }).developer
    ).toEqual({ model: 'claude-opus-4-8[context=1m]', extraInstructions: '', agent: 'cursor' })
    // Even a hand-built object is written with the agent the office will use.
    const text = serializeOfficeSettings({ ...base, developer: { model: '', extraInstructions: '' } })
    expect(JSON.parse(text).developer.agent).toBe('claude')
  })

  it('D108: reads the agent and model of template overrides and custom roles; a bad value is dropped', () => {
    const parsed = parseOfficeSettings({
      templates: {
        ba: { title: 'Product Owner', agent: 'opencode', model: '  anthropic/claude-sonnet-4-5  ' },
        sa: { agent: 'gemini', model: 'bad model' },
        dba: { model: 'claude-opus-4-8[context=1m]' }
      },
      customRoles: [
        { id: 'custom-qa', title: 'QA', agent: 'cursor', model: ' claude-opus-4-8[context=1m] ' },
        { id: 'custom-ux', title: 'UX', agent: 'gemini', model: 'bad model' }
      ]
    })
    expect(parsed.templates).toEqual({
      ba: { title: 'Product Owner', agent: 'opencode', model: 'anthropic/claude-sonnet-4-5' },
      dba: { model: 'claude-opus-4-8[context=1m]' }
    })
    expect(parsed.customRoles).toEqual([
      {
        id: 'custom-qa',
        title: 'QA',
        summary: '',
        systemPrompt: '',
        hubFolder: 'custom-qa',
        mayAsk: ['techlead'],
        agent: 'cursor',
        model: 'claude-opus-4-8[context=1m]'
      },
      { id: 'custom-ux', title: 'UX', summary: '', systemPrompt: '', hubFolder: 'custom-ux', mayAsk: ['techlead'] }
    ])
    // D108: a file written before agents existed is still valid.
    expect(parseOfficeSettings({ version: 3, templates: { ba: { title: 'Product Owner' } } }).templates).toEqual({
      ba: { title: 'Product Owner' }
    })
  })

  it('D108: serializes the template and custom role agents and models, and reads them back', () => {
    const settings: OfficeSettingsFile = {
      ...base,
      templates: { ba: { agent: 'opencode', model: 'anthropic/claude-sonnet-4-5' } },
      customRoles: [
        {
          id: 'custom-qa',
          title: 'QA',
          summary: '',
          systemPrompt: '',
          hubFolder: 'qa',
          mayAsk: ['techlead'],
          agent: 'cursor',
          model: 'claude-opus-4-8[context=1m]'
        }
      ]
    }
    const text = serializeOfficeSettings(settings)
    expect(text).toContain('"agent": "opencode"')
    expect(text).toContain('"agent": "cursor"')
    expect(parseOfficeSettings(JSON.parse(text))).toEqual(settings)
  })

  it('D108: validate accepts template and custom role agents and models, naming the role when broken', () => {
    const saved = validateOfficeSettings(
      full({
        templates: { ba: { agent: 'opencode', model: ' anthropic/claude-sonnet-4-5 ' } },
        customRoles: [{ id: 'custom-qa', title: 'QA', agent: 'cursor', model: 'claude-opus-4-8[context=1m]' }]
      })
    )
    expect(saved.templates).toEqual({ ba: { agent: 'opencode', model: 'anthropic/claude-sonnet-4-5' } })
    expect(saved.customRoles).toEqual([
      {
        id: 'custom-qa',
        title: 'QA',
        summary: '',
        systemPrompt: '',
        hubFolder: 'custom-qa',
        mayAsk: ['techlead'],
        agent: 'cursor',
        model: 'claude-opus-4-8[context=1m]'
      }
    ])
    // An absent agent/model is the default, not an error.
    expect(validateOfficeSettings(full({ templates: { ba: { title: 'PO' } } })).templates).toEqual({
      ba: { title: 'PO' }
    })

    expect(() => validateOfficeSettings(full({ templates: { ba: { agent: 'gemini' } } }))).toThrow(
      /Invalid template agent for ba/
    )
    expect(() => validateOfficeSettings(full({ templates: { sa: { model: 'bad model' } } }))).toThrow(
      /Invalid template model for sa/
    )
    expect(() =>
      validateOfficeSettings(full({ customRoles: [{ id: 'custom-qa', title: 'QA', agent: 'gemini' }] }))
    ).toThrow(/Invalid agent for custom role "QA"/)
    expect(() =>
      validateOfficeSettings(full({ customRoles: [{ id: 'custom-qa', title: 'QA', model: 'bad model' }] }))
    ).toThrow(/Invalid model for custom role "QA"/)
  })

  it('D103: a pre-v3 file with the old default intake becomes "Tech Lead decides" and gains the Tester rule', () => {
    const parsed = parseOfficeSettings({ version: 2, workflow: { intake: ['ba', 'sa', 'dba'], routing: [{ role: 'sa', keywords: ['aws'] }] } })
    expect(parsed.workflow.intake).toEqual([])
    expect(parsed.workflow.routing.map((rule) => rule.role)).toEqual(['sa', 'tester'])
    expect(parsed.workflow.testBeforeDone).toBe(false)
  })

  it('D103: a chosen intake, a v3 file and an IPC save are never migrated', () => {
    expect(parseOfficeSettings({ version: 2, workflow: { intake: ['sa'] } }).workflow.intake).toEqual(['sa'])
    expect(parseOfficeSettings({ version: 3, workflow: { intake: ['ba', 'sa', 'dba'], routing: [] } }).workflow).toMatchObject({
      intake: ['ba', 'sa', 'dba'],
      routing: []
    })
    const saved = validateOfficeSettings(full({ workflow: { ...DEFAULT_WORKFLOW, intake: ['ba', 'sa', 'dba'], routing: [], testBeforeDone: true } }))
    expect(saved.workflow).toMatchObject({ intake: ['ba', 'sa', 'dba'], routing: [], testBeforeDone: true })
  })

  it('keeps unique repo ids and the report sound flag', () => {
    const parsed = parseOfficeSettings({ repoIds: ['a', ' a ', '', 3, 'b'], reportSound: false })
    expect(parsed.repoIds).toEqual(['a', 'b'])
    expect(parsed.reportSound).toBe(false)
  })

  it('round-trips through versioned 2-space JSON with a trailing newline', () => {
    const settings: OfficeSettingsFile = {
      ...base,
      hubRoot: 'C:\\hubs',
      model: 'claude-sonnet-4-5',
      developer: { model: 'opus', extraInstructions: 'Write tests.', agent: 'opencode' },
      customRoles: [{ id: 'custom-ux', title: 'UX', summary: '', systemPrompt: '', hubFolder: 'custom-ux', mayAsk: ['techlead'] }],
      repoIds: ['r1'],
      workflow: { ...DEFAULT_WORKFLOW, approvePlan: true, reviewBeforeLand: true },
      remoteAnswers: { enabled: true, port: 5050 },
      budget: { perTaskUsd: 5, perDayUsd: 25 },
      cleanupDevelopers: false,
      workflowPrompt: '  Review first.\nAsk when unsure.  '
    }
    const text = serializeOfficeSettings(settings)
    expect(text.endsWith('\n')).toBe(true)
    expect(text).toContain('"version": 3')
    expect(text).toContain('"approvePlan": true')
    expect(text).toContain('"reviewBeforeLand": true')
    expect(text).toContain('"remoteAnswers"')
    expect(text).toContain('"budget"')
    expect(text).toContain('"cleanupDevelopers": false')
    expect(text).toContain('"workflowPrompt"')
    expect(text).toContain('"agent": "opencode"')
    expect(parseOfficeSettings(JSON.parse(text))).toEqual({
      ...settings,
      workflowPrompt: '  Review first.\nAsk when unsure.'
    })
  })

  it('validate returns the normalised settings for a good object', () => {
    expect(validateOfficeSettings(full({ hubRoot: ' C:\\hubs ', model: ' sonnet ' }))).toEqual({
      ...base,
      hubRoot: 'C:\\hubs',
      model: 'sonnet'
    })
  })

  it('validate throws for a non-object, missing key, extra key or wrong value', () => {
    expect(() => validateOfficeSettings(null)).toThrow(/object/)
    expect(() => validateOfficeSettings({ hubRoot: '', questionHubPath: '', model: '' })).toThrow(/missing: developer/)
    expect(() => validateOfficeSettings(full({ extra: '' } as never))).toThrow(/unknown keys: extra/)
    expect(() => validateOfficeSettings(full({ hubRoot: 1 }))).toThrow(/hub root/)
    expect(() => validateOfficeSettings(full({ model: 'bad model' }))).toThrow(/model/)
    expect(() => validateOfficeSettings(full({ questionHubPath: 'a\0b' }))).toThrow(/NUL/)
    expect(() => validateOfficeSettings(full({ developer: { model: 'bad model', extraInstructions: '' } }))).toThrow(/developer model/)
    expect(() => validateOfficeSettings(full({ customRoles: [{ id: 'qa', title: 'QA' }] }))).toThrow(/custom-qa/)
    expect(() => validateOfficeSettings(full({ reportSound: 'yes' }))).toThrow(/reportSound/)
  })

  it('D104: validate throws for a bad phone page setting, and accepts a good one', () => {
    const saved = validateOfficeSettings(full({ remoteAnswers: { enabled: true, port: 5050 } }))
    expect(saved.remoteAnswers).toEqual({ enabled: true, port: 5050 })
    expect(validateOfficeSettings(full({ workflow: { ...DEFAULT_WORKFLOW, approvePlan: true } })).workflow.approvePlan).toBe(true)

    expect(() => validateOfficeSettings(full({ remoteAnswers: { enabled: true, port: 80 } }))).toThrow(/port/)
    expect(() => validateOfficeSettings(full({ remoteAnswers: { enabled: true, port: 70000 } }))).toThrow(/port/)
    expect(() => validateOfficeSettings(full({ remoteAnswers: { enabled: true, port: 5050.5 } }))).toThrow(/port/)
    expect(() => validateOfficeSettings(full({ remoteAnswers: { enabled: 'yes', port: 5050 } }))).toThrow(/enabled/)
    expect(() => validateOfficeSettings(full({ remoteAnswers: 'on' }))).toThrow(/Remote answers/)
    const withoutRemote = full()
    delete withoutRemote.remoteAnswers
    expect(() => validateOfficeSettings(withoutRemote)).toThrow(/missing: remoteAnswers/)
  })

  it('D105: validate throws for a broken budget or cleanup switch, and accepts good ones', () => {
    const saved = validateOfficeSettings(
      full({
        budget: { perTaskUsd: 5, perDayUsd: 20 },
        cleanupDevelopers: false,
        workflow: { ...DEFAULT_WORKFLOW, reviewBeforeLand: true }
      })
    )
    expect(saved.budget).toEqual({ perTaskUsd: 5, perDayUsd: 20 })
    expect(saved.cleanupDevelopers).toBe(false)
    expect(saved.workflow.reviewBeforeLand).toBe(true)

    expect(() => validateOfficeSettings(full({ budget: { perTaskUsd: -1, perDayUsd: 0 } }))).toThrow(/per-task budget/)
    expect(() => validateOfficeSettings(full({ budget: { perTaskUsd: 0, perDayUsd: 10001 } }))).toThrow(/per-day budget/)
    expect(() => validateOfficeSettings(full({ budget: { perTaskUsd: '5', perDayUsd: 0 } }))).toThrow(/per-task budget/)
    expect(() => validateOfficeSettings(full({ budget: 'on' }))).toThrow(/Budget/)
    expect(() => validateOfficeSettings(full({ cleanupDevelopers: 'yes' }))).toThrow(/cleanupDevelopers/)
    const withoutBudget = full()
    delete withoutBudget.budget
    expect(() => validateOfficeSettings(withoutBudget)).toThrow(/missing: budget/)
  })

  it('D106/D107: validate accepts the workflow prompt and the developer agents, and refuses broken ones', () => {
    const saved = validateOfficeSettings(
      full({ workflowPrompt: '  Review first.  ', developer: { model: '', extraInstructions: '', agent: 'opencode' } })
    )
    expect(saved.workflowPrompt).toBe('  Review first.')
    expect(saved.developer.agent).toBe('opencode')
    expect(
      validateOfficeSettings(
        full({ developer: { model: 'claude-opus-4-8[context=1m]', extraInstructions: '', agent: 'cursor' } })
      ).developer
    ).toEqual({ model: 'claude-opus-4-8[context=1m]', extraInstructions: '', agent: 'cursor' })
    // An absent agent is Claude, not an error.
    expect(validateOfficeSettings(full({ developer: { model: '', extraInstructions: '' } })).developer.agent).toBe('claude')
    expect(validateOfficeSettings(full({ workflowPrompt: 'x'.repeat(20000) })).workflowPrompt).toHaveLength(20000)

    expect(() => validateOfficeSettings(full({ workflowPrompt: 'x'.repeat(20001) }))).toThrow(/workflow prompt/)
    expect(() => validateOfficeSettings(full({ workflowPrompt: 42 }))).toThrow(/workflow prompt/)
    expect(() =>
      validateOfficeSettings(full({ developer: { model: '', extraInstructions: '', agent: 'gemini' } }))
    ).toThrow(/developer agent/)
    const withoutPrompt = full()
    delete withoutPrompt.workflowPrompt
    expect(() => validateOfficeSettings(withoutPrompt)).toThrow(/missing: workflowPrompt/)
  })

  it('D120: reads the flow fields, falling back to their defaults when absent or bad', () => {
    const parsed = parseOfficeSettings({
      version: 3,
      workflow: { autoFlow: false, landMode: 'pr', autoLand: true, maxParallelDevelopers: 3 }
    })
    expect(parsed.workflow).toMatchObject({ autoFlow: false, landMode: 'pr', autoLand: true, maxParallelDevelopers: 3 })

    // An old file, an IPC save or a broken value gets the D120 defaults (auto flow on, local merge, no auto-land, no cap).
    expect(parseOfficeSettings({ version: 3 }).workflow).toMatchObject({
      autoFlow: true,
      landMode: 'merge',
      autoLand: false,
      maxParallelDevelopers: 0,
      autoStartBacklog: true
    })
    for (const value of ['yes', 3, null]) {
      expect(parseOfficeSettings({ workflow: { autoFlow: value } }).workflow.autoFlow).toBe(true)
      expect(parseOfficeSettings({ workflow: { autoLand: value } }).workflow.autoLand).toBe(false)
      expect(parseOfficeSettings({ workflow: { autoStartBacklog: value } }).workflow.autoStartBacklog).toBe(true)
    }
    expect(parseOfficeSettings({ workflow: { landMode: 'squash' } }).workflow.landMode).toBe('merge')
    for (const value of [-1, 21, 2.5, '3', Number.NaN, null]) {
      expect(parseOfficeSettings({ workflow: { maxParallelDevelopers: value } }).workflow.maxParallelDevelopers).toBe(0)
    }
  })

  it('D120: reads template and custom role effort, dropping a bad value (absent = the agent default)', () => {
    const parsed = parseOfficeSettings({
      templates: {
        ba: { effort: 'low' },
        sa: { effort: '' },
        dba: { effort: 'turbo' }
      },
      customRoles: [
        { id: 'custom-qa', title: 'QA', effort: 'max' },
        { id: 'custom-ux', title: 'UX', effort: 'turbo' }
      ]
    })
    expect(parsed.templates).toEqual({ ba: { effort: 'low' }, sa: { effort: '' } })
    expect(parsed.customRoles[0]).toMatchObject({ id: 'custom-qa', effort: 'max' })
    expect(parsed.customRoles[1]).not.toHaveProperty('effort')
  })

  it('D120: reads repoCommands, dropping a broken entry or field and bad copy paths', () => {
    const parsed = parseOfficeSettings({
      repoCommands: {
        shop: {
          test: '  npm test  ',
          build: 'npm run build',
          setup: 'npm ci',
          copyFiles: ['.env', 'config/local.json', '/abs', 'C:\\x', '../outside', 'a/../b', 3, '.env']
        },
        gone: 'nope',
        '': { test: 'x' },
        long: { test: 'x'.repeat(1001) }
      }
    })
    expect(parsed.repoCommands).toEqual({
      shop: {
        test: 'npm test',
        build: 'npm run build',
        setup: 'npm ci',
        copyFiles: ['.env', 'config/local.json']
      },
      // A too-long command is a bad field: '' (not a cut command).
      long: { test: '', build: '', setup: '', copyFiles: [] }
    })
    expect(parseOfficeSettings({}).repoCommands).toEqual({})
    expect(parseOfficeSettings({ repoCommands: 'on' }).repoCommands).toEqual({})
    // At most 20 copy paths.
    const many = Array.from({ length: 25 }, (_, index) => `file-${index}.env`)
    const capped = parseOfficeSettings({ repoCommands: { r: { copyFiles: many } } }).repoCommands
    expect(capped?.r?.copyFiles?.length).toBe(20)
  })

  it('D120: reads the Jira guide (trimmed, over the cap means off) and auto-continue after a restart', () => {
    expect(parseOfficeSettings({ jiraGuide: '  Use gh to read the ticket.  ' }).jiraGuide).toBe('Use gh to read the ticket.')
    expect(parseOfficeSettings({ jiraGuide: 'x'.repeat(4000) }).jiraGuide).toHaveLength(4000)
    expect(parseOfficeSettings({ jiraGuide: 'x'.repeat(4001) }).jiraGuide).toBe('')
    expect(parseOfficeSettings({ jiraGuide: 42 }).jiraGuide).toBe('')
    expect(parseOfficeSettings({}).jiraGuide).toBe('')

    expect(parseOfficeSettings({ autoContinueAfterRestart: true }).autoContinueAfterRestart).toBe(true)
    expect(parseOfficeSettings({ autoContinueAfterRestart: 'yes' }).autoContinueAfterRestart).toBe(false)
    expect(parseOfficeSettings({}).autoContinueAfterRestart).toBe(false)
  })

  it('D120: validate accepts the new settings and refuses broken ones, naming the field', () => {
    const saved = validateOfficeSettings(
      full({
        workflow: { ...DEFAULT_WORKFLOW, autoFlow: false, landMode: 'pr', autoLand: true, maxParallelDevelopers: 4 },
        templates: { ba: { effort: 'low' } },
        customRoles: [{ id: 'custom-qa', title: 'QA', effort: 'max' }],
        repoCommands: {
          shop: { test: 'npm test', build: '', setup: '', copyFiles: ['.env'] }
        },
        jiraGuide: '  Use gh.  ',
        autoContinueAfterRestart: true
      })
    )
    expect(saved.workflow).toMatchObject({ autoFlow: false, landMode: 'pr', autoLand: true, maxParallelDevelopers: 4 })
    expect(saved.templates).toEqual({ ba: { effort: 'low' } })
    expect(saved.customRoles[0]).toMatchObject({ id: 'custom-qa', effort: 'max' })
    expect(saved.repoCommands).toEqual({
      shop: { test: 'npm test', build: '', setup: '', copyFiles: ['.env'] }
    })
    expect(saved.jiraGuide).toBe('Use gh.')
    expect(saved.autoContinueAfterRestart).toBe(true)

    // An old caller that does not send the optional keys still saves (they default).
    const withoutOptional = full()
    delete withoutOptional.repoCommands
    delete withoutOptional.jiraGuide
    delete withoutOptional.autoContinueAfterRestart
    expect(validateOfficeSettings(withoutOptional).repoCommands).toEqual({})

    expect(() => validateOfficeSettings(full({ workflow: { ...DEFAULT_WORKFLOW, autoFlow: 'yes' } }))).toThrow(
      /autoFlow/
    )
    expect(() => validateOfficeSettings(full({ workflow: { ...DEFAULT_WORKFLOW, landMode: 'squash' } }))).toThrow(
      /land mode/
    )
    expect(() => validateOfficeSettings(full({ workflow: { ...DEFAULT_WORKFLOW, autoLand: 1 } }))).toThrow(/autoLand/)
    expect(() =>
      validateOfficeSettings(full({ workflow: { ...DEFAULT_WORKFLOW, maxParallelDevelopers: 2.5 } }))
    ).toThrow('maxParallelDevelopers must be a whole number from 0 to 20.')
    expect(() => validateOfficeSettings(full({ templates: { ba: { effort: 'turbo' } } }))).toThrow(
      /Invalid template effort for ba/
    )
    expect(() =>
      validateOfficeSettings(full({ customRoles: [{ id: 'custom-qa', title: 'QA', effort: 'turbo' }] }))
    ).toThrow(/Invalid effort for custom role "QA"/)

    expect(() => validateOfficeSettings(full({ repoCommands: 'on' }))).toThrow(/repoCommands/)
    expect(() => validateOfficeSettings(full({ repoCommands: { '': { test: '' } } }))).toThrow(/repo id/)
    expect(() => validateOfficeSettings(full({ repoCommands: { shop: 'nope' } }))).toThrow(/repo "shop"/)
    expect(() =>
      validateOfficeSettings(full({ repoCommands: { shop: { test: 'x'.repeat(1001), build: '', setup: '', copyFiles: [] } } }))
    ).toThrow(/test command for repo "shop"/)
    expect(() =>
      validateOfficeSettings(full({ repoCommands: { shop: { test: '', build: '', setup: '', copyFiles: '../x' } } }))
    ).toThrow(/copyFiles for repo "shop"/)
    expect(() =>
      validateOfficeSettings(full({ repoCommands: { shop: { test: '', build: '', setup: '', copyFiles: ['C:\\x'] } } }))
    ).toThrow(/copyFiles path for repo "shop"/)
    expect(() =>
      validateOfficeSettings(full({ repoCommands: { shop: { test: '', build: '', setup: '', copyFiles: Array(21).fill('a') } } }))
    ).toThrow(/at most 20 paths/)
    expect(() => validateOfficeSettings(full({ jiraGuide: 'x'.repeat(4001) }))).toThrow(/Jira guide/)
    expect(() => validateOfficeSettings(full({ jiraGuide: 42 }))).toThrow(/Jira guide/)
    expect(() => validateOfficeSettings(full({ autoContinueAfterRestart: 'yes' }))).toThrow(/autoContinueAfterRestart/)
  })

  it('D143: keeps the Auto recovery switches that were set (absent = on) and refuses a bad one', () => {
    expect(parseOfficeSettings({}).recovery).toBeUndefined()
    expect(parseOfficeSettings({ recovery: { hangCheck: false, bogus: true } }).recovery).toEqual({ hangCheck: false })
    expect(validateOfficeSettings(full({ recovery: { quietPmRound: false } })).recovery).toEqual({ quietPmRound: false })
    expect(() => validateOfficeSettings(full({ recovery: { quietPmRound: 'no' } }))).toThrow(/quietPmRound/)
    expect(() => validateOfficeSettings(full({ recovery: { nope: true } }))).toThrow(/Unknown Auto recovery switch/)
  })

  it('D121: reads the person’s flow, dropping a plan this build cannot run', () => {
    expect(parseOfficeSettings({}).flowPlan).toBeUndefined()
    expect(parseOfficeSettings({ flowPlan: FLOW }).flowPlan).toEqual(FLOW)
    // asFlowPlan fills a missing compile time instead of refusing the plan.
    const { compiledAt: _time, ...withoutTime } = FLOW
    expect(parseOfficeSettings({ flowPlan: withoutTime }, { migrate: true, now: 777 }).flowPlan?.compiledAt).toBe(777)

    // A plan whose route names a custom role is known only while the same file carries that role.
    const customPlan = {
      ...FLOW,
      routes: [
        { ...FLOW.routes[0], steps: [{ kind: 'advise', role: 'custom-qa' }, { kind: 'develop' }, { kind: 'report' }] }
      ],
      defaultRouteId: ''
    }
    const customRoles = [{ id: 'custom-qa', title: 'QA' }]
    expect(parseOfficeSettings({ flowPlan: customPlan, customRoles }).flowPlan?.routes[0].steps[0].role).toBe('custom-qa')
    expect(parseOfficeSettings({ flowPlan: customPlan }).flowPlan).toBeUndefined()

    // A broken plan is dropped, never a broken Office: the built-in flow applies.
    expect(parseOfficeSettings({ flowPlan: { ...FLOW, routes: [] } }).flowPlan).toBeUndefined()
    expect(parseOfficeSettings({ flowPlan: { ...FLOW, routes: 'none' } }).flowPlan).toBeUndefined()
    expect(parseOfficeSettings({ flowPlan: 'mine' }).flowPlan).toBeUndefined()
    expect(parseOfficeSettings({ flowPlan: null }).flowPlan).toBeUndefined()
  })

  it('D121: validate saves the flow and refuses a broken one with "Your flow:" and its own reason', () => {
    const saved = validateOfficeSettings(full({ flowPlan: { ...FLOW, prompt: '  Mine.  ' } }))
    expect(saved.flowPlan?.prompt).toBe('Mine.')
    expect(saved.flowPlan?.compiledAt).toBe(500)
    // Absent is fine: the built-in flow (and flowPlan is a known key, not an "unknown key").
    expect(validateOfficeSettings(full()).flowPlan).toBeUndefined()

    expect(() => validateOfficeSettings(full({ flowPlan: { ...FLOW, routes: [] } }))).toThrow(
      'Your flow: The flow needs 1 to 12 routes.'
    )
    expect(() =>
      validateOfficeSettings(
        full({
          flowPlan: {
            ...FLOW,
            routes: [{ ...FLOW.routes[0], steps: [{ kind: 'develop' }, { kind: 'develop' }] }]
          }
        })
      )
    ).toThrow('Your flow: Route "feature": a build route needs exactly one "develop" step.')

    // A custom role the save itself carries is a valid adviser; without it the same plan is refused.
    const customPlan = {
      ...FLOW,
      routes: [
        { ...FLOW.routes[0], steps: [{ kind: 'advise', role: 'custom-qa' }, { kind: 'develop' }, { kind: 'report' }] }
      ],
      defaultRouteId: ''
    }
    expect(
      validateOfficeSettings(full({ flowPlan: customPlan, customRoles: [{ id: 'custom-qa', title: 'QA' }] })).flowPlan?.routes[0]
        .steps[0].role
    ).toBe('custom-qa')
    expect(() => validateOfficeSettings(full({ flowPlan: customPlan }))).toThrow(
      'Your flow: Step 1 of route "feature": role must be an adviser of this office.'
    )
  })

  it('D121: writes the flow to the file and reads it back; a file without one has no flow at all', () => {
    const text = serializeOfficeSettings({ ...base, flowPlan: FLOW })
    expect(text).toContain('"flowPlan"')
    expect(parseOfficeSettings(JSON.parse(text))).toEqual({ ...base, flowPlan: FLOW })
    expect(serializeOfficeSettings(base)).not.toContain('"flowPlan"')
  })

  it('D122: reads the flow leniently, so one bad route is dropped alone and the warnings say which', () => {
    const duplicateRoute = { ...FLOW.routes[0] }
    const raw = { flowPlan: { ...FLOW, version: 4, routes: [FLOW.routes[0], duplicateRoute] } }
    const parsed = parseOfficeSettings(raw)
    expect(parsed.flowPlan?.routes.map((route) => route.id)).toEqual(['feature'])
    expect(parsed.flowPlan?.version).toBe(4)
    expect(flowLoadWarnings(raw)).toEqual([
      { routeId: 'feature', text: 'Route "feature" was dropped: Route "feature": another route already uses this id.' }
    ])

    // A default route that was dropped becomes '' with a warning; the other routes stay.
    const missingDefault = { flowPlan: { ...FLOW, defaultRouteId: 'gone' } }
    expect(parseOfficeSettings(missingDefault).flowPlan?.defaultRouteId).toBe('')
    expect(flowLoadWarnings(missingDefault)).toEqual([
      { text: 'The default route "gone" does not exist; tasks that match no route use the built-in flow.' }
    ])

    // No usable route at all is no plan, with its own warning; no flow means no warning.
    const allBad = { flowPlan: { ...FLOW, routes: [{ ...FLOW.routes[0], steps: [] }] } }
    expect(parseOfficeSettings(allBad).flowPlan).toBeUndefined()
    expect(flowLoadWarnings(allBad)).toEqual([
      { routeId: 'feature', text: 'Route "feature" was dropped: Route "feature": steps must be a list of 1 to 16 steps.' },
      { text: 'No route could be used; tasks fall back to the built-in flow.' }
    ])
    expect(flowLoadWarnings({})).toEqual([])
    expect(flowLoadWarnings(null)).toEqual([])
    expect(flowLoadWarnings('nope')).toEqual([])
  })

  it('D122: reads the risk and small-task workflow fields, dropping a bad value alone and keeping absent absent', () => {
    const parsed = parseOfficeSettings({
      workflow: {
        riskGate: false,
        riskPatterns: [' db/** ', 'auth/**', '', 'db/**', 3, 'x'.repeat(201)],
        reviewerRunsCode: false,
        smallTaskModel: '  claude-haiku  ',
        smallTaskEffort: 'low'
      }
    })
    expect(parsed.workflow.riskGate).toBe(false)
    expect(parsed.workflow.riskPatterns).toEqual(['db/**', 'auth/**'])
    expect(parsed.workflow.reviewerRunsCode).toBe(false)
    expect(parsed.workflow.smallTaskModel).toBe('claude-haiku')
    expect(parsed.workflow.smallTaskEffort).toBe('low')

    // Each bad value falls away on its own; the rest of the workflow is untouched.
    const broken = parseOfficeSettings({
      workflow: {
        riskGate: 'yes',
        riskPatterns: 'db/**',
        reviewerRunsCode: 1,
        smallTaskModel: 42,
        smallTaskEffort: 'turbo'
      }
    }).workflow
    for (const key of ['riskGate', 'riskPatterns', 'reviewerRunsCode', 'smallTaskModel', 'smallTaskEffort']) {
      expect(broken).not.toHaveProperty(key)
    }
    expect(broken.testBeforeDone).toBe(DEFAULT_WORKFLOW.testBeforeDone)

    // An old file has none of them; at most 30 extra patterns are kept.
    const plain = parseOfficeSettings({ workflow: {} }).workflow
    for (const key of ['riskGate', 'riskPatterns', 'reviewerRunsCode', 'smallTaskModel', 'smallTaskEffort']) {
      expect(plain).not.toHaveProperty(key)
    }
    const many = Array.from({ length: 35 }, (_, index) => `area-${index}/**`)
    expect(parseOfficeSettings({ workflow: { riskPatterns: many } }).workflow.riskPatterns).toHaveLength(30)
  })

  it('D122: validate saves the risk and small-task fields, and refuses a bad one with a plain message', () => {
    const saved = validateOfficeSettings(
      full({
        workflow: {
          ...DEFAULT_WORKFLOW,
          riskGate: false,
          riskPatterns: [' db/migrations/** ', 'auth/**'],
          reviewerRunsCode: false,
          smallTaskModel: '  claude-haiku  ',
          smallTaskEffort: 'low'
        }
      })
    )
    expect(saved.workflow).toMatchObject({
      riskGate: false,
      riskPatterns: ['db/migrations/**', 'auth/**'],
      reviewerRunsCode: false,
      smallTaskModel: 'claude-haiku',
      smallTaskEffort: 'low'
    })
    // Absent stays absent, and '' is a real effort (the agent's default).
    const plain = validateOfficeSettings(full()).workflow
    for (const key of ['riskGate', 'riskPatterns', 'reviewerRunsCode', 'smallTaskModel', 'smallTaskEffort']) {
      expect(plain).not.toHaveProperty(key)
    }
    expect(validateOfficeSettings(full({ workflow: { ...DEFAULT_WORKFLOW, smallTaskEffort: '' } })).workflow.smallTaskEffort).toBe(
      ''
    )

    expect(() => validateOfficeSettings(full({ workflow: { ...DEFAULT_WORKFLOW, riskGate: 'yes' } }))).toThrow(/riskGate/)
    expect(() => validateOfficeSettings(full({ workflow: { ...DEFAULT_WORKFLOW, reviewerRunsCode: 1 } }))).toThrow(
      /reviewerRunsCode/
    )
    expect(() => validateOfficeSettings(full({ workflow: { ...DEFAULT_WORKFLOW, riskPatterns: 'db/**' } }))).toThrow(
      /extra risky paths/
    )
    expect(() =>
      validateOfficeSettings(full({ workflow: { ...DEFAULT_WORKFLOW, riskPatterns: Array(31).fill('db/**') } }))
    ).toThrow(/at most 30 patterns/)
    for (const pattern of ['', '   ', 'x'.repeat(201), 3]) {
      expect(() => validateOfficeSettings(full({ workflow: { ...DEFAULT_WORKFLOW, riskPatterns: [pattern] } }))).toThrow(
        /1 to 200 characters/
      )
    }
    expect(() => validateOfficeSettings(full({ workflow: { ...DEFAULT_WORKFLOW, smallTaskModel: 42 } }))).toThrow(
      /small-task model/
    )
    expect(() =>
      validateOfficeSettings(full({ workflow: { ...DEFAULT_WORKFLOW, smallTaskModel: 'x'.repeat(101) } }))
    ).toThrow(/small-task model/)
    expect(() => validateOfficeSettings(full({ workflow: { ...DEFAULT_WORKFLOW, smallTaskEffort: 'turbo' } }))).toThrow(
      /small-task effort/
    )
  })

  it('D122: validate keeps the flow plan version on save, and still refuses a broken flow strictly', () => {
    const saved = validateOfficeSettings(full({ flowPlan: { ...FLOW, version: 7 } }))
    expect(saved.flowPlan?.version).toBe(7)
    const text = serializeOfficeSettings(saved)
    expect(JSON.parse(text).flowPlan.version).toBe(7)
    expect(parseOfficeSettings(JSON.parse(text)).flowPlan?.version).toBe(7)

    expect(() => validateOfficeSettings(full({ flowPlan: { ...FLOW, routes: [] } }))).toThrow(
      'Your flow: The flow needs 1 to 12 routes.'
    )
  })
})
