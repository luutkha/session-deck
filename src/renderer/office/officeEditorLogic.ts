// Office mode (D102, D103): pure logic for the Office setup screen (role templates, custom adviser roles, workflow
// presets, the always-consult list, the Tester gate and the role cards). No React, no IO: every function takes the whole
// OfficeSettingsFile and returns a new one, so the screen keeps one draft and saves it through the existing
// onSave(settings) IPC. All of it is unit-tested in officeEditorLogic.test.ts.

import { recoveryOn, withRecovery, type OfficeRecoveryKey } from '../../shared/officeRecovery'
import type {
  BuiltinOfficeRole,
  CustomOfficeRole,
  OfficeAdvisorRole,
  OfficeConfigExport,
  OfficeCustomRole,
  OfficeDeveloperAgent,
  OfficeDeveloperConfig,
  OfficeEffort,
  OfficeFlowPlan,
  OfficeFlowRoute,
  OfficeFlowStep,
  OfficeFlowStepKind,
  OfficeLandMode,
  OfficeRepoCommands,
  OfficeRepoView,
  OfficeRole,
  OfficeRoleTemplate,
  OfficeSettingsFile,
  OfficeTaskIntent,
  OfficeTemplateOverride,
  OptionalAdvisorRole
} from '../../shared/officeTypes'
import {
  ADVISOR_ROLES,
  CUSTOM_ROLES_MAX,
  OFFICE_EFFORTS,
  OFFICE_FLOW_ROUTES_MAX,
  OFFICE_FLOW_STEPS_MAX,
  OFFICE_JIRA_GUIDE_MAX,
  OFFICE_LAND_MODES,
  OFFICE_ROLES,
  isAdvisorRole,
  isCustomRole
} from '../../shared/officeTypes'
import { DEFAULT_OFFICE_TEMPLATES, hubFolderName, resolveTemplate } from '../../shared/officeTemplates'
import { DEFAULT_WORKFLOW_PROMPT, WORKFLOW_PROMPT_MAX, effectiveWorkflowPrompt } from '../../shared/officeWorkflowPrompt'
import { applyWorkflowPreset, activeAdvisorRoles, matchingPreset, type OfficeWorkflowPreset } from '../../shared/officeWorkflow'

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
/** Mirrors REPO_COMMAND_MAX in src/main/office/officeConfigFile.ts. D120 */
export const REPO_COMMAND_MAX = 1000
/** Mirrors COPY_FILES_MAX in src/main/office/officeConfigFile.ts. D120 */
export const COPY_FILES_MAX = 20
/** Mirrors COPY_FILE_PATH_MAX in src/main/office/officeConfigFile.ts. D120 */
export const COPY_FILE_PATH_MAX = 260
/** Mirrors isMaxParallelDevelopers in src/main/office/officeConfigFile.ts (0 = no cap). D120 */
export const MAX_PARALLEL_DEVELOPERS_MAX = 20
/** Mirrors MAX_MODEL_CHARS in src/main/office/officeConfigFile.ts. */
export const DEVELOPER_MODEL_MAX = 80
/** The characters a Claude model id uses (same rule as MODEL_RE in src/main/office/officeConfigFile.ts). */
// D107: '=' too, for Cursor's bracket form ("claude-opus-4-8[context=1m]").
const MODEL_PATTERN = /^[A-Za-z0-9._:[\]=\-]+$/
/** D106: an OpenCode model is "provider/model", so it also uses the slash. */
const OPENCODE_MODEL_PATTERN = /^[A-Za-z0-9._:/[\]-]+$/
/** D108: an adviser that names no agent runs on Claude; no model means its agent's own default. */
export const DEFAULT_ADVISOR_AGENT: OfficeDeveloperAgent = 'claude'

/**
 * The settings object is plain data built by main's parser (same keys, same order), so a JSON comparison is an exact
 * dirty check without a hand-written deep compare that would miss a field added later.
 */
export function sameOfficeSettings(left: OfficeSettingsFile, right: OfficeSettingsFile): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

