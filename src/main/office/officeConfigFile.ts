// Office mode (D101, D102): the user-editable Office settings file (<userData>/office/config.json). Pure: parsing is
// forgiving (one bad field falls back to the default, never throws) because a hand-edited file must not stop the app
// from opening, while validateOfficeSettings is strict because it guards an IPC write.
import { officeRecoveryProblem, parseOfficeRecovery } from '../../shared/officeRecovery'
import { errorMessage, isRecord } from '../../shared/guards'
import type {
  BuiltinOfficeRole,
  OfficeAdvisorRole,
  OfficeBudgetSettings,
  OfficeCustomRole,
  OfficeDeveloperAgent,
  OfficeDeveloperConfig,
  OfficeEffort,
  OfficeFlowPlan,
  OfficeFlowWarning,
  OfficeLandMode,
  OfficeRemoteAnswersSettings,
  OfficeRepoCommands,
  OfficeRole,
  OfficeRoutingRule,
  OfficeSettingsFile,
  OfficeTemplateOverride,
  OfficeWorkflow,
  OptionalAdvisorRole
} from '../../shared/officeTypes'
import {
  ADVISOR_ROLES,
  CUSTOM_ROLES_MAX,
  OFFICE_DEVELOPER_AGENTS,
  OFFICE_EFFORTS,
  OFFICE_JIRA_GUIDE_MAX,
  OFFICE_LAND_MODES,
  OFFICE_REMOTE_DEFAULT_PORT,
  OFFICE_ROLES,
  OPTIONAL_ADVISOR_ROLES,
  isAdvisorRole,
  isCustomRole,
  isOfficeRole
} from '../../shared/officeTypes'
import { hubFolderName } from '../../shared/officeTemplates'
import { asFlowPlan, asFlowPlanLenient } from '../../shared/officeFlowPlan'
import {
  DEFAULT_DEVELOPER_CONFIG,
  DEFAULT_ROUTING,
  DEFAULT_WORKFLOW,
  LEGACY_DEFAULT_INTAKE,
  defaultOfficeSettingsFile
} from '../../shared/officeWorkflow'

/** A path longer than this is a paste accident, not a folder the user chose. */
const MAX_PATH_CHARS = 500
/** Claude model ids are short; 80 leaves room for a full provider prefix. */
const MAX_MODEL_CHARS = 80
/** The characters a model id uses (e.g. "claude-sonnet-4-5", "anthropic/claude-3[1m]", "claude-opus-4-8[context=1m]"). */
// D106: '/' too, for OpenCode's "provider/model" ids (the value is one argv entry, never shell text).
// D107: '=' too, for Cursor's bracket form ("claude-opus-4-8[context=1m]").
const MODEL_RE = /^[A-Za-z0-9._:/[\]=\-]+$/
export const TEMPLATE_TITLE_MAX = 60
export const TEMPLATE_SUMMARY_MAX = 200
export const TEMPLATE_PROMPT_MAX = 12000
export const DEV_INSTRUCTIONS_MAX = 4000
/** D106: the Tech Lead's flow prompt is a whole document; this cap only stops a paste accident. */
export const WORKFLOW_PROMPT_MAX = 20000
const ROUTING_RULES_MAX = 30
const KEYWORDS_MAX = 40
const KEYWORD_MAX = 40
const REPOS_MAX = 50
const ID_MAX = 100
/** D104: the phone page listens on 1024..65535 (below that needs admin rights on Windows). */
const REMOTE_PORT_MIN = 1024
const REMOTE_PORT_MAX = 65535
/** D105: USD caps are small; a huge value is a paste accident, not a budget. */
const BUDGET_USD_MAX = 10000
/** D105: the default spend caps: no cap at all. */
const DEFAULT_BUDGET: OfficeBudgetSettings = { perTaskUsd: 0, perDayUsd: 0 }
/** D120: a build/test/setup command is one shell line; a longer paste is a document, not a command. */
export const REPO_COMMAND_MAX = 1000
/** D120: a repo's copyFiles list and each relative path in it. */
const COPY_FILES_MAX = 20
export const COPY_FILE_PATH_MAX = 260
/** D122: the extra risky path globs and the longest one (a glob, not a document). */
const RISK_PATTERNS_MAX = 30
const RISK_PATTERN_MAX = 200
/** D122: the model a small task may use; a paste longer than this is not a model id. */
const SMALL_TASK_MODEL_MAX = 100

/** D120: the settings a renderer may leave out (an old caller or an old file): they default instead of failing. */
const OPTIONAL_SETTINGS_KEYS = ['repoCommands', 'jiraGuide', 'autoContinueAfterRestart', 'flowPlan', 'recovery'] as const

/** The fields of the file, in one place so the parser, the validator and the error text cannot drift. */
const REQUIRED_SETTINGS_KEYS = [
  'hubRoot',
  'questionHubPath',
  'model',
  'developer',
  'templates',
  'customRoles',
  'workflow',
  'repoIds',
  'reportSound',
  'remoteAnswers',
  'budget',
  'cleanupDevelopers',
  'workflowPrompt'
] as const

const SETTINGS_KEYS = [...REQUIRED_SETTINGS_KEYS, ...OPTIONAL_SETTINGS_KEYS] as const

export function defaultOfficeSettings(): OfficeSettingsFile {
  return defaultOfficeSettingsFile()
}

/** A path field: trimmed, capped and free of NUL; anything else is the default (''). */
function parsePath(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (trimmed.length > MAX_PATH_CHARS || trimmed.includes('\0')) return ''
  return trimmed
}

