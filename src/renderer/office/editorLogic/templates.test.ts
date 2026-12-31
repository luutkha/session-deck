// Office Setup screen: the per-role template overrides (D103): what a built-in role says instead of the
// shipped template, and when an override is dropped because it no longer differs from the default.

import { describe, expect, it } from 'vitest'
import { DEFAULT_OFFICE_TEMPLATES } from '../../../shared/officeTemplates'
import { effectiveTemplate, resetTemplate, setTemplateOverride } from './templates'
import { makeCustomRole, makeSettings } from './testHelpers'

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
