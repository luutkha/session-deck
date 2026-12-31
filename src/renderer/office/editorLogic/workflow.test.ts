// Office Setup screen: the workflow switches (D103, D104, D105, D120, D143, D145): the always-consult list,
// the gates before a task is done, the spend caps, how work lands, the per-role effort and the Auto recovery switches.

import { describe, expect, it } from 'vitest'
import type { OfficeCustomRole, OfficeEffort, OfficeSettingsFile } from '../../../shared/officeTypes'
import { OFFICE_EFFORTS } from '../../../shared/officeTypes'
import { defaultOfficeSettingsFile } from '../../../shared/officeWorkflow'
import { advisorModel, setAdvisorAgent, setAdvisorModel, setDeveloperAgent } from './agents'
import { applyPreset, nextDraftOnSnapshot, sameOfficeSettings } from './draft'
import { MAX_PARALLEL_DEVELOPERS_MAX } from './limits'
import { editorProblems, setWorkflowPrompt } from './problems'
import {
  EMPTY_REPO_COMMANDS,
  jiraGuide,
  repoCommandsFor,
  setJiraGuide,
  setRepoCommand,
  setRepoCopyFiles
} from './repos'
import { addCustomRole, setReviewer, setRoutingKeywords, toggleAdviser } from './roles'
import { setTemplateOverride } from './templates'
import { d120State, makeCustomRole, makeSettings, oldSettings } from './testHelpers'
import {
  DEFAULT_LAND_MODE,
  ECONOMY_ROLES,
  OFFICE_EFFORT_LABELS,
  OFFICE_LAND_MODE_LABELS,
  advisorEffort,
  applyEconomyPreset,
  autoFlowOn,
  autoLandOn,
  autoStartBacklogOn,
  landMode,
  maxParallelDevelopers,
  moveIntake,
  recoverySwitch,
  setAdvisorEffort,
  setAlwaysConsult,
  setApprovePlan,
  setAutoFlow,
  setAutoLand,
  setAutoStartBacklog,
  setBudgets,
  setCleanupDevelopers,
  setIntake,
  setLandMode,
  setMaxParallelDevelopers,
  setRecoverySwitch,
  setReviewBeforeLand,
  setTestBeforeDone,
  toggleAlwaysConsult
} from './workflow'

describe('moveIntake', () => {
  const settings = makeSettings({
    workflow: { intake: ['ba', 'sa', 'dba'], testBeforeDone: false, disabledRoles: [], routing: [], reviewer: '', approvePlan: false, reviewBeforeLand: false }
  })

  it('moves a role up and down', () => {
    expect(moveIntake(settings, 'sa', -1).workflow.intake).toEqual(['sa', 'ba', 'dba'])
    expect(moveIntake(settings, 'sa', 1).workflow.intake).toEqual(['ba', 'dba', 'sa'])
  })

  it('clamps at the edges and ignores unknown roles', () => {
    expect(moveIntake(settings, 'ba', -1)).toBe(settings)
    expect(moveIntake(settings, 'dba', 1)).toBe(settings)
    expect(moveIntake(settings, 'custom-qa', 1)).toBe(settings)
    expect(moveIntake(settings, 'ba', 0)).toBe(settings)
  })
})

describe('setIntake', () => {
  it('dedupes and never puts the Tech Lead in its own review list', () => {
    const next = setIntake(makeSettings(), ['sa', 'techlead', 'sa', 'ba'])
    expect(next.workflow.intake).toEqual(['sa', 'ba'])
  })
})

describe('setAlwaysConsult', () => {
  it('keeps the order, removes duplicates and never pins the Tech Lead', () => {
    const next = setAlwaysConsult(makeSettings(), ['sa', 'techlead', 'custom-qa', 'sa', 'tester'])
    expect(next.workflow.intake).toEqual(['sa', 'tester'])
  })

  it('accepts an empty list, the shipped default', () => {
    const settings = setAlwaysConsult(makeSettings(), ['ba'])
    expect(setAlwaysConsult(settings, []).workflow.intake).toEqual([])
  })
})

describe('toggleAlwaysConsult', () => {
  it('pins an adviser at the end and unpins it in place', () => {
    const pinned = toggleAlwaysConsult(makeSettings(), 'dba')
    expect(pinned.workflow.intake).toEqual(['dba'])
    const more = toggleAlwaysConsult(pinned, 'sa')
    expect(more.workflow.intake).toEqual(['dba', 'sa'])
    expect(toggleAlwaysConsult(more, 'dba').workflow.intake).toEqual(['sa'])
  })

  it('ignores the Tech Lead and returns the same settings when nothing changes', () => {
    const settings = makeSettings()
    expect(toggleAlwaysConsult(settings, 'techlead')).toBe(settings)
  })
})

