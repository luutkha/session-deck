// Office mode (D101, D104, D105, D119): unit tests for the Office form validators.

import { describe, expect, it } from 'vitest'
import {
  ADVISOR_TURNS_HINT_AT,
  PLAN_FEEDBACK_MAX,
  TEST_REF_MAX,
  advisorTurnsHint,
  validateDeveloperName,
  validatePlanFeedback,
  validateSettingsForm,
  validateTaskForm,
  validateTestRef
} from './validation'
import { makeSettings } from './testHelpers'

describe('validateDeveloperName', () => {
  it('accepts a normal trimmed name', () => {
    expect(validateDeveloperName('Ada Lovelace')).toBeNull()
    expect(validateDeveloperName('  Ada  ')).toBeNull()
  })

  it('rejects empty and whitespace-only names', () => {
    expect(validateDeveloperName('')).not.toBeNull()
    expect(validateDeveloperName('   ')).not.toBeNull()
  })

  it('accepts 60 characters and rejects 61', () => {
    expect(validateDeveloperName('a'.repeat(60))).toBeNull()
    expect(validateDeveloperName('a'.repeat(61))).not.toBeNull()
  })

  it('measures the trimmed value', () => {
    expect(validateDeveloperName(`  ${'a'.repeat(60)}  `)).toBeNull()
  })
})

describe('validateSettingsForm', () => {
  it('accepts the empty defaults', () => {
    expect(validateSettingsForm(makeSettings())).toBeNull()
  })

  it('accepts plausible paths and a model id', () => {
    expect(
      validateSettingsForm(
        makeSettings({
          hubRoot: 'C:\\Users\\me\\office-hub',
          questionHubPath: 'C:\\Users\\me\\office\\questions.json',
          model: 'claude-sonnet-4-5[1m]'
        })
      )
    ).toBeNull()
  })

  it('rejects a hub root over 500 characters', () => {
    expect(validateSettingsForm(makeSettings({ hubRoot: 'a'.repeat(500) }))).toBeNull()
    expect(validateSettingsForm(makeSettings({ hubRoot: 'a'.repeat(501) }))).not.toBeNull()
  })

  it('rejects a question hub path over 500 characters', () => {
    expect(validateSettingsForm(makeSettings({ questionHubPath: 'b'.repeat(500) }))).toBeNull()
    expect(validateSettingsForm(makeSettings({ questionHubPath: 'b'.repeat(501) }))).not.toBeNull()
  })

  it('rejects a model over 80 characters', () => {
    expect(validateSettingsForm(makeSettings({ model: 'm'.repeat(80) }))).toBeNull()
    expect(validateSettingsForm(makeSettings({ model: 'm'.repeat(81) }))).not.toBeNull()
  })

  it('rejects model characters outside letters, digits and ._:[]-', () => {
    expect(validateSettingsForm(makeSettings({ model: 'claude sonnet' }))).not.toBeNull()
    expect(validateSettingsForm(makeSettings({ model: 'model/alias' }))).not.toBeNull()
    expect(validateSettingsForm(makeSettings({ model: 'model@1' }))).not.toBeNull()
  })

  it('validates the model trimmed', () => {
    expect(validateSettingsForm(makeSettings({ model: '  claude-opus-4-5  ' }))).toBeNull()
  })

  it('D104: accepts a phone page port from 1024 to 65535 and rejects anything else', () => {
    expect(validateSettingsForm(makeSettings({ remoteAnswers: { enabled: true, port: 1024 } }))).toBeNull()
    expect(validateSettingsForm(makeSettings({ remoteAnswers: { enabled: true, port: 65535 } }))).toBeNull()
    expect(validateSettingsForm(makeSettings({ remoteAnswers: { enabled: true, port: 1023 } }))).not.toBeNull()
    expect(validateSettingsForm(makeSettings({ remoteAnswers: { enabled: true, port: 65536 } }))).not.toBeNull()
    expect(validateSettingsForm(makeSettings({ remoteAnswers: { enabled: true, port: 1.5 } }))).not.toBeNull()
  })

  it('D105: accepts both budgets from 0 to 10000 USD and rejects anything else', () => {
    expect(validateSettingsForm(makeSettings({ budget: { perTaskUsd: 0, perDayUsd: 0 } }))).toBeNull()
    expect(validateSettingsForm(makeSettings({ budget: { perTaskUsd: 2.5, perDayUsd: 10000 } }))).toBeNull()
    expect(
      validateSettingsForm(makeSettings({ budget: { perTaskUsd: 0, perDayUsd: 10000 } }))
    ).toBeNull()
    expect(
      validateSettingsForm(makeSettings({ budget: { perTaskUsd: -1, perDayUsd: 0 } }))
    ).toContain('budget per task')
    expect(
      validateSettingsForm(makeSettings({ budget: { perTaskUsd: 10001, perDayUsd: 0 } }))
    ).toContain('budget per task')
    expect(
      validateSettingsForm(makeSettings({ budget: { perTaskUsd: 0, perDayUsd: -0.01 } }))
    ).toContain('budget per day')
    expect(
      validateSettingsForm(makeSettings({ budget: { perTaskUsd: 0, perDayUsd: Number.NaN } }))
    ).toContain('budget per day')
  })
})