/** A model field: trimmed, capped and only model-id characters; anything else is Claude's default (''). */
function parseModel(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (trimmed.length === 0) return ''
  if (trimmed.length > MAX_MODEL_CHARS || !MODEL_RE.test(trimmed)) return ''
  return trimmed
}

function parseText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function parseRoles(value: unknown): readonly OfficeRole[] | undefined {
  if (!Array.isArray(value)) return undefined
  return [...new Set(value.filter(isOfficeRole))]
}

export function parseDeveloperConfig(value: unknown): OfficeDeveloperConfig {
  if (!isRecord(value)) return DEFAULT_DEVELOPER_CONFIG
  const agent = parseDeveloperAgent(value.agent)
  return {
    model: parseModel(value.model),
    extraInstructions: parseText(value.extraInstructions, DEV_INSTRUCTIONS_MAX),
    ...(agent !== undefined ? { agent } : {})
  }
}

/** D106: the agent a developer may run on; anything else is no agent at all (the caller picks the default). */
export function parseDeveloperAgent(value: unknown): OfficeDeveloperAgent | undefined {
  return OFFICE_DEVELOPER_AGENTS.find((agent) => agent === value)
}

/**
 * D120: an adviser's effort; absent or unknown means the agent's default (undefined). '' is a real value: the person
 * chose "default" and it is kept so an import can reset it.
 */
export function parseEffort(value: unknown): OfficeEffort | undefined {
  if (value === undefined || value === null) return undefined
  return OFFICE_EFFORTS.find((effort) => effort === value)
}

/** D106: the workflow prompt is the person's text: only its end is trimmed (leading indentation may be the point). */
export function parseWorkflowPrompt(value: unknown): string {
  if (typeof value !== 'string') return ''
  const prompt = value.trimEnd()
  return prompt.length <= WORKFLOW_PROMPT_MAX ? prompt : ''
}

function parseOverride(value: unknown): OfficeTemplateOverride | undefined {
  if (!isRecord(value)) return undefined
  const out: { -readonly [K in keyof OfficeTemplateOverride]: OfficeTemplateOverride[K] } = {}
  const title = parseText(value.title, TEMPLATE_TITLE_MAX)
  const summary = parseText(value.summary, TEMPLATE_SUMMARY_MAX)
  const systemPrompt = parseText(value.systemPrompt, TEMPLATE_PROMPT_MAX)
  const hubFolder = parseText(value.hubFolder, TEMPLATE_TITLE_MAX)
  const mayAsk = parseRoles(value.mayAsk)
  // D108: a bad agent or model is dropped, so the template keeps its default instead of a value we cannot run.
  const agent = parseDeveloperAgent(value.agent)
  const model = parseModel(value.model)
  // D120: same for effort (a value Claude would refuse).
  const effort = parseEffort(value.effort)
  if (title.length > 0) out.title = title
  if (summary.length > 0) out.summary = summary
  if (systemPrompt.length > 0) out.systemPrompt = systemPrompt
  if (hubFolder.length > 0) out.hubFolder = hubFolderName(hubFolder)
  if (mayAsk !== undefined) out.mayAsk = mayAsk
  if (agent !== undefined) out.agent = agent
  if (model.length > 0) out.model = model
  if (effort !== undefined) out.effort = effort
  return Object.keys(out).length > 0 ? out : undefined
}

export function parseTemplates(value: unknown): Readonly<Partial<Record<BuiltinOfficeRole, OfficeTemplateOverride>>> {
  if (!isRecord(value)) return {}
  const out: Partial<Record<BuiltinOfficeRole, OfficeTemplateOverride>> = {}
  for (const role of OFFICE_ROLES) {
    const override = parseOverride(value[role])
    if (override !== undefined) out[role] = override
  }
  return out
}

export function parseCustomRole(value: unknown): OfficeCustomRole | null {
  if (!isRecord(value) || !isCustomRole(value.id)) return null
  const title = parseText(value.title, TEMPLATE_TITLE_MAX)
  if (title.length === 0) return null
  // D108: absent or bad means the default (Claude, its own model).
  const agent = parseDeveloperAgent(value.agent)
  const model = parseModel(value.model)
  // D120: absent or bad effort means the agent's default.
  const effort = parseEffort(value.effort)
  return {
    id: value.id,
    title,
    summary: parseText(value.summary, TEMPLATE_SUMMARY_MAX),
    systemPrompt: parseText(value.systemPrompt, TEMPLATE_PROMPT_MAX),
    hubFolder: hubFolderName(parseText(value.hubFolder, TEMPLATE_TITLE_MAX) || value.id),
    mayAsk: parseRoles(value.mayAsk) ?? ['techlead'],
    ...(agent !== undefined ? { agent } : {}),
    ...(model.length > 0 ? { model } : {}),
    ...(effort !== undefined ? { effort } : {})
  }
}

export function parseCustomRoles(value: unknown): readonly OfficeCustomRole[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: OfficeCustomRole[] = []
  for (const raw of value) {
    const role = parseCustomRole(raw)
    if (role === null || seen.has(role.id)) continue
    seen.add(role.id)
    out.push(role)
    if (out.length >= CUSTOM_ROLES_MAX) break
  }
  return out
}