describe('setTestBeforeDone', () => {
  it('turns the test gate on and off, and keeps the settings when unchanged', () => {
    const on = setTestBeforeDone(makeSettings(), true)
    expect(on.workflow.testBeforeDone).toBe(true)
    expect(setTestBeforeDone(on, false).workflow.testBeforeDone).toBe(false)
    expect(setTestBeforeDone(on, true)).toBe(on)
  })
})

describe('setApprovePlan', () => {
  it('turns plan approval on and off, and keeps the settings when unchanged', () => {
    const on = setApprovePlan(makeSettings(), true)
    expect(on.workflow.approvePlan).toBe(true)
    expect(setApprovePlan(on, false).workflow.approvePlan).toBe(false)
    expect(setApprovePlan(on, true)).toBe(on)
  })

  it('leaves the rest of the workflow alone', () => {
    const settings = makeSettings()
    expect(setApprovePlan(settings, true).workflow.intake).toEqual(settings.workflow.intake)
    expect(setApprovePlan(settings, true).workflow.reviewer).toBe(settings.workflow.reviewer)
  })
})

describe('setReviewBeforeLand', () => {
  it('D105: turns the review gate on and off, and keeps the settings when unchanged', () => {
    const on = setReviewBeforeLand(makeSettings(), true)
    expect(on.workflow.reviewBeforeLand).toBe(true)
    expect(setReviewBeforeLand(on, false).workflow.reviewBeforeLand).toBe(false)
    expect(setReviewBeforeLand(on, true)).toBe(on)
  })

  it('D105: leaves the plan approval switch alone', () => {
    const settings = makeSettings()
    expect(setReviewBeforeLand(settings, true).workflow.approvePlan).toBe(settings.workflow.approvePlan)
  })
})

describe('setBudgets', () => {
  it('D105: sets either cap and keeps the other', () => {
    const task = setBudgets(makeSettings(), { perTaskUsd: 5 })
    expect(task.budget).toEqual({ perTaskUsd: 5, perDayUsd: 0 })
    expect(setBudgets(task, { perDayUsd: 20 }).budget).toEqual({ perTaskUsd: 5, perDayUsd: 20 })
    expect(setBudgets(task, { perTaskUsd: 5 })).toBe(task)
    expect(setBudgets(task, { perTaskUsd: 0, perDayUsd: 0 }).budget).toEqual({ perTaskUsd: 0, perDayUsd: 0 })
  })
})

describe('setCleanupDevelopers', () => {
  it('D105: switches the automatic cleanup off and on', () => {
    const off = setCleanupDevelopers(makeSettings(), false)
    expect(off.cleanupDevelopers).toBe(false)
    expect(setCleanupDevelopers(off, false)).toBe(off)
    expect(setCleanupDevelopers(off, true).cleanupDevelopers).toBe(true)
  })

  it('D119: the value still round-trips through the form draft though the switch is gone', () => {
    const settings = makeSettings({ cleanupDevelopers: false })
    // The form edits another field; the cleanup value it never touches must survive the same draft and a save.
    const draft = setBudgets(settings, { perTaskUsd: 5 })
    expect(draft.cleanupDevelopers).toBe(false)
    expect(sameOfficeSettings(draft, settings)).toBe(false)
    const clean = nextDraftOnSnapshot(settings, draft, draft)
    expect(clean.draft.cleanupDevelopers).toBe(false)
    expect(clean.base.cleanupDevelopers).toBe(false)
    expect(editorProblems(draft)).toEqual([])
  })
})

describe('D120 defaults', () => {
  it('reads every D120 default from a settings file written before D120', () => {
    const settings = oldSettings()
    expect(settings.workflow.autoFlow).toBeUndefined()
    expect(autoFlowOn(settings)).toBe(true)
    expect(landMode(settings)).toBe('merge')
    expect(autoLandOn(settings)).toBe(false)
    expect(maxParallelDevelopers(settings)).toBe(0)
    expect(settings.repoCommands).toBeUndefined()
    expect(repoCommandsFor(settings, 'repo-1')).toBe(EMPTY_REPO_COMMANDS)
    expect(jiraGuide(settings)).toBe('')
    // D143: every Auto recovery switch is on in a file that never mentioned them.
    expect(recoverySwitch(settings, 'autoContinueAfterRestart')).toBe(true)
    expect(recoverySwitch(settings, 'quietPmRound')).toBe(true)
  })

  it('leaves an old file untouched when a D120 switch is already at its default', () => {
    const settings = oldSettings()
    expect(setAutoFlow(settings, true)).toBe(settings)
    expect(setLandMode(settings, DEFAULT_LAND_MODE)).toBe(settings)
    expect(setAutoLand(settings, false)).toBe(settings)
    expect(setMaxParallelDevelopers(settings, 0)).toBe(settings)
    expect(setRecoverySwitch(settings, 'autoContinueAfterRestart', true)).toBe(settings)
    expect(setJiraGuide(settings, '')).toBe(settings)
  })

  it('names the land modes and the efforts as the form shows them', () => {
    expect(OFFICE_LAND_MODE_LABELS.merge).toBe('Merge into the base branch')
    expect(OFFICE_LAND_MODE_LABELS.pr).toBe('Push the branch and open a pull request')
    expect(Object.keys(OFFICE_EFFORT_LABELS)).toEqual([...OFFICE_EFFORTS])
    expect(OFFICE_EFFORT_LABELS['']).toBe('Default')
  })
})