describe('validateTaskForm', () => {
  it('accepts a normal title and description', () => {
    expect(validateTaskForm('Add dark mode', 'Toggle the theme in settings.')).toBeNull()
    expect(validateTaskForm('  Add dark mode  ', '  Details  ')).toBeNull()
  })

  it('rejects an empty or whitespace-only title first', () => {
    expect(validateTaskForm('', 'Details')).not.toBeNull()
    expect(validateTaskForm('   ', 'Details')).not.toBeNull()
  })

  it('rejects an empty or whitespace-only description', () => {
    expect(validateTaskForm('Add dark mode', '')).not.toBeNull()
    expect(validateTaskForm('Add dark mode', '   ')).not.toBeNull()
  })

  it('accepts a 120-char title and rejects 121', () => {
    expect(validateTaskForm('a'.repeat(120), 'Details')).toBeNull()
    expect(validateTaskForm('a'.repeat(121), 'Details')).not.toBeNull()
  })

  it('accepts an 8000-char description and rejects 8001', () => {
    expect(validateTaskForm('Add dark mode', 'd'.repeat(8000))).toBeNull()
    expect(validateTaskForm('Add dark mode', 'd'.repeat(8001))).not.toBeNull()
  })

  it('measures both fields trimmed', () => {
    expect(validateTaskForm(`  ${'a'.repeat(120)}  `, `  ${'d'.repeat(8000)}  `)).toBeNull()
  })
})

describe('D119: validateTestRef', () => {
  it('accepts an empty ref (the repo current branch) and a normal branch or commit', () => {
    expect(validateTestRef('')).toBeNull()
    expect(validateTestRef('   ')).toBeNull()
    expect(validateTestRef('feature/login')).toBeNull()
    expect(validateTestRef('a1b2c3d')).toBeNull()
    expect(validateTestRef(`  feature/login  `)).toBeNull()
  })

  it('rejects a ref with a space inside', () => {
    expect(validateTestRef('feature login')).not.toBeNull()
    expect(validateTestRef('feature/login\nmore')).not.toBeNull()
  })

  it('accepts 200 characters and rejects 201', () => {
    expect(validateTestRef('a'.repeat(TEST_REF_MAX))).toBeNull()
    expect(validateTestRef('a'.repeat(TEST_REF_MAX + 1))).not.toBeNull()
  })
})

describe('D119: advisorTurnsHint', () => {
  it('stays quiet below the threshold and without a turn count', () => {
    expect(advisorTurnsHint(undefined)).toBeNull()
    expect(advisorTurnsHint(ADVISOR_TURNS_HINT_AT - 1)).toBeNull()
    expect(advisorTurnsHint(Number.NaN)).toBeNull()
  })

  it('suggests starting fresh from 40 turns on', () => {
    expect(advisorTurnsHint(ADVISOR_TURNS_HINT_AT)).toBe(
      'Long conversation (40 turns): start fresh to save tokens'
    )
    expect(advisorTurnsHint(97)).toBe('Long conversation (97 turns): start fresh to save tokens')
  })
})

describe('validatePlanFeedback', () => {
  it('accepts a normal request', () => {
    expect(validatePlanFeedback('Split the migration into two steps.')).toBeNull()
  })

  it('rejects empty and whitespace-only feedback', () => {
    expect(validatePlanFeedback('')).not.toBeNull()
    expect(validatePlanFeedback('   ')).not.toBeNull()
  })

  it('accepts 4000 characters and rejects 4001', () => {
    expect(PLAN_FEEDBACK_MAX).toBe(4000)
    expect(validatePlanFeedback('a'.repeat(4000))).toBeNull()
    expect(validatePlanFeedback('a'.repeat(4001))).not.toBeNull()
  })

  it('measures the trimmed value', () => {
    expect(validatePlanFeedback(`  ${'a'.repeat(4000)}  `)).toBeNull()
  })
})
