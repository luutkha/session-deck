import { describe, expect, it } from 'vitest'
import {
  defaultOfficeSettings,
  parseOfficeSettings,
  serializeOfficeSettings,
  validateOfficeSettings
} from './officeConfigFile'
import { DEFAULT_WORKFLOW } from '../../shared/officeWorkflow'
import type { OfficeSettingsFile } from '../../shared/officeTypes'

const base = defaultOfficeSettings()

function full(patch: Partial<Record<keyof OfficeSettingsFile, unknown>> = {}): Record<string, unknown> {
  return { ...base, ...patch }
}

describe('officeConfigFile', () => {
  it('defaults: empty paths and model, default developer and workflow, no custom roles or repos, report sound on', () => {
    expect(base.hubRoot).toBe('')
    expect(base.questionHubPath).toBe('')
    expect(base.model).toBe('')
    expect(base.developer).toEqual({ model: '', extraInstructions: '' })
    expect(base.templates).toEqual({})
    expect(base.customRoles).toEqual([])
    expect(base.workflow).toEqual(DEFAULT_WORKFLOW)
    expect(base.repoIds).toEqual([])
    expect(base.reportSound).toBe(true)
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
    expect(parseOfficeSettings({ model: 'anthropic/claude' }).model).toBe('')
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
    expect(parsed.developer).toEqual({ model: 'opus', extraInstructions: 'Write tests.' })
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
      reviewer: ''
    })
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
      customRoles: [{ id: 'custom-ux', title: 'UX', summary: '', systemPrompt: '', hubFolder: 'custom-ux', mayAsk: ['techlead'] }],
      repoIds: ['r1']
    }
    const text = serializeOfficeSettings(settings)
    expect(text.endsWith('\n')).toBe(true)
    expect(text).toContain('"version": 3')
    expect(parseOfficeSettings(JSON.parse(text))).toEqual(settings)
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
})
