// Office Setup screen: the agents and the models (D106, D107, D108): which agent a developer or an adviser runs
// on, which model it names, and the rules a model name has to follow before Save lets it through.

import type {
  OfficeAdvisorRole,
  OfficeDeveloperAgent,
  OfficeDeveloperConfig,
  OfficeSettingsFile
} from '../../../shared/officeTypes'
import { isCustomRole } from '../../../shared/officeTypes'
import { DEVELOPER_MODEL_MAX } from './limits'
import { updateCustomRole } from './roles'
import { DEFAULT_ADVISOR_AGENT } from './shared'
import { setTemplateOverride } from './templates'

/** The characters a Claude model id uses (same rule as MODEL_RE in src/main/office/officeConfigFile.ts). */
// D107: '=' too, for Cursor's bracket form ("claude-opus-4-8[context=1m]").
const MODEL_PATTERN = /^[A-Za-z0-9._:[\]=\-]+$/

/** D106: an OpenCode model is "provider/model", so it also uses the slash. */
const OPENCODE_MODEL_PATTERN = /^[A-Za-z0-9._:/[\]-]+$/

/** D106/D107: how an agent is named in the setup screen and the developer cards. */
export const OFFICE_AGENT_LABELS: Readonly<Record<OfficeDeveloperAgent, string>> = {
  claude: 'Claude Code',
  opencode: 'OpenCode',
  cursor: 'Cursor'
}

/** D106: the agent of a developer config; absent in older settings = Claude. */
export function configAgent(config: OfficeDeveloperConfig): OfficeDeveloperAgent {
  return config.agent ?? 'claude'
}

/** D106: the agent the office's Developer settings make new developers start with. */
export function developerAgent(settings: OfficeSettingsFile): OfficeDeveloperAgent {
  return configAgent(settings.developer)
}

/** D108: the agent an adviser's template asks for in the draft; no entry = Claude (the shipped default). */
export function advisorAgent(settings: OfficeSettingsFile, role: OfficeAdvisorRole): OfficeDeveloperAgent {
  if (isCustomRole(role)) {
    return settings.customRoles.find((item) => item.id === role)?.agent ?? DEFAULT_ADVISOR_AGENT
  }
  return settings.templates[role]?.agent ?? DEFAULT_ADVISOR_AGENT
}

/** D108: an adviser's model in the draft; '' = its agent's default (the Office model on Claude). */
export function advisorModel(settings: OfficeSettingsFile, role: OfficeAdvisorRole): string {
  if (isCustomRole(role)) return settings.customRoles.find((item) => item.id === role)?.model ?? ''
  return settings.templates[role]?.model ?? ''
}

/**
 * D108: sets an adviser's agent. A built-in role stores it in its override, and cleanOverride drops the shipped
 * default again; a custom role is edited in place.
 */
export function setAdvisorAgent(
  settings: OfficeSettingsFile,
  role: OfficeAdvisorRole,
  agent: OfficeDeveloperAgent
): OfficeSettingsFile {
  return isCustomRole(role)
    ? updateCustomRole(settings, role, { agent })
    : setTemplateOverride(settings, role, { agent })
}

/** D108: sets an adviser's model ('' = its agent's default), stored like the agent. */
export function setAdvisorModel(
  settings: OfficeSettingsFile,
  role: OfficeAdvisorRole,
  model: string
): OfficeSettingsFile {
  return isCustomRole(role)
    ? updateCustomRole(settings, role, { model })
    : setTemplateOverride(settings, role, { model })
}

/** D106: the Developer settings' agent; the choice is stored explicitly so the form shows it. */
export function setDeveloperAgent(
  settings: OfficeSettingsFile,
  agent: OfficeDeveloperAgent
): OfficeSettingsFile {
  if (settings.developer.agent === agent) return settings
  return { ...settings, developer: { ...settings.developer, agent } }
}

/**
 * D106: why a developer model is refused, or null. An OpenCode model is "provider/model", so only that agent may
 * use a slash; the length cap is the same for both.
 */
export function developerModelProblem(
  model: string,
  agent: OfficeDeveloperAgent
): string | null {
  return agentModelProblem(model, agent, 'developer')
}

/** D108: an adviser's model follows the same per-agent rules as a developer's. */
export function advisorModelProblem(model: string, agent: OfficeDeveloperAgent): string | null {
  return agentModelProblem(model, agent, 'adviser')
}

/** The shared check behind both model fields; `who` is the word the message names. */
function agentModelProblem(
  model: string,
  agent: OfficeDeveloperAgent,
  who: 'developer' | 'adviser'
): string | null {
  const trimmed = model.trim()
  if (trimmed.length > DEVELOPER_MODEL_MAX) {
    return `The ${who} model name must be ${String(DEVELOPER_MODEL_MAX)} characters or fewer.`
  }
  if (trimmed.length === 0) return null
  const pattern = agent === 'opencode' ? OPENCODE_MODEL_PATTERN : MODEL_PATTERN
  if (pattern.test(trimmed)) return null
  return agent === 'opencode'
    ? `The ${who} model name may use letters, digits and . _ : / [ ] - only.`
    : `The ${who} model name may use letters, digits and . _ : [ ] = - only.`
}

/** D107: the hint under a developer model field, per agent. */
export function developerModelHint(agent: OfficeDeveloperAgent): string {
  if (agent === 'opencode') {
    return "provider/model, e.g. opencode-go/deepseek-v4.1-flash; empty = OpenCode's default."
  }
  if (agent === 'cursor') return "Cursor model, e.g. sonnet-4 or gpt-5; empty = Cursor's default."
  return "Empty uses the Office model; when that is empty too, Claude's default."
}

/** D107: the placeholder of a developer model field, per agent. */
export function developerModelPlaceholder(agent: OfficeDeveloperAgent): string {
  if (agent === 'opencode') return 'opencode-go/deepseek-v4.1-flash'
  if (agent === 'cursor') return 'sonnet-4'
  return 'Office model'
}
