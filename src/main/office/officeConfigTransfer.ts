// Office mode (D106): Export and Import of the adviser templates and the flow. Pure: the Office settings file stays the
// source of truth, and Import never carries paths, repos, budgets or the phone page (they belong to one PC, not to a
// shared setup). The parser reuses officeConfigFile's rules, so a config that opens here would also save there.
import { errorMessage, isRecord } from '../../shared/guards'
import type {
  OfficeAdvisorRole,
  OfficeConfigExport,
  OfficeCustomRole,
  OfficeEffort,
  OfficeFlowPlan,
  OfficeSettingsFile,
  OfficeWorkflow
} from '../../shared/officeTypes'
import { CUSTOM_ROLES_MAX, OFFICE_EFFORTS, OFFICE_ROLES } from '../../shared/officeTypes'
import { asFlowPlan } from '../../shared/officeFlowPlan'
import {
  filterWorkflowRoles,
  flowRoles,
  parseCustomRole,
  parseCustomRoles,
  parseTemplates,
  parseWorkflow,
  validateDeveloperSettings,
  validateWorkflowPrompt
} from './officeConfigFile'

const CONFIG_KIND = 'sessiondeck-office-config' as const
const CONFIG_VERSION = 1 as const

/**
 * D106/D121: the export carries the person's flow too (it is flow, like the workflow and its prompt), so the shared
 * OfficeConfigExport shape is widened here rather than in the frozen contract. An old file without it stays valid.
 */
export type OfficeConfigExportWithFlow = OfficeConfigExport & { readonly flowPlan?: OfficeFlowPlan }

/** The one message the person sees for "you picked some other JSON file". */
const NOT_A_CONFIG = 'This is not a SessionDeck Office config file.'

/** What Export writes: the templates, the flow and the Developer settings, and nothing tied to this PC. */
export function buildConfigExport(settings: OfficeSettingsFile, now: number): OfficeConfigExportWithFlow {
  return {
    kind: CONFIG_KIND,
    version: CONFIG_VERSION,
    exportedAt: now,
    templates: settings.templates,
    customRoles: settings.customRoles,
    workflow: settings.workflow,
    workflowPrompt: settings.workflowPrompt,
    // A developer always has an agent; an old in-memory file without one is Claude.
    developer: { ...settings.developer, agent: settings.developer.agent ?? 'claude' },
    // D121: absent in the settings means the built-in flow, so the file says nothing rather than "null".
    ...(settings.flowPlan === undefined ? {} : { flowPlan: settings.flowPlan })
  }
}

/** A part that is read strictly: its own message is kept, prefixed with the part the person has to fix. */
function readPart<T>(part: string, read: () => T): T {
  try {
    return read()
  } catch (error) {
    throw new Error(`The Office config file's ${part} part is broken: ${errorMessage(error)}`)
  }
}

/**
 * D121: the file's own flow, validated against the custom roles it carries (a route naming a role the file does not
 * have could never run). A file from before flows has none, which means the built-in flow.
 */
function readFlowPlan(value: unknown, customRoles: readonly OfficeCustomRole[]): OfficeFlowPlan | undefined {
  if (value === undefined || value === null) return undefined
  return asFlowPlan(value, flowRoles(customRoles), Date.now())
}

/**
 * The parsed file Import read, or a plain Error for a file that is not one of ours. Every part goes through the same
 * rules as officeConfigFile (a broken part names itself); unknown template roles are dropped, never refused.
 */
export function parseConfigImport(raw: unknown): OfficeConfigExportWithFlow {
  if (!isRecord(raw) || raw.kind !== CONFIG_KIND || raw.version !== CONFIG_VERSION) {
    throw new Error(NOT_A_CONFIG)
  }
  if (typeof raw.exportedAt !== 'number' || !Number.isFinite(raw.exportedAt)) {
    throw new Error("The Office config file's export time is broken.")
  }
  if (!isRecord(raw.templates)) throw new Error("The Office config file's templates are broken.")
  if (!Array.isArray(raw.customRoles)) throw new Error("The Office config file's custom roles are broken.")
  if (raw.customRoles.length > CUSTOM_ROLES_MAX) {
    throw new Error(`The Office config file's custom roles are broken: at most ${CUSTOM_ROLES_MAX} custom roles.`)
  }
  for (const role of raw.customRoles) {
    if (parseCustomRole(role) === null) {
      throw new Error('The Office config file\'s custom roles are broken: every role needs an id like "custom-qa" and a title.')
    }
  }
  const customRoles = parseCustomRoles(raw.customRoles)
  if (!isRecord(raw.workflow)) throw new Error("The Office config file's workflow is broken.")
  const workflow = filterWorkflowRoles(parseWorkflow(raw.workflow), customRoles)
  const workflowPrompt = readPart('workflow prompt', () => validateWorkflowPrompt(raw.workflowPrompt))
  const developer = readPart('Developer settings', () => validateDeveloperSettings(raw.developer))
  // D121: a broken flow fails the import with the reason, like the other parts; absent means the built-in flow.
  const flowPlan = readPart('flow', () => readFlowPlan(raw.flowPlan, customRoles))
  return {
    kind: CONFIG_KIND,
    version: CONFIG_VERSION,
    exportedAt: raw.exportedAt,
    templates: parseTemplates(raw.templates),
    customRoles,
    workflow,
    workflowPrompt,
    developer: { ...developer, agent: developer.agent ?? 'claude' },
    ...(flowPlan === undefined ? {} : { flowPlan })
  }
}