function parseRoutingRule(value: unknown): OfficeRoutingRule | null {
  if (!isRecord(value) || !isAdvisorRole(value.role) || !Array.isArray(value.keywords)) return null
  const keywords = [
    ...new Set(
      value.keywords
        .filter((keyword): keyword is string => typeof keyword === 'string')
        .map((keyword) => keyword.trim().toLowerCase().slice(0, KEYWORD_MAX))
        .filter((keyword) => keyword.length > 0)
    )
  ].slice(0, KEYWORDS_MAX)
  return keywords.length > 0 ? { role: value.role, keywords } : null
}

/**
 * D122: the extra path globs that make a change risky. Absent or not a list stays absent (the built-in patterns
 * only); a bad entry is dropped alone, duplicates go, and the list is capped.
 */
function parseRiskPatterns(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined
  return [
    ...new Set(
      value
        .filter((pattern): pattern is string => typeof pattern === 'string')
        .map((pattern) => pattern.trim())
        .filter((pattern) => pattern.length > 0 && pattern.length <= RISK_PATTERN_MAX)
    )
  ].slice(0, RISK_PATTERNS_MAX)
}

/** D122: the model a small task may use ('' = as usual); absent or a paste over the cap stays absent. */
function parseSmallTaskModel(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const model = value.trim()
  return model.length <= SMALL_TASK_MODEL_MAX ? model : undefined
}

export function parseWorkflow(value: unknown): OfficeWorkflow {
  if (!isRecord(value)) return DEFAULT_WORKFLOW
  const intake = Array.isArray(value.intake)
    ? [...new Set(value.intake.filter((role): role is OfficeAdvisorRole => isAdvisorRole(role) && role !== 'techlead'))]
    : DEFAULT_WORKFLOW.intake
  const disabledRoles = Array.isArray(value.disabledRoles)
    ? [
        ...new Set(
          value.disabledRoles.filter((role): role is OptionalAdvisorRole =>
            (OPTIONAL_ADVISOR_ROLES as readonly unknown[]).includes(role)
          )
        )
      ]
    : DEFAULT_WORKFLOW.disabledRoles
  const routing = Array.isArray(value.routing)
    ? value.routing
        .map(parseRoutingRule)
        .filter((rule): rule is OfficeRoutingRule => rule !== null)
        .slice(0, ROUTING_RULES_MAX)
    : DEFAULT_WORKFLOW.routing
  const reviewer = isAdvisorRole(value.reviewer) ? value.reviewer : ''
  const testBeforeDone = typeof value.testBeforeDone === 'boolean' ? value.testBeforeDone : DEFAULT_WORKFLOW.testBeforeDone
  // D104: the plan approval switch is off for every file written before it existed.
  const approvePlan = typeof value.approvePlan === 'boolean' ? value.approvePlan : DEFAULT_WORKFLOW.approvePlan
  // D105: the review-before-merge switch is off for every file written before it existed too.
  const reviewBeforeLand =
    typeof value.reviewBeforeLand === 'boolean' ? value.reviewBeforeLand : DEFAULT_WORKFLOW.reviewBeforeLand
  // D120: an old file has none of these; each falls back to the D120 default (auto flow on, local merge, no auto-land,
  // no developer cap). A bad land mode reads as 'merge' rather than a mode no land call knows.
  const autoFlow = typeof value.autoFlow === 'boolean' ? value.autoFlow : DEFAULT_WORKFLOW.autoFlow === true
  const landMode: OfficeLandMode = (OFFICE_LAND_MODES as readonly unknown[]).includes(value.landMode)
    ? (value.landMode as OfficeLandMode)
    : 'merge'
  const autoLand = typeof value.autoLand === 'boolean' ? value.autoLand : DEFAULT_WORKFLOW.autoLand === true
  const maxParallelDevelopers = isMaxParallelDevelopers(value.maxParallelDevelopers)
    ? value.maxParallelDevelopers
    : 0
  // D145: absent = on (drain backlog when the board is clear).
  const autoStartBacklog =
    typeof value.autoStartBacklog === 'boolean' ? value.autoStartBacklog : DEFAULT_WORKFLOW.autoStartBacklog === true
  // D122: each new field is separate (a bad one is dropped alone) and an absent one stays absent, so the built-in
  // default applies without the file having to repeat it.
  const riskGate = typeof value.riskGate === 'boolean' ? value.riskGate : undefined
  const riskPatterns = parseRiskPatterns(value.riskPatterns)
  const reviewerRunsCode = typeof value.reviewerRunsCode === 'boolean' ? value.reviewerRunsCode : undefined
  const smallTaskModel = parseSmallTaskModel(value.smallTaskModel)
  const smallTaskEffort = parseEffort(value.smallTaskEffort)
  return {
    intake,
    testBeforeDone,
    disabledRoles,
    routing,
    reviewer,
    approvePlan,
    reviewBeforeLand,
    autoFlow,
    landMode,
    autoLand,
    maxParallelDevelopers,
    autoStartBacklog,
    ...(riskGate === undefined ? {} : { riskGate }),
    ...(riskPatterns === undefined ? {} : { riskPatterns }),
    ...(reviewerRunsCode === undefined ? {} : { reviewerRunsCode }),
    ...(smallTaskModel === undefined ? {} : { smallTaskModel }),
    ...(smallTaskEffort === undefined ? {} : { smallTaskEffort })
  }
}

/** D120: a developer cap is a whole number from 0 (no cap) to 20; a paste or a fraction is no cap at all. */
export function isMaxParallelDevelopers(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 20
}

/**
 * D103: files written before v3 held the old fixed intake (BA, SA, DBA) as a default nobody chose: it becomes "the
 * Tech Lead decides" (empty). Their routing gains the Tester's rule, which did not exist yet.
 */
