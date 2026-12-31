import { describe, expect, it } from 'vitest'
import {
  cleanQuickPrompt, DEFAULT_QUICK_PROMPT_PREFS, effectiveMode, parseQuickPromptPrefs, QUICK_PROMPT_LABEL_MAX, QUICK_PROMPT_MAX
} from './quickPromptPrefs'

describe('quick prompt prefs (D156)', () => {
  it('nothing saved, bad JSON or not an object = the defaults (hold G on, send and run, starter prompts)', () => {
    expect(parseQuickPromptPrefs(null)).toBe(DEFAULT_QUICK_PROMPT_PREFS)
    expect(parseQuickPromptPrefs('{oops')).toBe(DEFAULT_QUICK_PROMPT_PREFS)
    expect(parseQuickPromptPrefs('[1,2]')).toBe(DEFAULT_QUICK_PROMPT_PREFS)
    expect(DEFAULT_QUICK_PROMPT_PREFS.holdG).toBe(true)
    expect(DEFAULT_QUICK_PROMPT_PREFS.defaultMode).toBe('run')
    expect(DEFAULT_QUICK_PROMPT_PREFS.prompts.length).toBeGreaterThan(0)
    expect(DEFAULT_QUICK_PROMPT_PREFS.prompts.length).toBeLessThanOrEqual(QUICK_PROMPT_MAX)
  })

  it('keeps saved switches, drops bad prompts and duplicates, at most 8', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, label: `L${i}`, text: `T${i}`, mode: null }))
    const raw = JSON.stringify({
      holdG: false,
      defaultMode: 'insert',
      prompts: [{ id: 'x', label: '  ', text: 'no label' }, { id: 'p0', label: 'dup first', text: 't', mode: 'run' }, ...many]
    })
    const prefs = parseQuickPromptPrefs(raw)
    expect(prefs.holdG).toBe(false)
    expect(prefs.defaultMode).toBe('insert')
    expect(prefs.prompts).toHaveLength(QUICK_PROMPT_MAX)
    expect(prefs.prompts[0]).toEqual({ id: 'p0', label: 'dup first', text: 't', mode: 'run' })
    expect(prefs.prompts.map((p) => p.id)).not.toContain('x')
  })

  it('an empty saved list stays empty (the person deleted them all); bad fields fall back one by one', () => {
    expect(parseQuickPromptPrefs(JSON.stringify({ prompts: [] })).prompts).toEqual([])
    const prefs = parseQuickPromptPrefs(JSON.stringify({ holdG: 'yes', defaultMode: 'sometimes' }))
    expect(prefs.holdG).toBe(true)
    expect(prefs.defaultMode).toBe('run')
    expect(prefs.prompts).toBe(DEFAULT_QUICK_PROMPT_PREFS.prompts)
  })

  it('cleans one prompt: trims, caps the label, unknown mode = default', () => {
    expect(cleanQuickPrompt({ id: 'a', label: '  Go  ', text: '  do it  ', mode: 'later' })).toEqual({ id: 'a', label: 'Go', text: 'do it', mode: null })
    expect(cleanQuickPrompt({ id: 'a', label: 'x'.repeat(40), text: 't' })?.label).toHaveLength(QUICK_PROMPT_LABEL_MAX)
    expect(cleanQuickPrompt({ id: '', label: 'a', text: 'b' })).toBeNull()
    expect(cleanQuickPrompt({ id: 'a', label: 'a', text: '   ' })).toBeNull()
    expect(cleanQuickPrompt('nope')).toBeNull()
  })

  it('a prompt with no mode follows the default', () => {
    const prompt = { id: 'a', label: 'a', text: 'b', mode: null }
    expect(effectiveMode(prompt, { ...DEFAULT_QUICK_PROMPT_PREFS, defaultMode: 'insert' })).toBe('insert')
    expect(effectiveMode({ ...prompt, mode: 'run' }, { ...DEFAULT_QUICK_PROMPT_PREFS, defaultMode: 'insert' })).toBe('run')
  })
})
