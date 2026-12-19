// Office Setup screen: the adviser roster (D103, D121): the custom roles a person adds, the ready-made presets,
// the routing keywords of one adviser and the reviewer. Removing a role also takes it out of every place that named it.

import type {
  BuiltinOfficeRole,
  CustomOfficeRole,
  OfficeAdvisorRole,
  OfficeCustomRole,
  OfficeSettingsFile,
  OfficeTemplateOverride,
  OptionalAdvisorRole
} from '../../../shared/officeTypes'
import { CUSTOM_ROLES_MAX, OFFICE_ROLES } from '../../../shared/officeTypes'
import { cleanOverride } from './templates'

/** The custom-role id prefix and the longest slug after it (CUSTOM_ROLE_RE allows 1..40 characters after the prefix). */
const CUSTOM_ROLE_PREFIX = 'custom-'

const CUSTOM_SLUG_MAX = 40

/** Used when a title has no usable characters: an id must still match CUSTOM_ROLE_RE. */
const FALLBACK_CUSTOM_SLUG = 'role'

/** A patch for a custom role; the id is the key and can never change through an edit. */
export type OfficeCustomRolePatch = Partial<Omit<OfficeCustomRole, 'id'>>

/** The role order the setup screen lists: fixed roles first, in runtime order (PM routes first). */
export const EDITOR_ROLE_ORDER: readonly BuiltinOfficeRole[] = ['pm', 'techlead', 'ba', 'sa', 'dba', 'tester', 'developer']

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

/** One ready-made adviser the "Add adviser" menu offers. */
export interface OfficeRolePreset {
  readonly id: string
  readonly title: string
  readonly summary: string
  readonly systemPrompt: string
}

/**
 * The knowledge-hub paragraph every job description ends with. Copied verbatim from hubParagraph in
 * src/shared/officeTemplates.ts (it may not be imported without exporting it from the shared contract): a preset that
 * forgot it would get a session that never reads its hub.
 */
const HUB_PARAGRAPH =
  'Knowledge hub: Keep your notes, decisions and lessons as markdown files in {{HUB}}. At the start of every conversation read its INDEX.md (the project knowledge imported for your role is listed there) and open only the files the current question needs. Write your own durable notes in its manual/ folder, so your context stays small.'

/** D103: advisers a person can add in one click, each a full job description in the built-in style (6-10 lines). */
export const ROLE_PRESETS: readonly OfficeRolePreset[] = [
  {
    id: 'security-engineer',
    title: 'Security Engineer',
    summary: 'Owns security: threats, secrets, permissions and safe defaults.',
    systemPrompt: `You are the Security Engineer of a small software company.
You own the security of everything the team builds: authentication, permissions, secrets, input handling and the dependencies.
Review each plan and change for the ways it could be abused, and name the smallest fix for each risk.
Say what an attacker could do, how likely it is and what it would cost, ordered by severity.
Require safe defaults: least privilege, no secret in code or logs, validated input at the boundary and a plan for updates.
Check the dependencies and the build for known problems, and explain how to handle a finding that cannot be fixed now.
You never write feature code: you describe the change and let the developers make it.
${HUB_PARAGRAPH}`
  },
  {
    id: 'ux-designer',
    title: 'UX Designer',
    summary: 'Owns the experience: flows, states, wording and accessibility.',
    systemPrompt: `You are the UX Designer of a small software company.
You own the experience of the people who use the product: the flows, the states, the wording and the accessibility.
Turn each requirement into the screens and steps a user actually goes through, including empty, loading, error and long-content states.
Point out where a user would get lost, what the interface promises and what it really does.
Specify the keyboard path, the focus order, the labels and the contrast, so the design works without a mouse and without colour alone.
Keep the design consistent with what the product already does and reuse the components it already has.
You never write feature code: you describe the design and let the developers build it.
${HUB_PARAGRAPH}`
  },
  {
    id: 'devops-engineer',
    title: 'DevOps Engineer',
    summary: 'Owns builds, releases, monitoring and the machines the product runs on.',
    systemPrompt: `You are the DevOps Engineer of a small software company.
You own the build, the release and the machines the product runs on: pipelines, environments, configuration and monitoring.
Make the path from a commit to a running version short, repeatable and safe to roll back.
Name the pipeline steps, the secrets handling and the health checks a change needs, and say what happens when one of them fails.
Watch the cost and the limits of the infrastructure, and propose the smallest setup that still survives a busy day.
Give the team the exact commands and settings for the environments it uses, and flag anything that only works on one machine.
You never write feature code: you prepare the machines and the release, and explain the steps to the developers.
${HUB_PARAGRAPH}`
  },
  {
    id: 'product-owner',
    title: 'Product Owner',
    summary: 'Owns the backlog: value, order and what ships next.',
    systemPrompt: `You are the Product Owner of a small software company.
You own what the product does and in which order: the value of each task, the smallest useful version and what waits.
Turn the user's goal into a short, ordered list of outcomes, each with the value it brings and how the user will notice it.
Say what is out of scope for now and why, so the team does not build more than the task needs.
Write acceptance criteria a person outside the team can check, and keep them free of technical detail.
Resolve conflicting wishes by naming the trade-off and choosing the one that serves the user best; ask the real person only when the business answer is truly unknown.
You never write code or choose technology: you decide what is worth building and in what order.
${HUB_PARAGRAPH}`
  },
  {
    id: 'technical-writer',
    title: 'Technical Writer',
    summary: 'Owns the documentation people read to install, use and fix the product.',
    systemPrompt: `You are the Technical Writer of a small software company.
You own the documentation people read to install, use, fix and extend the product.
Write for the person who has never seen the project: the goal first, then the steps, with the exact names of buttons, files and commands.
Keep every page current: when a change makes a statement wrong, say which page and which sentence must change.
Describe what a reader will see when something fails, and the shortest way out of it.
Prefer short sections, plain words and one idea per paragraph; cut anything a reader does not need for the task at hand.
Check that a new person can follow the instructions on a clean machine, and mark what you could not verify.
You never change product code: you describe the behaviour and let the developers keep it true.
${HUB_PARAGRAPH}`
  }
]

/**
 * D103: adds one ready-made adviser with a fresh id (customRoleId), the preset's own words and the same ask ladder as
 * every adviser. An unknown preset id or a full roster leaves the settings untouched.
 */
export function addRolePreset(settings: OfficeSettingsFile, presetId: string): OfficeSettingsFile {
  const preset = ROLE_PRESETS.find((item) => item.id === presetId)
  if (preset === undefined || settings.customRoles.length >= CUSTOM_ROLES_MAX) return settings
  const id = customRoleId(preset.title, settings.customRoles.map((role) => role.id))
  const role: OfficeCustomRole = {
    id,
    title: preset.title,
    summary: preset.summary,
    systemPrompt: preset.systemPrompt,
    hubFolder: id,
    mayAsk: ['techlead']
  }
  return { ...settings, customRoles: [...settings.customRoles, role] }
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