/** D109: what a draft and the settings it was made from become when main pushes a new snapshot. */
export interface OfficeDraftUpdate {
  /** The settings the draft now matches when it is clean; a snapshot equal to it is "nothing new". */
  readonly base: OfficeSettingsFile
  readonly draft: OfficeSettingsFile
  /** true: the person has unsaved edits and an outside change was kept out, so the screen offers to discard them. */
  readonly conflict: boolean
}

/**
 * D109: main (or Jarvis through its Office tools) saved new settings while the screen was open. A clean draft follows
 * the snapshot at once; a draft with unsaved edits stays, and the conflict is reported instead of wiping the edits.
 * A snapshot equal to the base is not a change at all, so it leaves both the draft and any earlier conflict alone.
 */
export function nextDraftOnSnapshot(
  base: OfficeSettingsFile,
  draft: OfficeSettingsFile,
  incoming: OfficeSettingsFile
): OfficeDraftUpdate {
  if (sameOfficeSettings(incoming, base)) return { base, draft, conflict: false }
  if (sameOfficeSettings(draft, base) || sameOfficeSettings(draft, incoming)) {
    return { base: incoming, draft: incoming, conflict: false }
  }
  return { base, draft, conflict: true }
}

/** D109: "Discard my edits": the draft and its base both become the snapshot main has now. */
export function discardDraft(settings: OfficeSettingsFile): OfficeDraftUpdate {
  return { base: settings, draft: settings, conflict: false }
}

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

/**
 * D106: the workflow prompt as stored. A text equal to the built-in prompt is stored as '' so a later improvement
 * of DEFAULT_WORKFLOW_PROMPT still reaches the person.
 */
export function setWorkflowPrompt(settings: OfficeSettingsFile, text: string): OfficeSettingsFile {
  const stored = text === DEFAULT_WORKFLOW_PROMPT ? '' : text
  if (stored === settings.workflowPrompt) return settings
  return { ...settings, workflowPrompt: stored }
}

/**
 * D106: the values the prompt preview fills the placeholders with: the sample task and the office's own repos. The
 * lists are short on purpose; the preview shows the shape of the brief, not a real task.
 */
export function workflowPreviewValues(
  repos: readonly OfficeRepoView[]
): Readonly<Record<string, string>> {
  const repoList =
    repos.length === 0
      ? 'No repository: work in the Office folder.'
      : `Repositories: ${repos.map((repo) => `${repo.name} (${repo.id})`).join(', ')}.`
  return {
    TASK_ID: 'task-1',
    TASK_TITLE: 'Add CSV export',
    TASK_DESCRIPTION: 'People want to download the reports as a CSV file.',
    REPOS: repoList,
    LESSONS: '',
    STEPS:
      '1. PM picks the first handoff.\n2. The Tech Lead plans the work.\n3. A developer builds it.\n4. The Tester checks it.',
    ADVISERS: 'BA: Business Analyst\nSA: Solution Architect',
    ALWAYS_CONSULT: 'BA, SA',
    REVIEWER: 'Tech Lead',
    TEST_GATE: 'A passing Tester verdict is required before the task can be done.'
  }
}

/**
 * D106: applies an exported config to the current settings. The adviser templates, custom roles, workflow, workflow
 * prompt and Developer settings are replaced; the local paths, repos, model, sounds, phone page and budgets stay, so
 * an import never moves another machine's folders onto this one.
 */
export function applyImportedConfig(
  current: OfficeSettingsFile,
  config: OfficeConfigExport
): OfficeSettingsFile {
  return {
    ...current,
    templates: config.templates,
    customRoles: config.customRoles,
    workflow: config.workflow,
    workflowPrompt: config.workflowPrompt,
    developer: config.developer
  }
}

/**
 * D103: one of the three ready-made workflows (Lean / Standard / Full). Kept as its own function so the screen never
 * reaches into the shared helper and a future preset field stays in one place.
 */
export function applyPreset(settings: OfficeSettingsFile, presetId: OfficeWorkflowPreset): OfficeSettingsFile {
  return { ...settings, workflow: applyWorkflowPreset(settings.workflow, presetId) }
}

/** The preset the workflow currently matches, or undefined for a custom mix (shown as "Custom"). */
export function currentPreset(settings: OfficeSettingsFile): OfficeWorkflowPreset | undefined {
  return matchingPreset(settings.workflow)
}

