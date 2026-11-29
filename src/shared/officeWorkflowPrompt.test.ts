// Office mode (D106): the workflow prompt template. The editor lists the placeholders and previews the render, so the
// helpers must fill only what the app knows, warn about a typo instead of dropping the text, and treat an empty stored
// prompt as the built-in one (the person has not written one yet).
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_WORKFLOW_PROMPT,
  WORKFLOW_PROMPT_MAX,
  WORKFLOW_PROMPT_PLACEHOLDERS,
  effectiveWorkflowPrompt,
  renderWorkflowPrompt,
  unknownPlaceholders
} from './officeWorkflowPrompt'

describe('WORKFLOW_PROMPT_PLACEHOLDERS', () => {
  it('lists the placeholders the app fills, each with a one-line description', () => {
    expect(WORKFLOW_PROMPT_PLACEHOLDERS.map((placeholder) => placeholder.name)).toEqual([
      'TASK_ID',
      'TASK_TITLE',
      'TASK_DESCRIPTION',
      'REPOS',
      'LESSONS',
      'STEPS',
      'ADVISERS',
      'ALWAYS_CONSULT',
      'REVIEWER',
      'TEST_GATE'
    ])
    for (const placeholder of WORKFLOW_PROMPT_PLACEHOLDERS) {
      expect(placeholder.description.length, placeholder.name).toBeGreaterThan(0)
      expect(placeholder.description, placeholder.name).not.toContain('\n')
    }
  })

  it('covers every placeholder the default template uses', () => {
    expect(unknownPlaceholders(DEFAULT_WORKFLOW_PROMPT)).toEqual([])
  })

  it('keeps the editor limit at one message size', () => {
    expect(WORKFLOW_PROMPT_MAX).toBe(20000)
  })
})

describe('renderWorkflowPrompt', () => {
  it('replaces a known placeholder with its value, including spaces inside the braces', () => {
    expect(renderWorkflowPrompt('Task {{TASK_ID}}: {{ TASK_TITLE }}.', { TASK_ID: 't-1', TASK_TITLE: 'Dark mode' })).toBe(
      'Task t-1: Dark mode.'
    )
  })

  it('replaces an empty value with nothing (that is how an optional block disappears)', () => {
    expect(renderWorkflowPrompt('A{{LESSONS}}B', { LESSONS: '' })).toBe('AB')
  })

  it('leaves an unknown placeholder exactly as the person wrote it', () => {
    expect(renderWorkflowPrompt('{{TASK_ID}} and {{TYPO}}', { TASK_ID: 't-1' })).toBe('t-1 and {{TYPO}}')
  })

  it('collapses 3 or more newlines to 2 and trims the end', () => {
    expect(renderWorkflowPrompt('a\n\n\n\nb{{EMPTY}}\n\n\n', { EMPTY: '' })).toBe('a\n\nb')
  })

  it('keeps two newlines and leading whitespace untouched', () => {
    expect(renderWorkflowPrompt(' a\n\nb', {})).toBe(' a\n\nb')
  })
})

describe('unknownPlaceholders', () => {
  it('returns each unknown name once, in the order it appears', () => {
    expect(unknownPlaceholders('{{TASK_ID}} {{TYPO}} {{ OTHER }} {{TYPO}}')).toEqual(['TYPO', 'OTHER'])
  })

  it('returns nothing for a template that only uses known placeholders', () => {
    expect(unknownPlaceholders('{{REPOS}}{{LESSONS}}{{STEPS}}')).toEqual([])
    expect(unknownPlaceholders('no placeholders here')).toEqual([])
  })
})

describe('effectiveWorkflowPrompt', () => {
  it('uses the built-in prompt while the stored one is empty or whitespace', () => {
    expect(effectiveWorkflowPrompt('')).toBe(DEFAULT_WORKFLOW_PROMPT)
    expect(effectiveWorkflowPrompt('   \n\t ')).toBe(DEFAULT_WORKFLOW_PROMPT)
  })

  it("keeps the person's own prompt as written", () => {
    expect(effectiveWorkflowPrompt('My flow: {{TASK_TITLE}}')).toBe('My flow: {{TASK_TITLE}}')
    expect(effectiveWorkflowPrompt('  Mine.  ')).toBe('  Mine.  ')
  })
})
