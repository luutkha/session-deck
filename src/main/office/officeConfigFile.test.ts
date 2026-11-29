import { describe, expect, it } from 'vitest'
import {
  defaultOfficeSettings,
  parseOfficeSettings,
  serializeOfficeSettings,
  validateOfficeSettings
} from './officeConfigFile'
import { DEFAULT_WORKFLOW } from '../../shared/officeWorkflow'
import { OFFICE_REMOTE_DEFAULT_PORT, type OfficeSettingsFile } from '../../shared/officeTypes'

const base = defaultOfficeSettings()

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
      reviewBeforeLand: false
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
})
