// Office Setup screen: the draft itself (D106, D109): the workflow presets, the import of an exported
// config and what happens when main pushes a new snapshot.

import { describe, expect, it } from 'vitest'
import {
  applyImportedConfig,
  applyPreset,
  currentPreset,
  discardDraft,
  nextDraftOnSnapshot
} from './draft'
import { setApprovePlan, setBudgets, toggleAlwaysConsult } from './workflow'
import { makeCustomRole, makeExport, makeSettings } from './testHelpers'

describe('workflow presets', () => {
  it('applies a preset to the settings and reads it back', () => {
    const lean = applyPreset(makeSettings(), 'lean')
    expect(lean.workflow.disabledRoles).toEqual(['ba', 'sa', 'dba', 'tester'])
    expect(currentPreset(lean)).toBe('lean')

    const full = applyPreset(makeSettings(), 'full')
    // D111: the Full preset no longer forces the BA into the intake.
    expect(full.workflow).toMatchObject({ intake: [], testBeforeDone: true, disabledRoles: [], reviewer: '' })
    expect(currentPreset(full)).toBe('full')
  })

  it('reports the shipped workflow as Standard and a hand-made mix as custom', () => {
    expect(currentPreset(makeSettings())).toBe('standard')
    expect(currentPreset(toggleAlwaysConsult(makeSettings(), 'sa'))).toBeUndefined()
  })

  it('D104: preset matching ignores the plan approval switch', () => {
    const lean = applyPreset(makeSettings(), 'lean')
    expect(currentPreset(setApprovePlan(lean, true))).toBe('lean')
    expect(currentPreset(setApprovePlan(lean, true))).toBe(currentPreset(lean))
  })

  it('keeps the person\'s routing keywords and custom roles', () => {
    const settings = makeSettings({
      customRoles: [makeCustomRole('custom-qa', { title: 'QA' })],
      workflow: {
        intake: ['custom-qa'],
        testBeforeDone: true,
        disabledRoles: [],
        routing: [{ role: 'custom-qa', keywords: ['qa'] }],
        reviewer: 'sa',
        approvePlan: false, reviewBeforeLand: false
      }
    })
    const lean = applyPreset(settings, 'lean')
    expect(lean.customRoles).toHaveLength(1)
    expect(lean.workflow.routing).toEqual([{ role: 'custom-qa', keywords: ['qa'] }])
    expect(lean.workflow.intake).toEqual([])
    expect(lean.workflow.reviewer).toBe('')
  })
})

describe('applyImportedConfig', () => {
  it('D106: replaces the templates, custom roles, workflow, prompt and developer settings', () => {
    const current = makeSettings({ workflowPrompt: 'Old prompt' })
    const imported = makeExport()
    const next = applyImportedConfig(current, imported)
    expect(next.templates).toEqual(imported.templates)
    expect(next.customRoles).toEqual(imported.customRoles)
    expect(next.workflow).toEqual(imported.workflow)
    expect(next.workflowPrompt).toBe('Mine: {{TASK_TITLE}}')
    expect(next.developer).toEqual(imported.developer)
  })

  it('D106: keeps every local field: paths, repos, model, sounds, phone page and budgets', () => {
    const current = makeSettings({
      hubRoot: 'C:\hubs',
      questionHubPath: 'C:\questions.json',
      model: 'sonnet',
      repoIds: ['r1', 'r2'],
      reportSound: false,
      remoteAnswers: { enabled: true, port: 5000 },
      budget: { perTaskUsd: 5, perDayUsd: 20 },
      cleanupDevelopers: false
    })
    const next = applyImportedConfig(current, makeExport())
    expect(next.hubRoot).toBe(current.hubRoot)
    expect(next.questionHubPath).toBe(current.questionHubPath)
    expect(next.model).toBe(current.model)
    expect(next.repoIds).toEqual(['r1', 'r2'])
    expect(next.reportSound).toBe(false)
    expect(next.remoteAnswers).toEqual({ enabled: true, port: 5000 })
    expect(next.budget).toEqual({ perTaskUsd: 5, perDayUsd: 20 })
    expect(next.cleanupDevelopers).toBe(false)
  })

  it('D106: an export with no custom roles clears the current ones', () => {
    const current = makeSettings({ customRoles: [makeCustomRole('custom-old')] })
    expect(applyImportedConfig(current, makeExport({ customRoles: [] })).customRoles).toEqual([])
  })
})

describe('D109: the setup screen follows an outside change', () => {
  it('replaces a clean draft and its base with the new settings', () => {
    const base = makeSettings()
    const incoming = makeSettings({ model: 'sonnet' })
    const next = nextDraftOnSnapshot(base, base, incoming)
    expect(next.base).toBe(incoming)
    expect(next.draft).toBe(incoming)
    expect(next.conflict).toBe(false)
  })

  it('keeps a dirty draft and its base and flags the conflict', () => {
    const base = makeSettings()
    const draft = setBudgets(base, { perTaskUsd: 5 })
    const incoming = makeSettings({ model: 'sonnet' })
    const next = nextDraftOnSnapshot(base, draft, incoming)
    expect(next.base).toBe(base)
    expect(next.draft).toBe(draft)
    expect(next.conflict).toBe(true)
  })

  it('changes nothing when the incoming settings equal the base', () => {
    const base = makeSettings()
    const draft = setBudgets(base, { perTaskUsd: 5 })
    const next = nextDraftOnSnapshot(base, draft, makeSettings())
    expect(next.base).toBe(base)
    expect(next.draft).toBe(draft)
    expect(next.conflict).toBe(false)
  })

  it('follows a snapshot that already equals the dirty draft (the person saved it)', () => {
    const base = makeSettings()
    const draft = setBudgets(base, { perTaskUsd: 5 })
    const saved = setBudgets(makeSettings(), { perTaskUsd: 5 })
    const next = nextDraftOnSnapshot(base, draft, saved)
    expect(next.base).toBe(saved)
    expect(next.draft).toBe(saved)
    expect(next.conflict).toBe(false)
  })

  it('resets to the new settings after a conflict', () => {
    const base = makeSettings()
    const draft = setBudgets(base, { perTaskUsd: 5 })
    const incoming = makeSettings({ model: 'sonnet' })
    expect(nextDraftOnSnapshot(base, draft, incoming).conflict).toBe(true)

    const reset = discardDraft(incoming)
    expect(reset).toEqual({ base: incoming, draft: incoming, conflict: false })
    // A later push of the same snapshot then changes nothing.
    expect(nextDraftOnSnapshot(reset.base, reset.draft, incoming)).toEqual(reset)
  })
})
