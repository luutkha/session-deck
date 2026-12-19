// Office Setup screen: the per-role template overrides (D103): what a built-in role says instead of the shipped
// template. An override that no longer differs from the default is dropped, so "Reset to default" is simply "no key".
// cleanOverride is exported for the roles module, which drops a removed role from every override.

import type {
  BuiltinOfficeRole,
  OfficeRole,
  OfficeRoleTemplate,
  OfficeSettingsFile,
  OfficeTemplateOverride
} from '../../../shared/officeTypes'
import { DEFAULT_OFFICE_TEMPLATES, hubFolderName, resolveTemplate } from '../../../shared/officeTemplates'
import { DEFAULT_ADVISOR_AGENT } from './shared'

/** true when both lists name the same roles, whatever their order (the ask checkboxes do not promise an order). */
function sameRoleSet(left: readonly OfficeRole[], right: readonly OfficeRole[]): boolean {
  const a = new Set<OfficeRole>(left)
  const b = new Set<OfficeRole>(right)
  if (a.size !== b.size) return false
  for (const role of a) {
    if (!b.has(role)) return false
  }
  return true
}

type MutableOverride = { -readonly [K in keyof OfficeTemplateOverride]: OfficeTemplateOverride[K] }

/**
 * Keeps only the fields that really differ from the shipped template: a blank value, a value equal to the default, or an
 * equal mayAsk set is stored as "no override". The value itself is kept as typed (trailing blanks included) so a text
 * field does not fight the caret while the user types; main trims it when the settings are saved.
 */
export function cleanOverride(role: BuiltinOfficeRole, raw: OfficeTemplateOverride): OfficeTemplateOverride {
  const base = DEFAULT_OFFICE_TEMPLATES[role]
  const out: MutableOverride = {}
  const textFields = ['title', 'summary', 'systemPrompt'] as const
  for (const field of textFields) {
    const value = raw[field]
    if (typeof value === 'string' && value.trim().length > 0 && value.trim() !== base[field]) out[field] = value
  }
  const hubFolder = raw.hubFolder
  if (typeof hubFolder === 'string' && hubFolder.trim().length > 0 && hubFolderName(hubFolder) !== base.hubFolder) {
    out.hubFolder = hubFolder
  }
  const mayAsk = raw.mayAsk
  if (Array.isArray(mayAsk)) {
    const next = [...new Set<OfficeRole>(mayAsk)]
    if (!sameRoleSet(next, base.mayAsk)) out.mayAsk = next
  }
  // D108: the shipped agent (Claude) and an empty model are the defaults, so they are never stored.
  if (raw.agent !== undefined && raw.agent !== DEFAULT_ADVISOR_AGENT) out.agent = raw.agent
  if (typeof raw.model === 'string' && raw.model.trim().length > 0) out.model = raw.model
  // D120: '' is "the agent's default", so only a real effort is stored and an effort alone never keeps "Edited" on.
  if (raw.effort !== undefined && raw.effort !== '') out.effort = raw.effort
  return out
}

/**
 * Merges a patch into a built-in role's override and removes what no longer differs from the default. An override that
 * ends up empty is dropped, so `templates` has no dead keys and "Reset to default" is simply "no key".
 */
export function setTemplateOverride(
  settings: OfficeSettingsFile,
  role: BuiltinOfficeRole,
  patch: OfficeTemplateOverride
): OfficeSettingsFile {
  const current = settings.templates[role] ?? {}
  const next = cleanOverride(role, { ...current, ...patch })
  const templates: Partial<Record<BuiltinOfficeRole, OfficeTemplateOverride>> = { ...settings.templates }
  if (Object.keys(next).length === 0) {
    delete templates[role]
  } else {
    templates[role] = next
  }
  return { ...settings, templates }
}

/** Drops every override of one built-in role, back to the shipped template. */
export function resetTemplate(settings: OfficeSettingsFile, role: BuiltinOfficeRole): OfficeSettingsFile {
  if (settings.templates[role] === undefined) return settings
  const templates: Partial<Record<BuiltinOfficeRole, OfficeTemplateOverride>> = { ...settings.templates }
  delete templates[role]
  return { ...settings, templates }
}

/** The template the role's session actually starts with (default merged with the override, or the custom definition). */
export function effectiveTemplate(settings: OfficeSettingsFile, role: OfficeRole): OfficeRoleTemplate {
  return resolveTemplate(role, settings)
}