/** How a role card is presented: the fixed Tech Lead, a built-in adviser, the person's own adviser, or the Developer. */
export type OfficeRoleCardKind = 'fixed' | 'optional' | 'custom' | 'developer'

/** One card of the Team grid, ready to render (no lookups left to the component). */
export interface OfficeRoleCard {
  readonly role: OfficeRole
  readonly title: string
  readonly summary: string
  readonly kind: OfficeRoleCardKind
  /** false only for a built-in adviser switched off in the workflow; the Tech Lead and Developers are always on. */
  readonly enabled: boolean
  /** true when this built-in role stores an override (the card shows "Edited"). */
  readonly overridden: boolean
  /** D108: the agent of an adviser card; absent for the Developer (it has its own settings). */
  readonly agent?: OfficeDeveloperAgent
}

/**
 * D103: the Team grid, in display order: PM, Tech Lead, built-in advisers (BA, SA, DBA, Tester), custom advisers, then
 * the Developer (it is a card like the rest, but edited with the developer settings).
 */
export function roleCards(settings: OfficeSettingsFile): readonly OfficeRoleCard[] {
  const order: readonly OfficeRole[] = [
    'pm',
    'techlead',
    'ba',
    'sa',
    'dba',
    'tester',
    ...settings.customRoles.map((role) => role.id),
    'developer'
  ]
  return order.map((role): OfficeRoleCard => {
    const template = effectiveTemplate(settings, role)
    const custom = isCustomRole(role)
    const kind: OfficeRoleCardKind =
      role === 'developer' ? 'developer' : role === 'techlead' || role === 'pm' ? 'fixed' : custom ? 'custom' : 'optional'
    // Only the four optional built-ins can be off; PM/Tech Lead, custom advisers and the Developer always run.
    const enabled =
      role === 'ba' || role === 'sa' || role === 'dba' || role === 'tester'
        ? !settings.workflow.disabledRoles.includes(role)
        : true
    // D108: the Developer card shows its own agent in the Developer settings, not here.
    const agent = role === 'developer' ? undefined : advisorAgent(settings, role)
    return {
      role,
      title: template.title,
      summary: template.summary,
      kind,
      enabled,
      overridden: !isCustomRole(role) && settings.templates[role] !== undefined,
      ...(agent !== undefined ? { agent } : {})
    }
  })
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

// D120: how work moves and lands, the per-role effort, the repo commands and the Jira guide. Every reader goes through the
// D120 default, because an older settings file has none of these keys and must keep working unchanged.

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

/** D120: the empty commands of a repo the person has not set up yet. */
export const EMPTY_REPO_COMMANDS: OfficeRepoCommands = { test: '', build: '', setup: '', copyFiles: [] }

/** D120: one repo's commands; a repo with none reads as empty (never undefined at the field). */
export function repoCommandsFor(settings: OfficeSettingsFile, repoId: string): OfficeRepoCommands {
  return settings.repoCommands?.[repoId] ?? EMPTY_REPO_COMMANDS
}

/** true when every field is blank: such an entry is dropped instead of saved as a dead key. */
function isEmptyRepoCommands(commands: OfficeRepoCommands): boolean {
  return (
    commands.test.trim().length === 0 &&
    commands.build.trim().length === 0 &&
    commands.setup.trim().length === 0 &&
    commands.copyFiles.length === 0
  )
}

/** D120: stores one repo's commands; an all-empty entry is removed from repoCommands. */
export function setRepoCommands(
  settings: OfficeSettingsFile,
  repoId: string,
  commands: OfficeRepoCommands
): OfficeSettingsFile {
  if (repoId.trim().length === 0) return settings
  const all: Record<string, OfficeRepoCommands> = { ...(settings.repoCommands ?? {}) }
  if (isEmptyRepoCommands(commands)) {
    delete all[repoId]
  } else {
    all[repoId] = commands
  }
  return { ...settings, repoCommands: all }
}

/** D120: the three shell commands of a repo, in the order the form shows them. */
export type OfficeRepoCommandField = 'test' | 'build' | 'setup'
export const OFFICE_REPO_COMMAND_FIELDS: readonly OfficeRepoCommandField[] = ['test', 'build', 'setup']

/** D120: replaces one command of a repo. */
export function setRepoCommand(
  settings: OfficeSettingsFile,
  repoId: string,
  field: OfficeRepoCommandField,
  value: string
): OfficeSettingsFile {
  const current = repoCommandsFor(settings, repoId)
  return setRepoCommands(settings, repoId, { ...current, [field]: value })
}

/** D120: the "Copy into new worktrees" field: one relative path per line, blanks dropped, duplicates collapsed. */
export function parseCopyFiles(text: string): readonly string[] {
  return [
    ...new Set(
      text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
    )
  ]
}

/** D120: replaces a repo's copy list from its textarea text. */
export function setRepoCopyFiles(settings: OfficeSettingsFile, repoId: string, text: string): OfficeSettingsFile {
  const current = repoCommandsFor(settings, repoId)
  return setRepoCommands(settings, repoId, { ...current, copyFiles: parseCopyFiles(text) })
}

/** D120: the inline problems of one repo's commands; null = that field is fine. */
export interface OfficeRepoCommandsProblems {
  readonly test: string | null
  readonly build: string | null
  readonly setup: string | null
  readonly copyFiles: string | null
}

/** D120: a command is one shell line; the same cap main enforces (measured trimmed). */
function repoCommandProblem(value: string): string | null {
  return value.trim().length > REPO_COMMAND_MAX
    ? `Must be ${String(REPO_COMMAND_MAX)} characters or fewer.`
    : null
}

/** D120: the same rule main applies to a copy path: relative, short, no drive letter and no "..". */
function copyPathProblem(path: string): string | null {
  if (path.length === 0 || path.length > COPY_FILE_PATH_MAX) {
    return `Each path must be ${String(COPY_FILE_PATH_MAX)} characters or fewer.`
  }
  if (path.includes('\0')) return 'A path cannot contain control characters.'
  if (/^[\\/]/.test(path)) return 'Use a path relative to the repository.'
  if (/^[A-Za-z]:/.test(path)) return 'A drive letter is not a relative path.'
  if (path.split(/[\\/]+/).includes('..')) return 'A path cannot contain "..".'
  return null
}

/** D120: what blocks Save in one repo's commands, as short inline sentences. */
export function repoCommandsProblems(commands: OfficeRepoCommands): OfficeRepoCommandsProblems {
  const copyFiles =
    commands.copyFiles.length > COPY_FILES_MAX
      ? `At most ${String(COPY_FILES_MAX)} paths.`
      : (commands.copyFiles.map(copyPathProblem).find((problem) => problem !== null) ?? null)
  return {
    test: repoCommandProblem(commands.test),
    build: repoCommandProblem(commands.build),
    setup: repoCommandProblem(commands.setup),
    copyFiles
  }
}

/** D120: the person's Jira guide; '' = Jira stays off. */
export function jiraGuide(settings: OfficeSettingsFile): string {
  return settings.jiraGuide ?? ''
}

/** D120: stores the guide as typed (main trims it on save); the cap is checked by editorProblems. */
export function setJiraGuide(settings: OfficeSettingsFile, text: string): OfficeSettingsFile {
  if (jiraGuide(settings) === text) return settings
  return { ...settings, jiraGuide: text }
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

// D121: the person's own flow. Absent in the settings = the built-in flow; these helpers keep the draft's flowPlan in
// one place so every section round-trips it unchanged and only Compile's "Use this flow" ever sets it.

/** D121: the draft's flow, or undefined while the office follows the built-in flow. */
export function flowPlanOf(settings: OfficeSettingsFile): OfficeFlowPlan | undefined {
  return settings.flowPlan
}

/** D121: puts a compiled flow in the draft; undefined removes the key so the office is back on the built-in flow. */
export function setFlowPlan(
  settings: OfficeSettingsFile,
  plan: OfficeFlowPlan | undefined
): OfficeSettingsFile {
  if (plan === undefined) {
    if (settings.flowPlan === undefined) return settings
    const next: OfficeSettingsFile = { ...settings }
    delete (next as { flowPlan?: OfficeFlowPlan }).flowPlan
    return next
  }
  return { ...settings, flowPlan: plan }
}

/**
 * D121: the one status line of the "Your flow" section. `formatDate` is passed in so the helper stays pure and the
 * screen decides how a local date time reads. D122: names the plan version (an older saved plan is version 1).
 */
export function flowStatusText(
  plan: OfficeFlowPlan | undefined,
  formatDate: (at: number) => string
): string {
  return plan === undefined
    ? 'Using the built-in flow'
    : `Using your flow: ${String(plan.routes.length)} routes, compiled ${formatDate(plan.compiledAt)} · version ${String(plan.version ?? 1)}`
}

/**
 * D122: the role ids a hand-edited flow may name, exactly as main's flowRoles builds them (every built-in adviser plus
 * the office's own custom roles). A step naming a switched-off adviser still saves; the section warns about it.
 */
export function flowAdvisorRoles(settings: OfficeSettingsFile): readonly OfficeAdvisorRole[] {
  return [...ADVISOR_ROLES, ...settings.customRoles.map((role) => role.id)]
}

/** D122: the adviser roles an advise or review step may actually name (the PM and the Tester cannot take one). */
export function flowStepRoleChoices(settings: OfficeSettingsFile): readonly OfficeAdvisorRole[] {
  return flowAdvisorRoles(settings).filter((role) => role !== 'pm' && role !== 'tester')
}

/** A free route id from a name ("Bug fix" -> "bug-fix"), with a numeric suffix while the id is taken. */
export function flowRouteId(name: string, existingIds: readonly string[]): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+/, '')
      .replace(/-+$/, '')
      .slice(0, 36)
      .replace(/-+$/, '') || 'route'
  const taken = new Set(existingIds)
  if (!taken.has(base)) return base
  let attempt = 1
  let candidate = base
  while (taken.has(candidate)) {
    attempt += 1
    candidate = `${base}-${String(attempt)}`
  }
  return candidate
}

