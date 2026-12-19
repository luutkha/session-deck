import { describe, expect, it } from 'vitest'
import {
  asDeveloperAgent,
  parseDevelopersFile,
  serializeDevelopersFile,
  validateDeveloperConfig
} from './developers'

describe('parseDevelopersFile / serializeDevelopersFile', () => {
  it('round-trips the overrides by session id', () => {
    const developers = new Map([
      ['dev-1', { model: 'opus', extraInstructions: 'Be careful.' }],
      ['dev-2', { model: '', extraInstructions: 'Write tests first.' }]
    ])
    const text = serializeDevelopersFile(developers)
    expect(text.endsWith('\n')).toBe(true)
    expect(parseDevelopersFile(JSON.parse(text))).toEqual(developers)
  })

  it('drops broken entries one by one instead of failing the file', () => {
    const parsed = parseDevelopersFile({
      version: 1,
      developers: {
        'dev-1': { model: 'sonnet', extraInstructions: '' },
        // A bad model is normalised away and leaves an empty override, which is no override at all.
        'dev-2': { model: 'not a model!', extraInstructions: '' },
        'dev-3': 'nope',
        'dev-4': { model: 42, extraInstructions: 'x' },
        '': { model: 'haiku', extraInstructions: '' }
      }
    })
    expect([...parsed.keys()]).toEqual(['dev-1', 'dev-4'])
    expect(parsed.get('dev-4')).toEqual({ model: '', extraInstructions: 'x' })
  })

  it('treats anything but the stored shape as no overrides', () => {
    expect(parseDevelopersFile(null).size).toBe(0)
    expect(parseDevelopersFile({ version: 2, developers: {} }).size).toBe(0)
    expect(parseDevelopersFile({ version: 1, developers: [] }).size).toBe(0)
  })

  it('D106/D107: keeps a valid agent and drops an unknown one without losing the rest of the override', () => {
    const parsed = parseDevelopersFile({
      version: 1,
      developers: {
        'dev-1': { model: 'opus', extraInstructions: '', agent: 'opencode' },
        'dev-2': { model: 'sonnet-4', extraInstructions: 'Careful.', agent: 'cursor' },
        'dev-3': { model: 'gpt-5', extraInstructions: 'Unknown.', agent: 'gemini' }
      }
    })
    expect(parsed.get('dev-1')).toEqual({ model: 'opus', extraInstructions: '', agent: 'opencode' })
    expect(parsed.get('dev-2')).toEqual({ model: 'sonnet-4', extraInstructions: 'Careful.', agent: 'cursor' })
    expect(parsed.get('dev-3')).toEqual({ model: 'gpt-5', extraInstructions: 'Unknown.' })
  })
})

describe('validateDeveloperConfig', () => {
  it('accepts a model and instructions and trims them', () => {
    expect(validateDeveloperConfig({ model: ' anthropic-claude-3[1m] ', extraInstructions: ' Use TDD. ' })).toEqual({
      model: 'anthropic-claude-3[1m]',
      extraInstructions: 'Use TDD.'
    })
  })

  it('refuses a bad model, non-text fields and oversized instructions', () => {
    expect(() => validateDeveloperConfig({ model: 'opus!', extraInstructions: '' })).toThrow(/developer model/)
    expect(() => validateDeveloperConfig({ model: 42, extraInstructions: '' })).toThrow(/developer model/)
    expect(() => validateDeveloperConfig({ model: '', extraInstructions: 1 })).toThrow(/instructions/)
    expect(() => validateDeveloperConfig({ model: '', extraInstructions: 'x'.repeat(4001) })).toThrow(/4000/)
    expect(() => validateDeveloperConfig(null)).toThrow(/object/)
  })

  it('D106/D107: keeps an optional agent and refuses an unknown one', () => {
    expect(validateDeveloperConfig({ model: '', extraInstructions: '', agent: 'opencode' })).toEqual({
      model: '',
      extraInstructions: '',
      agent: 'opencode'
    })
    expect(validateDeveloperConfig({ model: 'sonnet-4', extraInstructions: '', agent: 'cursor' })).toEqual({
      model: 'sonnet-4',
      extraInstructions: '',
      agent: 'cursor'
    })
    // D107: a Cursor bracket form keeps its '='.
    expect(
      validateDeveloperConfig({ model: 'claude-opus-4-8[context=1m]', extraInstructions: '', agent: 'cursor' })
    ).toEqual({ model: 'claude-opus-4-8[context=1m]', extraInstructions: '', agent: 'cursor' })
    expect(validateDeveloperConfig({ model: '', extraInstructions: '', agent: null })).toEqual({
      model: '',
      extraInstructions: ''
    })
    expect(() => validateDeveloperConfig({ model: '', extraInstructions: '', agent: 'gemini' })).toThrow(/developer agent/)
  })
})

describe('asDeveloperAgent', () => {
  it('reads null and undefined as no agent and accepts the known ones', () => {
    expect(asDeveloperAgent(null)).toBeUndefined()
    expect(asDeveloperAgent(undefined)).toBeUndefined()
    expect(asDeveloperAgent('claude')).toBe('claude')
    expect(asDeveloperAgent('opencode')).toBe('opencode')
    expect(asDeveloperAgent('cursor')).toBe('cursor')
  })

  it('refuses anything else with a plain error', () => {
    expect(() => asDeveloperAgent('gemini')).toThrow('Invalid developer agent')
    expect(() => asDeveloperAgent(42)).toThrow(/claude/)
    expect(() => asDeveloperAgent('')).toThrow(/claude/)
  })
})
