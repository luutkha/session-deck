import { describe, expect, it } from 'vitest'
import { defaultOfficeSettingsFile, newOfficeSettingsFile } from '../../shared/officeWorkflow'
import { applyEconomyPreset, sameOfficeSettings } from './officeEditorLogic'
import { economySuggested, spendRows } from './officeLogic'

describe('spend by role (D144)', () => {
  const spend = [
    { role: 'pm', costUsd: 3 },
    { role: 'developer', costUsd: 1 }
  ]

  it('labels each role and gives its share', () => {
    expect(spendRows(spend, { pm: 'Project Manager' })).toEqual([
      { role: 'pm', label: 'Project Manager', costUsd: 3, percent: 75 },
      { role: 'developer', label: 'Developers', costUsd: 1, percent: 25 }
    ])
    expect(spendRows([{ role: 'tester', costUsd: 0.5 }])[0]?.label).toBe('Testers')
  })

  it('suggests Economy only when the advisers spent more than the workers and it is not on', () => {
    expect(economySuggested(spend, false)).toBe(true)
    expect(economySuggested(spend, true)).toBe(false)
    expect(economySuggested([{ role: 'developer', costUsd: 5 }, { role: 'ba', costUsd: 1 }], false)).toBe(false)
    expect(economySuggested([], false)).toBe(false)
  })
})

describe('new office settings (D144)', () => {
  it('start on the same Economy the Team cards apply, with sonnet for small tasks', () => {
    const fresh = newOfficeSettingsFile()
    expect(sameOfficeSettings(applyEconomyPreset(defaultOfficeSettingsFile()), { ...fresh, workflow: defaultOfficeSettingsFile().workflow })).toBe(true)
    expect(fresh.workflow.smallTaskModel).toBe('sonnet')
    expect(sameOfficeSettings(applyEconomyPreset(fresh), fresh)).toBe(true)
  })
})