function migrateWorkflow(workflow: OfficeWorkflow, version: unknown): OfficeWorkflow {
  if (typeof version === 'number' && version >= 3) return workflow
  const legacyIntake =
    workflow.intake.length === LEGACY_DEFAULT_INTAKE.length && workflow.intake.every((role, index) => role === LEGACY_DEFAULT_INTAKE[index])
  const testerRule = DEFAULT_ROUTING.find((rule) => rule.role === 'tester')
  const hasTester = workflow.routing.some((rule) => rule.role === 'tester')
  return {
    ...workflow,
    intake: legacyIntake ? [] : workflow.intake,
    routing: hasTester || testerRule === undefined ? workflow.routing : [...workflow.routing, testerRule]
  }
}

function parseRepoIds(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return []
  return [
    ...new Set(
      value
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim())
        .filter((id) => id.length > 0 && id.length <= ID_MAX)
    )
  ].slice(0, REPOS_MAX)
}

/** D104: a port the phone page may listen on; anything else falls back to the fixed default so a bookmark keeps working. */
function isRemotePort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= REMOTE_PORT_MIN && value <= REMOTE_PORT_MAX
}

/** D120: a command field: trimmed, and a value longer than one command is dropped, not cut. */
function parseCommand(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return trimmed.length <= REPO_COMMAND_MAX ? trimmed : ''
}

/**
 * D120: a relative path a new worktree may copy in. Absolute paths, a drive letter and any '..' segment are refused
 * because the copy must stay inside the worktree (the same rule on read and on save).
 */
function isCopyFilePath(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (value.length === 0 || value.length > COPY_FILE_PATH_MAX || value.includes('\0')) return false
  if (/^[\\/]/.test(value)) return false
  if (/^[A-Za-z]:/.test(value)) return false
  return !value.split(/[\\/]+/).includes('..')
}

/** D120: one repo's commands; a missing string is '', bad copy paths are dropped and the list is capped. */
function parseRepoCommandsOf(value: unknown): OfficeRepoCommands | null {
  if (!isRecord(value)) return null
  const copyFiles = Array.isArray(value.copyFiles)
    ? [...new Set(value.copyFiles.filter(isCopyFilePath))].slice(0, COPY_FILES_MAX)
    : []
  return {
    test: parseCommand(value.test),
    build: parseCommand(value.build),
    setup: parseCommand(value.setup),
    copyFiles
  }
}

/** D120: build/test/setup keyed by office repo id; absent or broken means nothing set. */
export function parseRepoCommands(value: unknown): Readonly<Record<string, OfficeRepoCommands>> {
  if (!isRecord(value)) return {}
  const out: Record<string, OfficeRepoCommands> = {}
  for (const [key, raw] of Object.entries(value)) {
    const repoId = key.trim()
    if (repoId.length === 0 || repoId.length > ID_MAX) continue
    const commands = parseRepoCommandsOf(raw)
    if (commands !== null) out[repoId] = commands
  }
  return out
}

/** D120: the Jira guide is the person's text, trimmed; a paste over the cap means Jira stays off, never half a guide. */
export function parseJiraGuide(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return trimmed.length <= OFFICE_JIRA_GUIDE_MAX ? trimmed : ''
}

/**
 * D121: the adviser roles a flow may name: the built-in advisers plus this file's own custom roles. A plan naming any
 * other role (a custom role the person has since deleted) could never run a step.
 */
export function flowRoles(customRoles: readonly OfficeCustomRole[]): readonly OfficeAdvisorRole[] {
  return [...ADVISOR_ROLES, ...customRoles.map((role) => role.id)]
}

/**
 * D122: the stored flow read leniently: a bad route is dropped alone rather than losing the whole plan (the same
 * spirit as D108 dropping a bad value instead of breaking the file), and the warnings say what was dropped.
 */
function readFlow(
  value: unknown,
  customRoles: readonly OfficeCustomRole[],
  now: number
): { plan?: OfficeFlowPlan; warnings: OfficeFlowWarning[] } {
  if (value === undefined || value === null) return { warnings: [] }
  return asFlowPlanLenient(value, flowRoles(customRoles), now)
}

/** D122: a stored flow plan, read leniently; a plan with no usable route is absent, so the built-in flow applies. */
export function parseFlowPlan(
  value: unknown,
  customRoles: readonly OfficeCustomRole[],
  now: number
): OfficeFlowPlan | undefined {
  return readFlow(value, customRoles, now).plan
}

/**
 * D122: what is wrong with the flow in a stored settings object (the raw JSON read from the file), in plain words: a
 * route that was dropped, a default route that no longer exists. Empty when there is no flow or it is all usable.
 * `now` fills a plan without a compile time, exactly as parseOfficeSettings does.
 */
export function flowLoadWarnings(raw: unknown, now: number = Date.now()): OfficeFlowWarning[] {
  if (!isRecord(raw)) return []
  return readFlow(raw.flowPlan, parseCustomRoles(raw.customRoles), now).warnings
}

/** D104: the phone page settings; absent or broken means off on the default port. */
export function parseRemoteAnswers(value: unknown): OfficeRemoteAnswersSettings {
  if (!isRecord(value)) return { enabled: false, port: OFFICE_REMOTE_DEFAULT_PORT }
  return {
    enabled: typeof value.enabled === 'boolean' ? value.enabled : false,
    port: isRemotePort(value.port) ? value.port : OFFICE_REMOTE_DEFAULT_PORT
  }
}