/** Two settings parts, compared by value: the same data in another key order is not a change. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((item, index) => sameValue(item, b[index]))
  }
  if (!isRecord(a) || !isRecord(b)) return false
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every((key) => key in b && sameValue(a[key], b[key]))
}

/** The titles of a role list for one change line, "none" when the list is empty. */
function titles(roles: readonly OfficeAdvisorRole[], titleOf: (role: string) => string): string {
  return roles.length > 0 ? roles.map((role) => titleOf(role)).join(', ') : 'none'
}

/** D108: the agent a stored template asks for (absent = Claude), for the change line. */
function storedAgent(value: unknown): string {
  return isRecord(value) && typeof value.agent === 'string' ? value.agent : 'claude'
}

/** D108: a stored model (absent or empty = the agent's own default). */
function storedModel(value: unknown): string {
  return isRecord(value) && typeof value.model === 'string' ? value.model : ''
}

/** D120: a stored effort; absent or unknown means the agent's default (undefined). '' is a chosen default. */
function storedEffort(value: unknown): OfficeEffort | undefined {
  return isRecord(value) ? OFFICE_EFFORTS.find((effort) => effort === value.effort) : undefined
}

/** D120: the effort in words for a change line ("low", or "default" for ''/absent). */
function effortText(effort: OfficeEffort | undefined): string {
  return effort === undefined || effort === '' ? 'default' : effort
}

/** D108: what a template change means in words (" (agent opencode, model opus)"); empty when only other fields moved. */
function templateDetail(before: unknown, after: unknown): string {
  const details: string[] = []
  if (storedAgent(before) !== storedAgent(after)) details.push(`agent ${storedAgent(after)}`)
  if (storedModel(before) !== storedModel(after)) {
    details.push(storedModel(after) === '' ? 'model default' : `model ${storedModel(after)}`)
  }
  return details.length > 0 ? ` (${details.join(', ')})` : ''
}

/** One "Workflow changed: ..." line per switch that differs, with the value Import would set. */
function workflowChanges(current: OfficeWorkflow, next: OfficeWorkflow, titleOf: (role: string) => string): string[] {
  const details: string[] = []
  if (current.approvePlan !== next.approvePlan) details.push(`approve plan ${next.approvePlan ? 'on' : 'off'}`)
  if (current.testBeforeDone !== next.testBeforeDone) details.push(`test gate ${next.testBeforeDone ? 'on' : 'off'}`)
  if (current.reviewBeforeLand !== next.reviewBeforeLand) {
    details.push(`review changes before merge ${next.reviewBeforeLand ? 'on' : 'off'}`)
  }
  if (current.reviewer !== next.reviewer) {
    details.push(`reviewer ${next.reviewer === '' ? 'none' : titleOf(next.reviewer)}`)
  }
  if (!sameValue(current.disabledRoles, next.disabledRoles)) {
    details.push(`advisers off: ${titles(next.disabledRoles, titleOf)}`)
  }
  if (!sameValue(current.intake, next.intake)) {
    details.push(`always consult: ${titles(next.intake, titleOf)}`)
  }
  if (!sameValue(current.routing, next.routing)) details.push('topic routing changed')
  return details.map((detail) => `Workflow changed: ${detail}`)
}

/**
 * D120: the plain lines for the new flow fields ("Auto flow turned off", "Land mode: open a PR", ...). Old files
 * without them read as their defaults, so they produce no line.
 */
function newWorkflowChanges(current: OfficeWorkflow, next: OfficeWorkflow): string[] {
  const lines: string[] = []
  const autoFlow = next.autoFlow ?? true
  if ((current.autoFlow ?? true) !== autoFlow) lines.push(`Auto flow turned ${autoFlow ? 'on' : 'off'}`)
  const landMode = next.landMode ?? 'merge'
  if ((current.landMode ?? 'merge') !== landMode) {
    lines.push(`Land mode: ${landMode === 'pr' ? 'open a PR' : 'merge locally'}`)
  }
  const autoLand = next.autoLand ?? false
  if ((current.autoLand ?? false) !== autoLand) lines.push(`Auto-land turned ${autoLand ? 'on' : 'off'}`)
  const maxDevelopers = next.maxParallelDevelopers ?? 0
  if ((current.maxParallelDevelopers ?? 0) !== maxDevelopers) {
    lines.push(
      maxDevelopers > 0 ? `At most ${maxDevelopers} developers at once` : 'No limit on parallel developers'
    )
  }
  const autoStartBacklog = next.autoStartBacklog ?? true
  if ((current.autoStartBacklog ?? true) !== autoStartBacklog) {
    lines.push(`Auto-start backlog turned ${autoStartBacklog ? 'on' : 'off'}`)
  }
  return lines
}

