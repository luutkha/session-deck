// Office Setup screen: the workflow switches (D103, D104, D105, D120, D143, D145): the always-consult list, the
// gates before a task is done, the spend caps, how work lands, the per-role effort and the Auto recovery switches.
// D120: how work moves and lands, the per-role effort, the repo commands and the Jira guide. Every reader goes through the
// D120 default, because an older settings file has none of these keys and must keep working unchanged.

import { recoveryOn, withRecovery, type OfficeRecoveryKey } from '../../../shared/officeRecovery'
import type { OfficeAdvisorRole, OfficeEffort, OfficeLandMode, OfficeSettingsFile } from '../../../shared/officeTypes'
import { OFFICE_EFFORTS, OFFICE_LAND_MODES, isAdvisorRole, isCustomRole } from '../../../shared/officeTypes'
import { activeAdvisorRoles } from '../../../shared/officeWorkflow'
import { advisorAgent } from './agents'
import { MAX_PARALLEL_DEVELOPERS_MAX } from './limits'
import { updateCustomRole } from './roles'
import { setTemplateOverride } from './templates'

/** Moves one role up (-1) or down (+1) in the new-task review; edges and unknown roles leave the order alone. */
export function moveIntake(settings: OfficeSettingsFile, role: OfficeAdvisorRole, delta: number): OfficeSettingsFile {
  const intake = settings.workflow.intake
  const index = intake.indexOf(role)
  const target = index + delta
  if (index < 0 || target < 0 || target >= intake.length || delta === 0) return settings
  const next = [...intake]
  const [moved] = next.splice(index, 1)
  if (moved === undefined) return settings
  next.splice(target, 0, moved)
  return { ...settings, workflow: { ...settings.workflow, intake: next } }
}

/**
 * D103: replaces the "always consult" list of the workflow. Only advisers that exist with these settings can be pinned
 * (a removed custom role would otherwise leave a dead entry until the next save), PM/Tech Lead are never in it and
 * duplicates are collapsed. An empty list means "PM/Tech Lead decide per task", the default.
 */
export function setAlwaysConsult(settings: OfficeSettingsFile, roles: readonly OfficeAdvisorRole[]): OfficeSettingsFile {
  const available = activeAdvisorRoles(settings)
  const intake = [
    ...new Set(
      roles.filter(
        (role): role is OfficeAdvisorRole =>
          isAdvisorRole(role) && role !== 'techlead' && role !== 'pm' && available.includes(role)
      )
    )
  ]
  return { ...settings, workflow: { ...settings.workflow, intake } }
}

/** The same "always consult" list under its D102 name; the older callers and tests keep working. */
export function setIntake(settings: OfficeSettingsFile, roles: readonly OfficeAdvisorRole[]): OfficeSettingsFile {
  return setAlwaysConsult(settings, roles)
}

/** D103: pins an adviser in the always-consult list, or unpins it; the other roles keep their order. */
export function toggleAlwaysConsult(settings: OfficeSettingsFile, role: OfficeAdvisorRole): OfficeSettingsFile {
  if (role === 'techlead' || role === 'pm') return settings
  const intake = settings.workflow.intake
  return setAlwaysConsult(
    settings,
    intake.includes(role) ? intake.filter((current) => current !== role) : [...intake, role]
  )
}

/** D103: requires a passing Tester report before a developer's task can be done (ignored while the Tester is off). */
export function setTestBeforeDone(settings: OfficeSettingsFile, on: boolean): OfficeSettingsFile {
  if (settings.workflow.testBeforeDone === on) return settings
  return { ...settings, workflow: { ...settings.workflow, testBeforeDone: on } }
}

/** D104: the person approves the Tech Lead's plan before any developer is created or assigned. */
export function setApprovePlan(settings: OfficeSettingsFile, on: boolean): OfficeSettingsFile {
  if (settings.workflow.approvePlan === on) return settings
  return { ...settings, workflow: { ...settings.workflow, approvePlan: on } }
}

/** D105: Merge into base waits until the person marked the changes reviewed. */
export function setReviewBeforeLand(settings: OfficeSettingsFile, on: boolean): OfficeSettingsFile {
  if (settings.workflow.reviewBeforeLand === on) return settings
  return { ...settings, workflow: { ...settings.workflow, reviewBeforeLand: on } }
}

/** A change to one or both spend caps; the other value is kept. */
export interface OfficeBudgetPatch {
  readonly perTaskUsd?: number
  readonly perDayUsd?: number
}

/** D105: sets the spend caps (0 = none). The form validates the range before it lets Save through. */
export function setBudgets(settings: OfficeSettingsFile, patch: OfficeBudgetPatch): OfficeSettingsFile {
  const perTaskUsd = patch.perTaskUsd ?? settings.budget.perTaskUsd
  const perDayUsd = patch.perDayUsd ?? settings.budget.perDayUsd
  if (perTaskUsd === settings.budget.perTaskUsd && perDayUsd === settings.budget.perDayUsd) {
    return settings
  }
  return { ...settings, budget: { perTaskUsd, perDayUsd } }
}

/** D105: closes a developer once it is cleanable (the folder and branch stay on disk). */
export function setCleanupDevelopers(settings: OfficeSettingsFile, on: boolean): OfficeSettingsFile {
  if (settings.cleanupDevelopers === on) return settings
  return { ...settings, cleanupDevelopers: on }
}

/** D120: what Land does when the file says nothing: the local merge Office always did. */
export const DEFAULT_LAND_MODE: OfficeLandMode = 'merge'

/** D120: the labels of the "When a task lands" select. */
export const OFFICE_LAND_MODE_LABELS: Readonly<Record<OfficeLandMode, string>> = {
  merge: 'Merge into the base branch',
  pr: 'Push the branch and open a pull request'
}

