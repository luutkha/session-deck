// Office Setup screen: everything that stops Save (D106, D108, D120): the problems as plain sentences for
// the person, and the workflow prompt as it is stored.

import { describe, expect, it } from 'vitest'
import type { OfficeCustomRole } from '../../../shared/officeTypes'
import { CUSTOM_ROLES_MAX } from '../../../shared/officeTypes'
import { DEFAULT_WORKFLOW_PROMPT, effectiveWorkflowPrompt } from '../../../shared/officeWorkflowPrompt'
import {
  DEV_INSTRUCTIONS_MAX,
  DEVELOPER_MODEL_MAX,
  TEMPLATE_PROMPT_MAX,
  TEMPLATE_SUMMARY_MAX,
  TEMPLATE_TITLE_MAX
} from './limits'
import { editorProblems, setWorkflowPrompt } from './problems'
import { addCustomRole, updateCustomRole } from './roles'
import { setTemplateOverride } from './templates'
import { makeCustomRole, makeSettings } from './testHelpers'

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
