// Office mode (D102): the workflow defaults and the pure helpers that read a workflow (which advisers exist, who answers
// a topic). Shared by main (sessions, prompts) and the renderer (editor). No Node, no DOM.
import type {
  OfficeAdvisorRole,
  OfficeDeveloperConfig,
  OfficeRoutingRule,
  OfficeSettingsFile,
  OfficeWorkflow
} from './officeTypes'
import { OFFICE_REMOTE_DEFAULT_PORT } from './officeTypes'

/** The routing the office shipped with (same keywords as officeRouting.ts), as editable rules. */
export const DEFAULT_ROUTING: readonly OfficeRoutingRule[] = [
  {
    role: 'dba',
    keywords: ['database', 'db', 'sql', 'schema', 'migration', 'index', 'query', 'table', 'postgres', 'mysql', 'mongo', 'redis']
  },
  {
    role: 'sa',
    keywords: ['deploy', 'docker', 'kubernetes', 'k8s', 'ci/cd', 'pipeline', 'server', 'aws', 'azure', 'gcp', 'network', 'hosting', 'environment', 'infra']
  },
  { role: 'ba', keywords: ['requirement', 'acceptance', 'user story', 'scope', 'business rule', 'stakeholder'] },
  { role: 'tester', keywords: ['test', 'qa', 'bug', 'regression', 'edge case', 'coverage', 'e2e'] }
]

/** D103: nobody is consulted by default; the Tech Lead decides per task which advisers it needs. */
export const DEFAULT_WORKFLOW: OfficeWorkflow = {
  intake: [],
  testBeforeDone: false,
  disabledRoles: [],
  routing: DEFAULT_ROUTING,
  reviewer: '',
  approvePlan: false,
  reviewBeforeLand: false,
  // D120: the app makes the obvious moves itself, merges locally and lands nothing by itself; no developer cap.
  autoFlow: true,
  landMode: 'merge',
  autoLand: false,
  maxParallelDevelopers: 0,
  // D145: drain the backlog one-at-a-time when the board is otherwise clear.
  autoStartBacklog: true
}

/** The D102 default intake: a v2 file that still holds exactly this was never chosen by the person (D103 migration). */
export const LEGACY_DEFAULT_INTAKE: readonly OfficeAdvisorRole[] = ['ba', 'sa', 'dba']

export type OfficeWorkflowPreset = 'lean' | 'standard' | 'full'

export const WORKFLOW_PRESETS: readonly { readonly id: OfficeWorkflowPreset; readonly title: string; readonly summary: string }[] = [
  { id: 'lean', title: 'Lean', summary: 'PM routes tasks; Tech Lead and developers execute. No adviser reviews, no test gate.' },
  { id: 'standard', title: 'Standard', summary: 'Every adviser available; PM/Tech Lead consult only those a task needs.' },
  { id: 'full', title: 'Full', summary: 'Every adviser available; Tester must pass before done. PM/Tech Lead consult advisers only when needed.' }
]

/**
 * D103: the workflow a preset stands for. Routing keywords and custom roles are kept (they are the person's own
 * words); a preset only switches advisers, the always-consult list, the test gate and the reviewer. D104: the plan
 * approval switch is the person's own choice too, so presets keep it.
 */
export function applyWorkflowPreset(workflow: OfficeWorkflow, preset: OfficeWorkflowPreset): OfficeWorkflow {
  switch (preset) {
    case 'lean':
      return { ...workflow, intake: [], testBeforeDone: false, disabledRoles: ['ba', 'sa', 'dba', 'tester'], reviewer: '' }
    case 'standard':
      return { ...workflow, intake: [], testBeforeDone: false, disabledRoles: [], reviewer: '' }
    case 'full':
      return { ...workflow, intake: [], testBeforeDone: true, disabledRoles: [], reviewer: '' }
  }
}