/** D122: the words of a route's match, from the comma-separated field: trimmed, lowercased, no blanks or duplicates. */
export function parseFlowKeywords(text: string): readonly string[] {
  return [
    ...new Set(
      text
        .split(',')
        .map((keyword) => keyword.trim().toLowerCase())
        .filter((keyword) => keyword.length > 0)
    )
  ]
}

/** Replaces one route in a plan, leaving the other routes and the plan's own fields alone. */
function replaceRoute(plan: OfficeFlowPlan, routeId: string, route: OfficeFlowRoute): OfficeFlowPlan {
  if (!plan.routes.some((candidate) => candidate.id === routeId)) return plan
  return { ...plan, routes: plan.routes.map((candidate) => (candidate.id === routeId ? route : candidate)) }
}

/** D122: what an edit may change on a step; an absent field keeps what the step had, `undefined` removes it. */
export interface OfficeFlowStepPatch {
  readonly kind?: OfficeFlowStepKind
  readonly role?: OfficeAdvisorRole | undefined
  readonly landMode?: OfficeLandMode | undefined
  readonly note?: string | undefined
  readonly when?: 'always' | 'risky' | undefined
  readonly timeoutMinutes?: number | undefined
  readonly model?: string | undefined
  readonly effort?: OfficeEffort | undefined
}

