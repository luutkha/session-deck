// Office mode (D102): the workflow defaults and the pure helpers that read a workflow (which advisers exist, who answers
// a topic). Shared by main (sessions, prompts) and the renderer (editor). No Node, no DOM.
import type {
  OfficeAdvisorRole,
  OfficeDeveloperConfig,
  OfficeRoutingRule,
  OfficeSettingsFile,
  OfficeWorkflow
} from './officeTypes'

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
  { role: 'ba', keywords: ['requirement', 'acceptance', 'user story', 'scope', 'business rule', 'stakeholder'] }
]

export const DEFAULT_WORKFLOW: OfficeWorkflow = {
  intake: ['ba', 'sa', 'dba'],
  disabledRoles: [],
  routing: DEFAULT_ROUTING,
  reviewer: ''
}

export const DEFAULT_DEVELOPER_CONFIG: OfficeDeveloperConfig = { model: '', extraInstructions: '' }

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
    reportSound: true
  }
}

/**
 * The advisers that exist with these settings, in start order: the Tech Lead first (developers report there), then the
 * built-in advisers not switched off, then the custom roles.
 */
export function activeAdvisorRoles(settings: Pick<OfficeSettingsFile, 'workflow' | 'customRoles'>): readonly OfficeAdvisorRole[] {
  const builtin = (['ba', 'sa', 'dba'] as const).filter((role) => !settings.workflow.disabledRoles.includes(role))
  return ['techlead', ...builtin, ...settings.customRoles.map((role) => role.id)]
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