/** D120: the labels of a role's effort select; the names are Claude Code's own --effort words ('' = default). */
export const OFFICE_EFFORT_LABELS: Readonly<Record<OfficeEffort, string>> = {
  '': 'Default',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: 'max'
}

/** D120: the app makes the obvious moves itself; absent in an older file = on. */
export function autoFlowOn(settings: OfficeSettingsFile): boolean {
  return settings.workflow.autoFlow !== false
}

/** D120: sets auto flow; the default stays absent so toggling back to on leaves nothing stored. */
export function setAutoFlow(settings: OfficeSettingsFile, on: boolean): OfficeSettingsFile {
  if (autoFlowOn(settings) === on) return settings
  return { ...settings, workflow: { ...settings.workflow, autoFlow: on } }
}

/** D120: what Land, Land all and auto-land do; a value this build does not know reads as the merge default. */
export function landMode(settings: OfficeSettingsFile): OfficeLandMode {
  return OFFICE_LAND_MODES.find((mode) => mode === settings.workflow.landMode) ?? DEFAULT_LAND_MODE
}

export function setLandMode(settings: OfficeSettingsFile, mode: OfficeLandMode): OfficeSettingsFile {
  if (landMode(settings) === mode) return settings
  return { ...settings, workflow: { ...settings.workflow, landMode: mode } }
}

/** D120: lands by itself once tested and reviewed; absent in an older file = off. */
export function autoLandOn(settings: OfficeSettingsFile): boolean {
  return settings.workflow.autoLand === true
}

export function setAutoLand(settings: OfficeSettingsFile, on: boolean): OfficeSettingsFile {
  if (autoLandOn(settings) === on) return settings
  return { ...settings, workflow: { ...settings.workflow, autoLand: on } }
}

/** D120: most developers working at once (0 = no cap); a value outside 0..20 reads as no cap, like main does. */
export function maxParallelDevelopers(settings: OfficeSettingsFile): number {
  const value = settings.workflow.maxParallelDevelopers
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_PARALLEL_DEVELOPERS_MAX
    ? value
    : 0
}

/** D120: sets the developer cap, clamped to a whole number in 0..20 so a paste can never reach main's refusal. */
export function setMaxParallelDevelopers(settings: OfficeSettingsFile, value: number): OfficeSettingsFile {
  const next = Number.isFinite(value)
    ? Math.min(Math.max(Math.trunc(value), 0), MAX_PARALLEL_DEVELOPERS_MAX)
    : 0
  if (maxParallelDevelopers(settings) === next) return settings
  return { ...settings, workflow: { ...settings.workflow, maxParallelDevelopers: next } }
}

/** D145: start the next backlog task when the board is otherwise clear; absent = on. */
export function autoStartBacklogOn(settings: OfficeSettingsFile): boolean {
  return settings.workflow.autoStartBacklog !== false
}

export function setAutoStartBacklog(settings: OfficeSettingsFile, on: boolean): OfficeSettingsFile {
  if (autoStartBacklogOn(settings) === on) return settings
  return { ...settings, workflow: { ...settings.workflow, autoStartBacklog: on } }
}

/** D120: an adviser's effort ('' = its agent's default); a value this build does not know reads as the default. */
export function advisorEffort(settings: OfficeSettingsFile, role: OfficeAdvisorRole): OfficeEffort {
  const stored = isCustomRole(role)
    ? settings.customRoles.find((item) => item.id === role)?.effort
    : settings.templates[role]?.effort
  return OFFICE_EFFORTS.find((effort) => effort === stored) ?? ''
}

/** D120: sets an adviser's effort; '' drops it from a built-in override, like the model field does. */
export function setAdvisorEffort(
  settings: OfficeSettingsFile,
  role: OfficeAdvisorRole,
  effort: OfficeEffort
): OfficeSettingsFile {
  const picked = OFFICE_EFFORTS.find((value) => value === effort)
  if (picked === undefined || advisorEffort(settings, role) === picked) return settings
  return isCustomRole(role)
    ? updateCustomRole(settings, role, { effort: picked })
    : setTemplateOverride(settings, role, { effort: picked })
}

/** D120: the cheap Claude models Economy puts the routing and planning advisers on (the person still saves). */
export const ECONOMY_ROLES = ['pm', 'ba', 'sa', 'dba'] as const

/** D120: Economy: PM on haiku, BA/SA/DBA on sonnet, all with low effort; advisers on another agent stay untouched. */
export function applyEconomyPreset(settings: OfficeSettingsFile): OfficeSettingsFile {
  let next = settings
  for (const role of ECONOMY_ROLES) {
    // An adviser on another agent ignores an effort and may not even have a "haiku", so its model stays.
    if (advisorAgent(next, role) !== 'claude') continue
    next = setTemplateOverride(next, role, { model: role === 'pm' ? 'haiku' : 'sonnet', effort: 'low' })
  }
  return next
}

/**
 * D143: one Auto recovery switch (continue after a restart, API retries, hang check, quiet PM round, auto fresh
 * advisers); absent = on. D120's own autoContinueAfterRestart field is no longer read.
 */
export function recoverySwitch(settings: OfficeSettingsFile, key: OfficeRecoveryKey): boolean {
  return recoveryOn(settings.recovery, key)
}

export function setRecoverySwitch(settings: OfficeSettingsFile, key: OfficeRecoveryKey, on: boolean): OfficeSettingsFile {
  if (recoverySwitch(settings, key) === on) return settings
  return { ...settings, recovery: withRecovery(settings.recovery, key, on) }
}