/** The step a kind starts as: an adviser defaults to the SA, an approval asks only for a risky change. */
function newFlowStep(kind: OfficeFlowStepKind): OfficeFlowStep {
  if (kind === 'advise' || kind === 'review') return { kind, role: 'sa' }
  if (kind === 'approve') return { kind, when: 'risky' }
  return { kind }
}

/** Where a new step goes: before a trailing report, otherwise at the end (the order validation still has the last word). */
function newStepIndex(steps: readonly OfficeFlowStep[]): number {
  const last = steps[steps.length - 1]
  return last !== undefined && last.kind === 'report' ? steps.length - 1 : steps.length
}

/** D122: the step after applying a patch, with only the fields its kind allows (a changed kind drops the old extras). */
function patchedStep(current: OfficeFlowStep, patch: OfficeFlowStepPatch): OfficeFlowStep {
  const has = (key: keyof OfficeFlowStepPatch): boolean => Object.prototype.hasOwnProperty.call(patch, key)
  const kind = patch.kind ?? current.kind
  const sameKind = kind === current.kind
  const step: {
    kind: OfficeFlowStepKind
    role?: OfficeAdvisorRole
    landMode?: OfficeLandMode
    note?: string
    when?: 'always' | 'risky'
    timeoutMinutes?: number
    model?: string
    effort?: OfficeEffort
  } = { kind }
  if (kind === 'advise' || kind === 'review') {
    const role = has('role') ? patch.role : sameKind ? current.role : undefined
    step.role = role ?? 'sa'
  }
  if (kind === 'land') {
    const mode = has('landMode') ? patch.landMode : sameKind ? current.landMode : undefined
    if (mode !== undefined) step.landMode = mode
  }
  // A note belongs to no kind: it survives a kind change unless the person clears it.
  const rawNote = has('note') ? patch.note : current.note
  const note = rawNote === undefined ? '' : rawNote.trim()
  if (note.length > 0) step.note = note
  if (kind === 'approve') {
    const when = has('when') ? patch.when : sameKind ? current.when : undefined
    step.when = when ?? 'risky'
    const minutes = has('timeoutMinutes') ? patch.timeoutMinutes : sameKind ? current.timeoutMinutes : undefined
    if (minutes !== undefined) step.timeoutMinutes = minutes
  }
  if (kind === 'develop' || kind === 'test') {
    const rawModel = has('model') ? patch.model : sameKind ? current.model : undefined
    const model = rawModel === undefined ? '' : rawModel.trim()
    if (model.length > 0) step.model = model
    const effort = has('effort') ? patch.effort : sameKind ? current.effort : undefined
    if (effort !== undefined && effort !== '') step.effort = effort
  }
  return step
}