describe('D120 flow', () => {
  it('turns auto flow off and back on, keeping the rest of the workflow', () => {
    const settings = setReviewer(makeSettings(), 'ba')
    const off = setAutoFlow(settings, false)
    expect(off.workflow.autoFlow).toBe(false)
    expect(autoFlowOn(off)).toBe(false)
    expect(off.workflow.reviewer).toBe('ba')
    expect(setAutoFlow(off, true).workflow.autoFlow).toBe(true)
  })

  it('sets the land mode', () => {
    const settings = setLandMode(makeSettings(), 'pr')
    expect(settings.workflow.landMode).toBe('pr')
    expect(landMode(settings)).toBe('pr')
    expect(setLandMode(settings, 'merge').workflow.landMode).toBe('merge')
  })

  it('reads a land mode no build knows as the merge default', () => {
    const settings = makeSettings({
      workflow: { ...defaultOfficeSettingsFile().workflow, landMode: 'squash' as never }
    })
    expect(landMode(settings)).toBe('merge')
  })

  it('sets auto land', () => {
    const on = setAutoLand(makeSettings(), true)
    expect(on.workflow.autoLand).toBe(true)
    expect(autoLandOn(on)).toBe(true)
    expect(setAutoLand(on, false).workflow.autoLand).toBe(false)
  })

  it('D145: turns auto-start backlog off and back on', () => {
    expect(autoStartBacklogOn(makeSettings())).toBe(true)
    const off = setAutoStartBacklog(makeSettings(), false)
    expect(off.workflow.autoStartBacklog).toBe(false)
    expect(autoStartBacklogOn(off)).toBe(false)
    expect(setAutoStartBacklog(off, true).workflow.autoStartBacklog).toBe(true)
  })

  it('clamps the developer cap to a whole number from 0 to 20', () => {
    expect(setMaxParallelDevelopers(makeSettings(), 40).workflow.maxParallelDevelopers).toBe(
      MAX_PARALLEL_DEVELOPERS_MAX
    )
    expect(setMaxParallelDevelopers(makeSettings(), -3).workflow.maxParallelDevelopers).toBe(0)
    expect(setMaxParallelDevelopers(makeSettings(), 2.9).workflow.maxParallelDevelopers).toBe(2)
    expect(setMaxParallelDevelopers(makeSettings(), Number.NaN).workflow.maxParallelDevelopers).toBe(0)
  })

  it('reads a cap outside 0..20 as no cap, the same as main', () => {
    const settings = makeSettings({
      workflow: { ...defaultOfficeSettingsFile().workflow, maxParallelDevelopers: 99 }
    })
    expect(maxParallelDevelopers(settings)).toBe(0)
  })
})

describe('D120 effort', () => {
  it('reads an unset effort as the default', () => {
    expect(advisorEffort(makeSettings(), 'pm')).toBe('')
    expect(advisorEffort(makeSettings(), 'custom-qa' as OfficeCustomRole['id'])).toBe('')
  })

  it('stores and clears a built-in role effort like the model', () => {
    const high = setAdvisorEffort(makeSettings(), 'sa', 'high')
    expect(advisorEffort(high, 'sa')).toBe('high')
    expect(high.templates.sa?.effort).toBe('high')
    const cleared = setAdvisorEffort(high, 'sa', '')
    expect(advisorEffort(cleared, 'sa')).toBe('')
    // Effort alone never keeps an override.
    expect(cleared.templates.sa).toBeUndefined()
    expect(cleared.templates).toEqual({})
  })

  it('keeps the other fields of an override when the effort changes', () => {
    const titled = setTemplateOverride(makeSettings(), 'ba', { title: 'Business Analyst Lead', model: 'opus' })
    const withEffort = setAdvisorEffort(titled, 'ba', 'low')
    expect(withEffort.templates.ba).toEqual({ title: 'Business Analyst Lead', model: 'opus', effort: 'low' })
    expect(advisorModel(withEffort, 'ba')).toBe('opus')
    expect(setAdvisorEffort(withEffort, 'ba', '')).toEqual(titled)
  })

  it('stores a custom adviser effort in place', () => {
    const id = 'custom-qa' as OfficeCustomRole['id']
    const settings = { ...makeSettings(), customRoles: [makeCustomRole(id)] }
    const max = setAdvisorEffort(settings, id, 'max')
    expect(advisorEffort(max, id)).toBe('max')
    expect(max.customRoles[0]?.effort).toBe('max')
    expect(max.customRoles[0]?.effort).toBe(max.customRoles[0]?.effort)
  })

  it('ignores an effort no build knows', () => {
    const settings = makeSettings()
    expect(setAdvisorEffort(settings, 'pm', 'turbo' as OfficeEffort)).toBe(settings)
  })
})