/**
 * D122: the plain lines for the risk and small-task fields. An absent value reads as its built-in default (risk gate
 * and reviewer code on, no extra paths, no small-task model/effort), so an old file produces no line.
 */
function d122WorkflowChanges(current: OfficeWorkflow, next: OfficeWorkflow): string[] {
  const lines: string[] = []
  const riskGate = next.riskGate ?? true
  if ((current.riskGate ?? true) !== riskGate) lines.push(`Risk gate turned ${riskGate ? 'on' : 'off'}`)
  if (!sameValue(current.riskPatterns ?? [], next.riskPatterns ?? [])) lines.push('Extra risky paths changed')
  const reviewerRunsCode = next.reviewerRunsCode ?? true
  if ((current.reviewerRunsCode ?? true) !== reviewerRunsCode) {
    lines.push(`Reviewer runs code turned ${reviewerRunsCode ? 'on' : 'off'}`)
  }
  if ((current.smallTaskModel ?? '') !== (next.smallTaskModel ?? '')) lines.push('Small-task model changed')
  const smallTaskEffort = next.smallTaskEffort ?? ''
  if ((current.smallTaskEffort ?? '') !== smallTaskEffort) {
    lines.push(`Small-task effort: ${effortText(smallTaskEffort)}`)
  }
  return lines
}

/**
 * The plain lines Import shows before applying anything: one per changed area, empty when the file changes nothing.
 * `titleOf` names a role the way the Office screen does (its template title).
 */
export function describeConfigChanges(
  current: OfficeSettingsFile,
  imported: OfficeConfigExportWithFlow,
  titleOf: (role: string) => string
): readonly string[] {
  const lines: string[] = []

  for (const role of OFFICE_ROLES) {
    const before = current.templates[role]
    const after = imported.templates[role]
    if (!sameValue(before, after)) {
      lines.push(`${titleOf(role)} template changed${templateDetail(before, after)}`)
    }
    // D120: the effort change gets its own plain line ("Business Analyst effort: low").
    if (effortText(storedEffort(before)) !== effortText(storedEffort(after))) {
      lines.push(`${titleOf(role)} effort: ${effortText(storedEffort(after))}`)
    }
  }

  const currentRoles = new Map(current.customRoles.map((role) => [role.id, role]))
  for (const role of imported.customRoles) {
    const before = currentRoles.get(role.id)
    if (before === undefined) lines.push(`Custom role added: ${role.title}`)
    else if (!sameValue(before, role)) {
      lines.push(`Custom role changed: ${role.title}${templateDetail(before, role)}`)
    }
    if (before !== undefined && effortText(storedEffort(before)) !== effortText(storedEffort(role))) {
      lines.push(`${role.title} effort: ${effortText(storedEffort(role))}`)
    }
  }
  const importedIds = new Set(imported.customRoles.map((role) => role.id))
  for (const role of current.customRoles) {
    if (!importedIds.has(role.id)) lines.push(`Custom role removed: ${role.title}`)
  }

  lines.push(...workflowChanges(current.workflow, imported.workflow, titleOf))
  lines.push(...newWorkflowChanges(current.workflow, imported.workflow))
  lines.push(...d122WorkflowChanges(current.workflow, imported.workflow))

  if (current.workflowPrompt !== imported.workflowPrompt) {
    lines.push(imported.workflowPrompt === '' ? 'Workflow prompt reset to the built-in one' : 'Workflow prompt replaced')
  }

  // D121: the person's own flow is flow, so a changed plan says so; no plan on either side is the built-in flow.
  if (!sameValue(current.flowPlan, imported.flowPlan)) {
    const routes = imported.flowPlan?.routes.length ?? 0
    if (imported.flowPlan === undefined) lines.push('Flow: back to the built-in flow')
    else if (current.flowPlan === undefined) lines.push(`Flow: your own flow (${routes} routes)`)
    else lines.push(`Flow: changed (${routes} routes)`)
  }

  if (!sameValue(current.developer, imported.developer)) {
    lines.push(`Developer settings changed (agent ${imported.developer.agent ?? 'claude'})`)
  }

  return lines
}

/**
 * Import applied: the templates, the custom roles, the flow, its prompt and the Developer settings are replaced;
 * the person's own paths, repos, model, sounds, phone page, budget and cleanup choice stay.
 */
export function applyConfigImport(current: OfficeSettingsFile, imported: OfficeConfigExportWithFlow): OfficeSettingsFile {
  const applied: OfficeSettingsFile = {
    ...current,
    templates: imported.templates,
    customRoles: imported.customRoles,
    workflow: imported.workflow,
    workflowPrompt: imported.workflowPrompt,
    developer: imported.developer
  }
  if (imported.flowPlan !== undefined) return { ...applied, flowPlan: imported.flowPlan }
  // D121: a file without a flow resets to the built-in flow, so the current plan is removed, not left behind.
  const { flowPlan: _reset, ...rest } = applied
  return rest
}