/** D122: puts a step at the end (or before a trailing report); a full route or an unknown id changes nothing. */
export function addStep(
  plan: OfficeFlowPlan,
  routeId: string,
  kind: OfficeFlowStepKind,
  index?: number
): OfficeFlowPlan {
  const route = plan.routes.find((candidate) => candidate.id === routeId)
  if (route === undefined || route.steps.length >= OFFICE_FLOW_STEPS_MAX) return plan
  const at =
    index === undefined
      ? newStepIndex(route.steps)
      : Math.min(Math.max(Math.trunc(index), 0), route.steps.length)
  const steps = [...route.steps]
  steps.splice(at, 0, newFlowStep(kind))
  return replaceRoute(plan, routeId, { ...route, steps })
}

/** D122: removes one step; an unknown route or index changes nothing (validation refuses a route with no steps). */
export function removeStep(plan: OfficeFlowPlan, routeId: string, index: number): OfficeFlowPlan {
  const route = plan.routes.find((candidate) => candidate.id === routeId)
  if (route === undefined || index < 0 || index >= route.steps.length) return plan
  return replaceRoute(plan, routeId, {
    ...route,
    steps: route.steps.filter((_step, stepIndex) => stepIndex !== index)
  })
}

/** D122: moves one step up (-1) or down (+1); the edges and a zero delta leave the plan alone. */
export function moveStep(plan: OfficeFlowPlan, routeId: string, index: number, delta: number): OfficeFlowPlan {
  const route = plan.routes.find((candidate) => candidate.id === routeId)
  if (route === undefined || delta === 0) return plan
  const target = index + delta
  if (index < 0 || index >= route.steps.length || target < 0 || target >= route.steps.length) return plan
  const steps = [...route.steps]
  const [moved] = steps.splice(index, 1)
  if (moved === undefined) return plan
  steps.splice(target, 0, moved)
  return replaceRoute(plan, routeId, { ...route, steps })
}

/** D122: applies a patch to one step; step fields its kind does not allow are dropped, never stored. */
export function updateStep(
  plan: OfficeFlowPlan,
  routeId: string,
  index: number,
  patch: OfficeFlowStepPatch
): OfficeFlowPlan {
  const route = plan.routes.find((candidate) => candidate.id === routeId)
  const current = route?.steps[index]
  if (route === undefined || current === undefined) return plan
  const steps = route.steps.map((step, stepIndex) =>
    stepIndex === index ? patchedStep(step, patch) : step
  )
  return replaceRoute(plan, routeId, { ...route, steps })
}