describe('D120 applyEconomyPreset', () => {
  it('puts PM on haiku and BA, SA and DBA on sonnet, all with low effort', () => {
    const next = applyEconomyPreset(makeSettings())
    expect(advisorModel(next, 'pm')).toBe('haiku')
    for (const role of ECONOMY_ROLES) expect(advisorEffort(next, role)).toBe('low')
    expect(advisorModel(next, 'ba')).toBe('sonnet')
    expect(advisorModel(next, 'sa')).toBe('sonnet')
    expect(advisorModel(next, 'dba')).toBe('sonnet')
    // The Tech Lead, the Tester and the Developer are not touched.
    expect(next.templates.techlead).toBeUndefined()
    expect(next.templates.tester).toBeUndefined()
    expect(next.developer).toEqual(makeSettings().developer)
  })

  it('leaves an adviser on another agent untouched', () => {
    const before = setAdvisorAgent(makeSettings(), 'sa', 'opencode')
    const next = applyEconomyPreset(setAdvisorAgent(before, 'sa', 'cursor'))
    expect(advisorModel(next, 'sa')).toBe('')
    expect(advisorEffort(next, 'sa')).toBe('')
    expect(advisorModel(next, 'ba')).toBe('sonnet')
  })

  it('keeps the rest of an override and the rest of the settings', () => {
    const settings = setTemplateOverride(makeSettings(), 'pm', { title: 'Lead Coordinator', model: 'opus' })
    const next = applyEconomyPreset(settings)
    expect(next.templates.pm).toEqual({ title: 'Lead Coordinator', model: 'haiku', effort: 'low' })
    expect(next.workflow).toEqual(settings.workflow)
    expect(next.customRoles).toEqual(settings.customRoles)
  })

  it('changes nothing when no role runs on Claude', () => {
    let settings = makeSettings()
    for (const role of ECONOMY_ROLES) settings = setAdvisorAgent(settings, role, 'opencode')
    expect(applyEconomyPreset(settings)).toEqual(settings)
  })
})

describe('D120 draft round-trips', () => {
  /** A draft with every D120 field set to a non-default value. */
  function fullDraft(): OfficeSettingsFile {
    let settings = setAutoFlow(makeSettings(), false)
    settings = setLandMode(settings, 'pr')
    settings = setAutoLand(settings, true)
    settings = setMaxParallelDevelopers(settings, 3)
    settings = setAdvisorEffort(setAdvisorModel(settings, 'dba', 'sonnet'), 'dba', 'low')
    settings = setRepoCommand(settings, 'repo-1', 'test', 'npx vitest run')
    settings = setRepoCommand(settings, 'repo-1', 'build', 'npm run build')
    settings = setRepoCopyFiles(settings, 'repo-1', '.env\nweb/.env.local')
    settings = setJiraGuide(settings, 'jira view ABC-1; jira comment ABC-1 "QA ok"')
    return setRecoverySwitch(settings, 'autoContinueAfterRestart', false)
  }

  it('keeps every D120 field when something else is edited', () => {
    const draft = fullDraft()
    const before = d120State(draft)
    const edits: readonly OfficeSettingsFile[] = [
      setBudgets(draft, { perTaskUsd: 5 }),
      setRoutingKeywords(draft, 'dba', 'database, sql'),
      setReviewer(draft, 'ba'),
      setTestBeforeDone(draft, true),
      setApprovePlan(draft, true),
      toggleAdviser(draft, 'tester', false),
      applyPreset(draft, 'full'),
      setWorkflowPrompt(draft, 'A new prompt'),
      setAdvisorModel(draft, 'pm', 'opus'),
      setDeveloperAgent(draft, 'opencode'),
      addCustomRole(draft, 'QA Lead')
    ]
    for (const edited of edits) expect(d120State(edited)).toEqual(before)
  })

  it('keeps the D120 fields main saved even after a full JSON round-trip', () => {
    const draft = fullDraft()
    const reloaded = JSON.parse(JSON.stringify(draft)) as OfficeSettingsFile
    expect(sameOfficeSettings(reloaded, draft)).toBe(true)
    expect(d120State(reloaded)).toEqual(d120State(draft))
  })
})