/** D105: a cap is a whole-or-fractional USD amount from 0 to BUDGET_USD_MAX; anything else is off (0). */
function isBudgetUsd(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= BUDGET_USD_MAX
}

/** D105: the spend caps; absent or broken means no cap (0), so the office never spends less than the person chose. */
export function parseBudgetSettings(value: unknown): OfficeBudgetSettings {
  if (!isRecord(value)) return DEFAULT_BUDGET
  return {
    perTaskUsd: isBudgetUsd(value.perTaskUsd) ? value.perTaskUsd : 0,
    perDayUsd: isBudgetUsd(value.perDayUsd) ? value.perDayUsd : 0
  }
}

/**
 * A workflow whose entries still name a custom role that exists. A rule, intake entry or reviewer for a role the
 * person deleted would never fire, so it is dropped (parseOfficeSettings and Import share this rule).
 */
export function filterWorkflowRoles(
  workflow: OfficeWorkflow,
  customRoles: readonly OfficeCustomRole[]
): OfficeWorkflow {
  const known = new Set<string>(customRoles.map((role) => role.id))
  const exists = (role: OfficeAdvisorRole): boolean => !isCustomRole(role) || known.has(role)
  return {
    intake: workflow.intake.filter(exists),
    testBeforeDone: workflow.testBeforeDone,
    disabledRoles: workflow.disabledRoles,
    routing: workflow.routing.filter((rule) => exists(rule.role)),
    reviewer: workflow.reviewer !== '' && exists(workflow.reviewer) ? workflow.reviewer : '',
    approvePlan: workflow.approvePlan,
    reviewBeforeLand: workflow.reviewBeforeLand,
    // D120: filtering roles changes nothing about how work flows or lands; keep the person's choices (defaults when an
    // older in-memory workflow has none yet).
    autoFlow: workflow.autoFlow ?? true,
    landMode: workflow.landMode ?? 'merge',
    autoLand: workflow.autoLand ?? false,
    maxParallelDevelopers: workflow.maxParallelDevelopers ?? 0,
    // D145: absent = on (same as parse).
    autoStartBacklog: workflow.autoStartBacklog ?? true,
    // D122: none of these name a role; their presence and value pass through untouched (absent stays absent).
    ...(workflow.riskGate === undefined ? {} : { riskGate: workflow.riskGate }),
    ...(workflow.riskPatterns === undefined ? {} : { riskPatterns: workflow.riskPatterns }),
    ...(workflow.reviewerRunsCode === undefined ? {} : { reviewerRunsCode: workflow.reviewerRunsCode }),
    ...(workflow.smallTaskModel === undefined ? {} : { smallTaskModel: workflow.smallTaskModel }),
    ...(workflow.smallTaskEffort === undefined ? {} : { smallTaskEffort: workflow.smallTaskEffort })
  }
}

/** The parsed config.json. Never throws: a garbled file means "all defaults", not a broken Office. */
export function parseOfficeSettings(
  raw: unknown,
  options: { readonly migrate: boolean; readonly now?: number } = { migrate: true }
): OfficeSettingsFile {
  if (!isRecord(raw)) return defaultOfficeSettings()
  const customRoles = parseCustomRoles(raw.customRoles)
  // Only a stored file is migrated; an IPC save (validateOfficeSettings) is already the current shape.
  const parsedWorkflow = parseWorkflow(raw.workflow)
  const workflow = options.migrate ? migrateWorkflow(parsedWorkflow, raw.version) : parsedWorkflow
  const developer = parseDeveloperConfig(raw.developer)
  // D122: a plan with a bad route keeps its other routes (what was dropped is in flowLoadWarnings); absent stays absent.
  const flowPlan = parseFlowPlan(raw.flowPlan, customRoles, options.now ?? Date.now())
  // D143: only the switches the person set are kept; absent = on.
  const recovery = parseOfficeRecovery(raw.recovery)
  return {
    hubRoot: parsePath(raw.hubRoot),
    questionHubPath: parsePath(raw.questionHubPath),
    model: parseModel(raw.model),
    // D106: a file written before developers had an agent runs them on Claude.
    developer: { ...developer, agent: developer.agent ?? 'claude' },
    templates: parseTemplates(raw.templates),
    customRoles,
    workflow: filterWorkflowRoles(workflow, customRoles),
    repoIds: parseRepoIds(raw.repoIds),
    reportSound: typeof raw.reportSound === 'boolean' ? raw.reportSound : true,
    remoteAnswers: parseRemoteAnswers(raw.remoteAnswers),
    budget: parseBudgetSettings(raw.budget),
    // D105: cleanup is on unless the person turned it off; an old file never says otherwise.
    cleanupDevelopers: typeof raw.cleanupDevelopers === 'boolean' ? raw.cleanupDevelopers : true,
    // D106: an old file has no workflow prompt, which means the built-in one ('').
    workflowPrompt: parseWorkflowPrompt(raw.workflowPrompt),
    // D120: absent in older files: no repo commands, Jira off, no auto-continue after a restart.
    repoCommands: parseRepoCommands(raw.repoCommands),
    jiraGuide: parseJiraGuide(raw.jiraGuide),
    autoContinueAfterRestart: typeof raw.autoContinueAfterRestart === 'boolean' ? raw.autoContinueAfterRestart : false,
    // D143: Auto recovery switches; absent (an older file) = every switch on.
    ...(Object.keys(recovery).length > 0 ? { recovery } : {}),
    ...(flowPlan !== undefined ? { flowPlan } : {})
  }
}

