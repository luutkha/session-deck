import { describe, expect, it } from 'vitest'
import {
  defaultOfficeSettings,
  parseOfficeSettings,
  serializeOfficeSettings,
  validateOfficeSettings
} from './officeConfigFile'

describe('officeConfigFile', () => {
  it('defaults to three empty strings', () => {
    expect(defaultOfficeSettings()).toEqual({ hubRoot: '', questionHubPath: '', model: '' })
  })

  it('treats garbage, arrays and null as all defaults', () => {
    for (const raw of [null, 42, 'x', [], true]) {
      expect(parseOfficeSettings(raw)).toEqual(defaultOfficeSettings())
    }
  })

  it('keeps valid fields and blanks only the broken ones', () => {
    expect(parseOfficeSettings({ hubRoot: '  C:\\hubs  ', questionHubPath: 12, model: 'claude-sonnet-4-5' })).toEqual({
      hubRoot: 'C:\\hubs',
      questionHubPath: '',
      model: 'claude-sonnet-4-5'
    })
  })

  it('refuses paths that are too long or contain a NUL', () => {
    const long = 'a'.repeat(501)
    expect(parseOfficeSettings({ hubRoot: long, questionHubPath: 'ok\0path', model: '' })).toEqual(defaultOfficeSettings())
  })

  it('refuses a model with spaces or other characters', () => {
    expect(parseOfficeSettings({ hubRoot: '', questionHubPath: '', model: 'claude sonnet' }).model).toBe('')
    expect(parseOfficeSettings({ hubRoot: '', questionHubPath: '', model: 'x'.repeat(81) }).model).toBe('')
    expect(parseOfficeSettings({ hubRoot: '', questionHubPath: '', model: 'anthropic/claude' }).model).toBe('')
  })

  it('accepts the model characters the Claude CLI uses', () => {
    expect(parseOfficeSettings({ hubRoot: '', questionHubPath: '', model: 'claude-4.1:fast[1m]_x' }).model).toBe(
      'claude-4.1:fast[1m]_x'
    )
  })

  it('round-trips through versioned 2-space JSON with a trailing newline', () => {
    const settings = { hubRoot: 'C:\\hubs', questionHubPath: 'C:\\q.json', model: 'claude-sonnet-4-5' }
    const text = serializeOfficeSettings(settings)
    expect(text.endsWith('\n')).toBe(true)
    expect(text).toContain('"version": 1')
    expect(parseOfficeSettings(JSON.parse(text))).toEqual(settings)
  })

  it('validate returns the trimmed settings for a good object', () => {
    expect(validateOfficeSettings({ hubRoot: ' C:\\hubs ', questionHubPath: '', model: ' sonnet ' })).toEqual({
      hubRoot: 'C:\\hubs',
      questionHubPath: '',
      model: 'sonnet'
    })
  })

  it('validate throws for a non-object, missing key, extra key or non-string value', () => {
    expect(() => validateOfficeSettings(null)).toThrow(/object/)
    expect(() => validateOfficeSettings({ hubRoot: '', questionHubPath: '' })).toThrow(/missing: model/)
    expect(() => validateOfficeSettings({ hubRoot: '', questionHubPath: '', model: '', extra: '' })).toThrow(/unknown keys: extra/)
    expect(() => validateOfficeSettings({ hubRoot: 1, questionHubPath: '', model: '' })).toThrow(/hub root/)
  })

  it('validate throws for a bad model and a bad path', () => {
    expect(() => validateOfficeSettings({ hubRoot: '', questionHubPath: '', model: 'bad model' })).toThrow(/model/)
    expect(() => validateOfficeSettings({ hubRoot: '', questionHubPath: 'a\0b', model: '' })).toThrow(/NUL/)
    expect(() => validateOfficeSettings({ hubRoot: 'x'.repeat(501), questionHubPath: '', model: '' })).toThrow(/500/)
  })
})
