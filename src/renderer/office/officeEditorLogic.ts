// Office mode (D102): pure logic for the Settings editors (role templates, custom adviser roles, workflow). No React, no
// IO: every function takes the whole OfficeSettingsFile and returns a new one, so the form keeps one draft and saves it
// through the existing onSave(settings) IPC. All of it is unit-tested in officeEditorLogic.test.ts.

import type {
  BuiltinOfficeRole,
  CustomOfficeRole,
  OfficeAdvisorRole,
  OfficeCustomRole,
  OfficeRole,
  OfficeRoleTemplate,
  OfficeSettingsFile,
  OfficeTemplateOverride,
  OptionalAdvisorRole
} from '../../shared/officeTypes'
import { CUSTOM_ROLES_MAX, OFFICE_ROLES, isAdvisorRole } from '../../shared/officeTypes'
import { DEFAULT_OFFICE_TEMPLATES, hubFolderName, resolveTemplate } from '../../shared/officeTemplates'

// The renderer may not import src/main, so these mirror src/main/office/officeConfigFile.ts. Keep them equal: a form that
// accepts a value main refuses would fail only after a save round-trip.
/** Mirrors TEMPLATE_TITLE_MAX in src/main/office/officeConfigFile.ts. */
export const TEMPLATE_TITLE_MAX = 60
/** Mirrors TEMPLATE_SUMMARY_MAX in src/main/office/officeConfigFile.ts. */
export const TEMPLATE_SUMMARY_MAX = 200
/** Mirrors TEMPLATE_PROMPT_MAX in src/main/office/officeConfigFile.ts. */
export const TEMPLATE_PROMPT_MAX = 12000
/** Mirrors DEV_INSTRUCTIONS_MAX in src/main/office/officeConfigFile.ts. */
export const DEV_INSTRUCTIONS_MAX = 4000

/** The custom-role id prefix and the longest slug after it (CUSTOM_ROLE_RE allows 1..40 characters after the prefix). */
const CUSTOM_ROLE_PREFIX = 'custom-'
const CUSTOM_SLUG_MAX = 40
/** Used when a title has no usable characters: an id must still match CUSTOM_ROLE_RE. */
const FALLBACK_CUSTOM_SLUG = 'role'

/** A patch for a custom role; the id is the key and can never change through an edit. */
export type OfficeCustomRolePatch = Partial<Omit<OfficeCustomRole, 'id'>>

/** The role order the template editor lists: the fixed roles first, in the order the office runs them. */
export const EDITOR_ROLE_ORDER: readonly BuiltinOfficeRole[] = ['techlead', 'ba', 'sa', 'dba', 'developer']

/** Lowercase a-z0-9 and single dashes only, no leading/trailing dash, at most CUSTOM_SLUG_MAX characters. */
function customSlug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '')
    .slice(0, CUSTOM_SLUG_MAX)
    .replace(/-+$/, '')
}

/**
 * A free id for a new custom role: `custom-` + the title as a slug, with `-2`, `-3`... appended while the id is taken.
 * The result always matches CUSTOM_ROLE_RE (an unusable title falls back to `custom-role`).
 */
export function customRoleId(title: string, existingIds: readonly string[]): CustomOfficeRole {
  const base = customSlug(title) || FALLBACK_CUSTOM_SLUG
  const taken = new Set(existingIds)
  let candidate = `${CUSTOM_ROLE_PREFIX}${base}`
  let attempt = 1
  while (taken.has(candidate)) {
    attempt += 1
    const suffix = `-${String(attempt)}`
    // Leave room for the suffix so a 40-character slug plus "-2" still matches CUSTOM_ROLE_RE.
    const stem = base.slice(0, CUSTOM_SLUG_MAX - suffix.length).replace(/-+$/, '') || FALLBACK_CUSTOM_SLUG
    candidate = `${CUSTOM_ROLE_PREFIX}${stem}${suffix}`
  }
  return candidate as CustomOfficeRole
}

/** Adds an adviser role. A blank title is allowed while editing; editorProblems keeps Save disabled until it is filled. */
export function addCustomRole(settings: OfficeSettingsFile, title: string): OfficeSettingsFile {
  const id = customRoleId(title, settings.customRoles.map((role) => role.id))
  const role: OfficeCustomRole = {
    id,
    title: title.trim(),
    summary: '',
    systemPrompt: '',
    hubFolder: id,
    // A new adviser starts with the same question ladder as the built-in advisers.
    mayAsk: ['techlead']
  }
  return { ...settings, customRoles: [...settings.customRoles, role] }
}