/** The preset these settings match exactly, or undefined (the person customised it). */
export function matchingPreset(workflow: OfficeWorkflow): OfficeWorkflowPreset | undefined {
  const same = (a: readonly string[], b: readonly string[]): boolean =>
    a.length === b.length && [...a].sort().every((value, index) => value === [...b].sort()[index])
  return WORKFLOW_PRESETS.map((preset) => preset.id).find((id) => {
    const target = applyWorkflowPreset(workflow, id)
    return (
      same(workflow.intake, target.intake) &&
      workflow.intake.join() === target.intake.join() &&
      workflow.testBeforeDone === target.testBeforeDone &&
      same(workflow.disabledRoles, target.disabledRoles) &&
      workflow.reviewer === target.reviewer
    )
  })
}

export const DEFAULT_DEVELOPER_CONFIG: OfficeDeveloperConfig = { model: '', extraInstructions: '', agent: 'claude' }

export function defaultOfficeSettingsFile(): OfficeSettingsFile {
  return {
    hubRoot: '',
    questionHubPath: '',
    model: '',
    developer: DEFAULT_DEVELOPER_CONFIG,
    templates: {},
    customRoles: [],
    workflow: DEFAULT_WORKFLOW,
    repoIds: [],
    reportSound: true,
    remoteAnswers: { enabled: false, port: OFFICE_REMOTE_DEFAULT_PORT },
    budget: { perTaskUsd: 0, perDayUsd: 0 },
    cleanupDevelopers: true,
    workflowPrompt: '',
    // D120: no repo has commands yet, Jira is off (no guide) and a restart never continues tasks by itself.
    repoCommands: {},
    jiraGuide: '',
    autoContinueAfterRestart: false
  }
}

/** D144: the models a new office starts with: Economy (the Team cards' preset) and sonnet for small tasks. */
export const NEW_OFFICE_ECONOMY: Readonly<Record<'pm' | 'ba' | 'sa' | 'dba', { readonly model: string; readonly effort: 'low' }>> = {
  pm: { model: 'haiku', effort: 'low' },
  ba: { model: 'sonnet', effort: 'low' },
  sa: { model: 'sonnet', effort: 'low' },
  dba: { model: 'sonnet', effort: 'low' }
}
export const NEW_OFFICE_SMALL_TASK_MODEL = 'sonnet'

/** D144: the settings of a brand-new office: the defaults with Economy models and sonnet as the small-task model. */
export function newOfficeSettingsFile(): OfficeSettingsFile {
  const base = defaultOfficeSettingsFile()
  return {
    ...base,
    templates: { ...base.templates, ...NEW_OFFICE_ECONOMY },
    workflow: { ...base.workflow, smallTaskModel: NEW_OFFICE_SMALL_TASK_MODEL }
  }
}

/**
 * The advisers that exist with these settings, in start order: PM first (routing), then Tech Lead (developers report
 * there), then the built-in advisers not switched off, then the custom roles.
 */
export function activeAdvisorRoles(settings: Pick<OfficeSettingsFile, 'workflow' | 'customRoles'>): readonly OfficeAdvisorRole[] {
  const builtin = (['ba', 'sa', 'dba', 'tester'] as const).filter((role) => !settings.workflow.disabledRoles.includes(role))
  return ['pm', 'techlead', ...builtin, ...settings.customRoles.map((role) => role.id)]
}

/** The adviser whose keywords the text mentions first (rules in order), or undefined. Only active advisers count. */
export function routeByWorkflow(
  text: string,
  settings: Pick<OfficeSettingsFile, 'workflow' | 'customRoles'>
): OfficeAdvisorRole | undefined {
  const active = activeAdvisorRoles(settings)
  const lower = text.toLowerCase()
  for (const rule of settings.workflow.routing) {
    if (!active.includes(rule.role)) continue
    if (rule.keywords.some((keyword) => keyword.trim().length > 0 && lower.includes(keyword.trim().toLowerCase()))) return rule.role
  }
  return undefined
}