/** The file text: versioned, 2-space JSON, trailing newline (the shape the other Office files use). */
export function serializeOfficeSettings(settings: OfficeSettingsFile): string {
  // D106: the agent is always written, so the next reader (and Export) never has to guess between Claude and absent.
  const developer = { ...settings.developer, agent: settings.developer.agent ?? 'claude' }
  return `${JSON.stringify({ version: 3, ...settings, developer }, null, 2)}\n`
}

/** The field's rule as a plain sentence, used only in thrown messages. */
function pathProblem(value: unknown): string | null {
  if (typeof value !== 'string') return 'must be text'
  if (value.trim().length > MAX_PATH_CHARS) return `must be at most ${MAX_PATH_CHARS} characters`
  if (value.includes('\0')) return 'must not contain a NUL character'
  return null
}

function modelProblem(value: unknown): string | null {
  if (typeof value !== 'string') return 'must be text'
  const trimmed = value.trim()
  if (trimmed.length > MAX_MODEL_CHARS) return `must be at most ${MAX_MODEL_CHARS} characters`
  if (trimmed.length > 0 && !MODEL_RE.test(trimmed)) return 'may only contain letters, digits and . _ : / [ ] = -'
  return null
}

/** D108: a template's agent; absent means the default (Claude), anything unknown is refused. */
function templateAgentProblem(value: unknown): string | null {
  if (value === undefined || value === null) return null
  return parseDeveloperAgent(value) === undefined
    ? `must be one of ${OFFICE_DEVELOPER_AGENTS.map((item) => `"${item}"`).join(', ')}`
    : null
}

/** D108: a template's model follows the developer model rule; absent means the agent's own default (''). */
function templateModelProblem(value: unknown): string | null {
  return value === undefined || value === null ? null : modelProblem(value)
}

/** D120: a template's effort; absent means the agent's default, anything unknown is refused. */
function effortProblem(value: unknown): string | null {
  if (value === undefined || value === null) return null
  return parseEffort(value) === undefined
    ? `must be one of ${OFFICE_EFFORTS.map((effort) => `"${effort}"`).join(', ')}`
    : null
}

/**
 * The strict rule for the Developer section (Settings and Import share it): the parser normalises a good object, but
 * a value that would silently change how developers run is refused with a plain message.
 */
export function validateDeveloperSettings(raw: unknown): OfficeDeveloperConfig {
  if (!isRecord(raw)) throw new Error('Developer settings must be an object.')
  const devModelProblem = modelProblem(raw.model)
  if (devModelProblem !== null) throw new Error(`Invalid developer model: it ${devModelProblem}.`)
  if (typeof raw.extraInstructions !== 'string' || raw.extraInstructions.length > DEV_INSTRUCTIONS_MAX) {
    throw new Error(`Developer instructions must be text of at most ${DEV_INSTRUCTIONS_MAX} characters.`)
  }
  // D106: absent means Claude; a value nobody knows would leave the session on the wrong agent.
  if (raw.agent !== undefined && raw.agent !== null && parseDeveloperAgent(raw.agent) === undefined) {
    throw new Error(
      `Invalid developer agent: must be one of ${OFFICE_DEVELOPER_AGENTS.map((item) => `"${item}"`).join(', ')}.`
    )
  }
  return parseDeveloperConfig(raw)
}

/** D106: the workflow prompt as an IPC save may carry it; a too-long paste is refused, not silently cut. */
export function validateWorkflowPrompt(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error(`The workflow prompt must be text of at most ${WORKFLOW_PROMPT_MAX} characters.`)
  }
  const prompt = value.trimEnd()
  if (prompt.length > WORKFLOW_PROMPT_MAX) {
    throw new Error(`The workflow prompt must be text of at most ${WORKFLOW_PROMPT_MAX} characters.`)
  }
  return prompt
}

/** D120: one saved command, or a plain Error naming the repo and the field. */
function requireRepoCommand(value: unknown, repoId: string, field: 'test' | 'build' | 'setup'): string {
  if (typeof value !== 'string' || value.trim().length > REPO_COMMAND_MAX) {
    throw new Error(`The ${field} command for repo "${repoId}" must be text of at most ${REPO_COMMAND_MAX} characters.`)
  }
  return value.trim()
}

/**
 * D120: the per-repo commands as an IPC save may carry them. A command or copy path Office would have to guess is
 * refused here (the read path drops it instead), with the field and the repo named.
 */
export function validateRepoCommands(raw: unknown): Readonly<Record<string, OfficeRepoCommands>> {
  if (!isRecord(raw)) throw new Error('repoCommands must be an object keyed by repo id.')
  const out: Record<string, OfficeRepoCommands> = {}
  for (const [key, value] of Object.entries(raw)) {
    const repoId = key.trim()
    if (repoId.length === 0 || repoId.length > ID_MAX) {
      throw new Error(`repoCommands has an invalid repo id: "${key}".`)
    }
    if (!isRecord(value)) throw new Error(`The commands for repo "${repoId}" must be an object.`)
    const test = requireRepoCommand(value.test, repoId, 'test')
    const build = requireRepoCommand(value.build, repoId, 'build')
    const setup = requireRepoCommand(value.setup, repoId, 'setup')
    if (!Array.isArray(value.copyFiles)) {
      throw new Error(`copyFiles for repo "${repoId}" must be a list of relative paths.`)
    }
    if (value.copyFiles.length > COPY_FILES_MAX) {
      throw new Error(`copyFiles for repo "${repoId}" must hold at most ${COPY_FILES_MAX} paths.`)
    }
    const copyFiles = value.copyFiles.filter(isCopyFilePath)
    if (copyFiles.length !== value.copyFiles.length) {
      throw new Error(
        `Every copyFiles path for repo "${repoId}" must be a relative path of at most ${COPY_FILE_PATH_MAX} characters without a ".." segment.`
      )
    }
    out[repoId] = { test, build, setup, copyFiles: [...new Set(copyFiles)] }
  }
  return out
}