/** Applies a partial edit to one custom role; an unknown id leaves the settings untouched. */
export function updateCustomRole(
  settings: OfficeSettingsFile,
  id: CustomOfficeRole,
  patch: OfficeCustomRolePatch
): OfficeSettingsFile {
  if (!settings.customRoles.some((role) => role.id === id)) return settings
  return {
    ...settings,
    customRoles: settings.customRoles.map((role) => (role.id === id ? { ...role, ...patch, id } : role))
  }
}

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
function cleanOverride(role: BuiltinOfficeRole, raw: OfficeTemplateOverride): OfficeTemplateOverride {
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

/**
 * Removes one custom role and every reference to it: the workflow (intake, routing, reviewer) and every built-in
 * override and custom role that was allowed to ask it. A stale reference would otherwise leave a session asking a role
 * that no longer exists.
 */
export function removeCustomRole(settings: OfficeSettingsFile, id: CustomOfficeRole): OfficeSettingsFile {
  if (!settings.customRoles.some((role) => role.id === id)) return settings

  const customRoles = settings.customRoles
    .filter((role) => role.id !== id)
    .map((role): OfficeCustomRole =>
      role.mayAsk.includes(id) ? { ...role, mayAsk: role.mayAsk.filter((asked) => asked !== id) } : role
    )

  const templates: Partial<Record<BuiltinOfficeRole, OfficeTemplateOverride>> = {}
  for (const role of OFFICE_ROLES) {
    const override = settings.templates[role]
    if (override === undefined) continue
    const mayAsk = override.mayAsk
    const patched =
      mayAsk !== undefined && mayAsk.includes(id)
        ? { ...override, mayAsk: mayAsk.filter((asked) => asked !== id) }
        : override
    const next = cleanOverride(role, patched)
    if (Object.keys(next).length > 0) templates[role] = next
  }

  return {
    ...settings,
    customRoles,
    templates,
    workflow: {
      ...settings.workflow,
      intake: settings.workflow.intake.filter((role) => role !== id),
      routing: settings.workflow.routing.filter((rule) => rule.role !== id),
      reviewer: settings.workflow.reviewer === id ? '' : settings.workflow.reviewer
    }
  }
}

/**
 * Switches a built-in adviser on or off. Off also takes it out of the new-task review and the reviewer slot: a disabled
 * role has no session, so keeping it there would ask a session that never starts.
 */
export function toggleAdviser(
  settings: OfficeSettingsFile,
  role: OptionalAdvisorRole,
  enabled: boolean
): OfficeSettingsFile {
  const workflow = settings.workflow
  if (enabled) {
    if (!workflow.disabledRoles.includes(role)) return settings
    return { ...settings, workflow: { ...workflow, disabledRoles: workflow.disabledRoles.filter((off) => off !== role) } }
  }
  // Already off and no stale reference to clean: the click changes nothing.
  const alreadyOff = workflow.disabledRoles.includes(role)
  if (alreadyOff && !workflow.intake.includes(role) && workflow.reviewer !== role) return settings
  return {
    ...settings,
    workflow: {
      ...workflow,
      disabledRoles: alreadyOff ? workflow.disabledRoles : [...workflow.disabledRoles, role],
      intake: workflow.intake.filter((asked) => asked !== role),
      reviewer: workflow.reviewer === role ? '' : workflow.reviewer
    }
  }
}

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

/** The full new-task review order. The Tech Lead is never in it (it is the one asking) and duplicates are collapsed. */
export function setIntake(settings: OfficeSettingsFile, roles: readonly OfficeAdvisorRole[]): OfficeSettingsFile {
  const intake = [
    ...new Set(roles.filter((role): role is OfficeAdvisorRole => isAdvisorRole(role) && role !== 'techlead'))
  ]
  return { ...settings, workflow: { ...settings.workflow, intake } }
}

/**
 * Replaces one adviser's routing keywords from its comma-separated field. Keywords are trimmed, lowercased and made
 * unique; an empty field removes the rule, because a rule with no keywords can never match.
 */
export function setRoutingKeywords(
  settings: OfficeSettingsFile,
  role: OfficeAdvisorRole,
  text: string
): OfficeSettingsFile {
  const keywords = [
    ...new Set(
      text
        .split(',')
        .map((keyword) => keyword.trim().toLowerCase())
        .filter((keyword) => keyword.length > 0)
    )
  ]
  const routing = settings.workflow.routing
  const next =
    keywords.length === 0
      ? routing.filter((rule) => rule.role !== role)
      : routing.some((rule) => rule.role === role)
        ? routing.map((rule) => (rule.role === role ? { role, keywords } : rule))
        : [...routing, { role, keywords }]
  return { ...settings, workflow: { ...settings.workflow, routing: next } }
}

/** Who must review a task before the Tech Lead closes it; '' means no reviewer. */
export function setReviewer(settings: OfficeSettingsFile, role: OfficeAdvisorRole | ''): OfficeSettingsFile {
  return { ...settings, workflow: { ...settings.workflow, reviewer: role } }
}

/**
 * Everything that stops Save, as plain sentences for the person. The same limits main enforces on save (title, summary
 * and prompt per role; developer instructions) plus the custom-role count and a missing title, which main would refuse.
 */
export function editorProblems(settings: OfficeSettingsFile): readonly string[] {
  const problems: string[] = []
  if (settings.customRoles.length > CUSTOM_ROLES_MAX) {
    problems.push(`At most ${String(CUSTOM_ROLES_MAX)} custom roles.`)
  }
  if (settings.developer.extraInstructions.length > DEV_INSTRUCTIONS_MAX) {
    problems.push(`Developer instructions must be ${String(DEV_INSTRUCTIONS_MAX)} characters or fewer.`)
  }
  for (const role of settings.customRoles) {
    if (role.title.trim().length === 0) problems.push(`The custom role "${role.id}" needs a title.`)
  }
  const roles: readonly OfficeRole[] = [...OFFICE_ROLES, ...settings.customRoles.map((role) => role.id)]
  for (const role of roles) {
    const template = effectiveTemplate(settings, role)
    const name = template.title.trim().length > 0 ? template.title.trim() : role
    if (template.title.length > TEMPLATE_TITLE_MAX) {
      problems.push(`The "${name}" title must be ${String(TEMPLATE_TITLE_MAX)} characters or fewer.`)
    }
    if (template.summary.length > TEMPLATE_SUMMARY_MAX) {
      problems.push(`The "${name}" summary must be ${String(TEMPLATE_SUMMARY_MAX)} characters or fewer.`)
    }
    if (template.systemPrompt.length > TEMPLATE_PROMPT_MAX) {
      problems.push(`The "${name}" job description must be ${String(TEMPLATE_PROMPT_MAX)} characters or fewer.`)
    }
  }
  return problems
}