/** D122: what an edit may change on a route; `undefined` in `intent` or `keywords` means "matches any". */
export interface OfficeFlowRoutePatch {
  readonly name?: string
  readonly intent?: OfficeTaskIntent | undefined
  readonly keywords?: readonly string[] | undefined
  readonly isDefault?: boolean
}

/** D122: adds a route with the default build steps (develop, test, report); a full plan changes nothing. */
export function addRoute(plan: OfficeFlowPlan, name: string): OfficeFlowPlan {
  if (plan.routes.length >= OFFICE_FLOW_ROUTES_MAX) return plan
  const id = flowRouteId(name, plan.routes.map((route) => route.id))
  const route: OfficeFlowRoute = {
    id,
    name: name.trim().length > 0 ? name : 'New route',
    match: {},
    steps: [{ kind: 'develop' }, { kind: 'test' }, { kind: 'report' }]
  }
  return { ...plan, routes: [...plan.routes, route] }
}

/** D122: removes a route; the default becomes '' (the built-in flow) when it named the removed route. */
export function removeRoute(plan: OfficeFlowPlan, routeId: string): OfficeFlowPlan {
  if (!plan.routes.some((route) => route.id === routeId)) return plan
  return {
    ...plan,
    routes: plan.routes.filter((route) => route.id !== routeId),
    defaultRouteId: plan.defaultRouteId === routeId ? '' : plan.defaultRouteId
  }
}

/** D122: edits a route's name, its match and whether it is the default; the id never changes (tasks refer to it). */
export function updateRoute(
  plan: OfficeFlowPlan,
  routeId: string,
  patch: OfficeFlowRoutePatch
): OfficeFlowPlan {
  const route = plan.routes.find((candidate) => candidate.id === routeId)
  if (route === undefined) return plan
  const intent = 'intent' in patch ? patch.intent : route.match.intent
  const keywords = 'keywords' in patch ? patch.keywords : route.match.keywords
  const normalized = keywords === undefined ? undefined : parseFlowKeywords(keywords.join(','))
  const match: OfficeFlowRoute['match'] = {
    ...(intent === undefined ? {} : { intent }),
    ...(normalized === undefined || normalized.length === 0 ? {} : { keywords: normalized })
  }
  const next = replaceRoute(plan, routeId, {
    ...route,
    name: patch.name ?? route.name,
    match
  })
  if (patch.isDefault === true) return { ...next, defaultRouteId: routeId }
  if (patch.isDefault === false && next.defaultRouteId === routeId) {
    return { ...next, defaultRouteId: '' }
  }
  return next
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
  const developerModelProblemText = developerModelProblem(settings.developer.model, developerAgent(settings))
  if (developerModelProblemText !== null) {
    problems.push(developerModelProblemText)
  }
  // D108: every adviser's model follows its own agent's rules; one line per distinct problem is enough.
  const adviserRoles: readonly OfficeAdvisorRole[] = [
    ...ADVISOR_ROLES,
    ...settings.customRoles.map((role) => role.id)
  ]
  for (const role of adviserRoles) {
    const problem = advisorModelProblem(advisorModel(settings, role), advisorAgent(settings, role))
    if (problem !== null && !problems.includes(problem)) problems.push(problem)
  }
  if (effectiveWorkflowPrompt(settings.workflowPrompt).length > WORKFLOW_PROMPT_MAX) {
    problems.push(`The workflow prompt must be ${String(WORKFLOW_PROMPT_MAX)} characters or fewer.`)
  }
  // D120: Repo commands and the Jira guide block Save on exactly what main would refuse.
  for (const [repoId, commands] of Object.entries(settings.repoCommands ?? {})) {
    const commandProblems = repoCommandsProblems(commands)
    for (const field of OFFICE_REPO_COMMAND_FIELDS) {
      const problem = commandProblems[field]
      if (problem !== null) problems.push(`The ${field} command for "${repoId}": ${problem}`)
    }
    if (commandProblems.copyFiles !== null) {
      problems.push(`The "Copy into new worktrees" paths for "${repoId}": ${commandProblems.copyFiles}`)
    }
  }
  if (jiraGuide(settings).length > OFFICE_JIRA_GUIDE_MAX) {
    problems.push(`The Jira guide must be ${String(OFFICE_JIRA_GUIDE_MAX)} characters or fewer.`)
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