/** D120: the Jira guide as an IPC save may carry it; a too-long paste is refused, not silently dropped. */
export function validateJiraGuide(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length > OFFICE_JIRA_GUIDE_MAX) {
    throw new Error(`The Jira guide must be text of at most ${OFFICE_JIRA_GUIDE_MAX} characters.`)
  }
  return value.trim()
}

/**
 * The IPC guard for Settings: unlike parse, a wrong value is refused with a plain message so the renderer shows why
 * nothing was saved. Exactly the known keys keeps a typo or an old shape from silently losing a field. The nested
 * values are normalised by the parser (a dropped entry is clamped, not refused).
 */
export function validateOfficeSettings(raw: unknown): OfficeSettingsFile {
  if (!isRecord(raw)) throw new Error('Office settings must be an object.')
  const keys = Object.keys(raw)
  const missing = REQUIRED_SETTINGS_KEYS.filter((key) => !(key in raw))
  const extra = keys.filter((key) => !(SETTINGS_KEYS as readonly string[]).includes(key))
  if (missing.length > 0) throw new Error(`Office settings are missing: ${missing.join(', ')}.`)
  if (extra.length > 0) throw new Error(`Office settings have unknown keys: ${extra.join(', ')}.`)

  const hubProblem = pathProblem(raw.hubRoot)
  if (hubProblem !== null) throw new Error(`Invalid hub root: it ${hubProblem}.`)
  const questionProblem = pathProblem(raw.questionHubPath)
  if (questionProblem !== null) throw new Error(`Invalid question hub path: it ${questionProblem}.`)
  const modelFieldProblem = modelProblem(raw.model)
  if (modelFieldProblem !== null) throw new Error(`Invalid Office model: it ${modelFieldProblem}.`)
  validateDeveloperSettings(raw.developer)
  if (!isRecord(raw.templates)) throw new Error('Templates must be an object.')
  // D108: an agent or model we cannot run is refused with the role named, never silently ignored.
  for (const role of OFFICE_ROLES) {
    const override = raw.templates[role]
    if (override === undefined || override === null) continue
    if (!isRecord(override)) throw new Error(`The ${role} template must be an object.`)
    const overrideAgentProblem = templateAgentProblem(override.agent)
    if (overrideAgentProblem !== null) {
      throw new Error(`Invalid template agent for ${role}: it ${overrideAgentProblem}.`)
    }
    const overrideModelProblem = templateModelProblem(override.model)
    if (overrideModelProblem !== null) {
      throw new Error(`Invalid template model for ${role}: it ${overrideModelProblem}.`)
    }
    const overrideEffortProblem = effortProblem(override.effort)
    if (overrideEffortProblem !== null) {
      throw new Error(`Invalid template effort for ${role}: it ${overrideEffortProblem}.`)
    }
  }
  if (!Array.isArray(raw.customRoles)) throw new Error('Custom roles must be a list.')
  if (raw.customRoles.length > CUSTOM_ROLES_MAX) throw new Error(`At most ${CUSTOM_ROLES_MAX} custom roles.`)
  for (const role of raw.customRoles) {
    const parsedRole = isRecord(role) ? parseCustomRole(role) : null
    if (parsedRole === null || !isRecord(role)) {
      throw new Error('Every custom role needs an id like "custom-qa" and a title.')
    }
    const roleAgentProblem = templateAgentProblem(role.agent)
    if (roleAgentProblem !== null) {
      throw new Error(`Invalid agent for custom role "${parsedRole.title}": it ${roleAgentProblem}.`)
    }
    const roleModelProblem = templateModelProblem(role.model)
    if (roleModelProblem !== null) {
      throw new Error(`Invalid model for custom role "${parsedRole.title}": it ${roleModelProblem}.`)
    }
    const roleEffortProblem = effortProblem(role.effort)
    if (roleEffortProblem !== null) {
      throw new Error(`Invalid effort for custom role "${parsedRole.title}": it ${roleEffortProblem}.`)
    }
  }
  // D121: a flow Office could not run is refused with asFlowPlan's own words; absent means the built-in flow.
  if (raw.flowPlan !== undefined && raw.flowPlan !== null) {
    const customRoles = parseCustomRoles(raw.customRoles)
    try {
      asFlowPlan(raw.flowPlan, flowRoles(customRoles), Date.now())
    } catch (error) {
      throw new Error(`Your flow: ${errorMessage(error)}`)
    }
  }
  if (!isRecord(raw.workflow)) throw new Error('The workflow must be an object.')
  // D120: an absent value is the default (an older renderer or file); a present wrong one would change how Office
  // works, so it is refused with the field named.
  if (raw.workflow.autoFlow !== undefined && raw.workflow.autoFlow !== null && typeof raw.workflow.autoFlow !== 'boolean') {
    throw new Error('autoFlow must be true or false.')
  }
  if (
    raw.workflow.landMode !== undefined &&
    raw.workflow.landMode !== null &&
    !(OFFICE_LAND_MODES as readonly unknown[]).includes(raw.workflow.landMode)
  ) {
    throw new Error(`Invalid land mode: must be one of ${OFFICE_LAND_MODES.map((mode) => `"${mode}"`).join(', ')}.`)
  }
  if (raw.workflow.autoLand !== undefined && raw.workflow.autoLand !== null && typeof raw.workflow.autoLand !== 'boolean') {
    throw new Error('autoLand must be true or false.')
  }
  if (
    raw.workflow.maxParallelDevelopers !== undefined &&
    raw.workflow.maxParallelDevelopers !== null &&
    !isMaxParallelDevelopers(raw.workflow.maxParallelDevelopers)
  ) {
    throw new Error('maxParallelDevelopers must be a whole number from 0 to 20.')
  }
  if (
    raw.workflow.autoStartBacklog !== undefined &&
    raw.workflow.autoStartBacklog !== null &&
    typeof raw.workflow.autoStartBacklog !== 'boolean'
  ) {
    throw new Error('autoStartBacklog must be true or false.')
  }
  // D122: the risk and small-task fields: absent means the built-in default; a present bad value is refused, not dropped.
  if (
    raw.workflow.riskGate !== undefined &&
    raw.workflow.riskGate !== null &&
    typeof raw.workflow.riskGate !== 'boolean'
  ) {
    throw new Error('riskGate must be true or false.')
  }
  if (
    raw.workflow.reviewerRunsCode !== undefined &&
    raw.workflow.reviewerRunsCode !== null &&
    typeof raw.workflow.reviewerRunsCode !== 'boolean'
  ) {
    throw new Error('reviewerRunsCode must be true or false.')
  }
  if (raw.workflow.riskPatterns !== undefined && raw.workflow.riskPatterns !== null) {
    if (!Array.isArray(raw.workflow.riskPatterns)) {
      throw new Error('The extra risky paths must be a list of patterns.')
    }
    if (raw.workflow.riskPatterns.length > RISK_PATTERNS_MAX) {
      throw new Error(`The extra risky paths must hold at most ${RISK_PATTERNS_MAX} patterns.`)
    }
    for (const pattern of raw.workflow.riskPatterns) {
      const trimmed = typeof pattern === 'string' ? pattern.trim() : ''
      if (trimmed.length === 0 || trimmed.length > RISK_PATTERN_MAX) {
        throw new Error(`Every extra risky path must be text of 1 to ${RISK_PATTERN_MAX} characters.`)
      }
    }
  }
  if (raw.workflow.smallTaskModel !== undefined && raw.workflow.smallTaskModel !== null) {
    if (typeof raw.workflow.smallTaskModel !== 'string' || raw.workflow.smallTaskModel.trim().length > SMALL_TASK_MODEL_MAX) {
      throw new Error(`The small-task model must be text of at most ${SMALL_TASK_MODEL_MAX} characters.`)
    }
  }
  const smallTaskEffortProblem = effortProblem(raw.workflow.smallTaskEffort)
  if (smallTaskEffortProblem !== null) {
    throw new Error(`Invalid small-task effort: it ${smallTaskEffortProblem}.`)
  }
  if (!Array.isArray(raw.repoIds)) throw new Error('Repos must be a list of repo ids.')
  if (typeof raw.reportSound !== 'boolean') throw new Error('reportSound must be true or false.')
  // D104: a bad phone page setting would leave the port open on the wrong address, so it is refused, not clamped.
  if (!isRecord(raw.remoteAnswers)) throw new Error('Remote answers settings must be an object.')
  if (typeof raw.remoteAnswers.enabled !== 'boolean') throw new Error('remoteAnswers.enabled must be true or false.')
  if (!isRemotePort(raw.remoteAnswers.port)) {
    throw new Error(`The remote answers port must be a whole number from ${REMOTE_PORT_MIN} to ${REMOTE_PORT_MAX}.`)
  }
  // D105: a broken cap would silently let the developers spend, so it is refused, not clamped.
  if (!isRecord(raw.budget)) throw new Error('Budget settings must be an object.')
  if (!isBudgetUsd(raw.budget.perTaskUsd)) {
    throw new Error(`The per-task budget must be a number of USD from 0 to ${String(BUDGET_USD_MAX)}.`)
  }
  if (!isBudgetUsd(raw.budget.perDayUsd)) {
    throw new Error(`The per-day budget must be a number of USD from 0 to ${String(BUDGET_USD_MAX)}.`)
  }
  if (typeof raw.cleanupDevelopers !== 'boolean') throw new Error('cleanupDevelopers must be true or false.')
  validateWorkflowPrompt(raw.workflowPrompt)
  // D120: machine-specific settings are optional (an old renderer never sends them), but a present bad value is refused.
  if (raw.repoCommands !== undefined && raw.repoCommands !== null) validateRepoCommands(raw.repoCommands)
  if (raw.jiraGuide !== undefined && raw.jiraGuide !== null) validateJiraGuide(raw.jiraGuide)
  if (
    raw.autoContinueAfterRestart !== undefined &&
    raw.autoContinueAfterRestart !== null &&
    typeof raw.autoContinueAfterRestart !== 'boolean'
  ) {
    throw new Error('autoContinueAfterRestart must be true or false.')
  }
  const recoveryProblem = officeRecoveryProblem(raw.recovery)
  if (recoveryProblem !== null) throw new Error(recoveryProblem)

  return parseOfficeSettings(raw, { migrate: false })
}
