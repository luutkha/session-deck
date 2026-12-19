// Office mode (D102, D103): pure logic for the Office setup screen (role templates, custom adviser roles, workflow
// presets, the always-consult list, the Tester gate and the role cards). No React, no IO: every function takes the whole
// OfficeSettingsFile and returns a new one, so the screen keeps one draft and saves it through the existing
// onSave(settings) IPC. The logic now lives in small modules under ./editorLogic/; this file is the barrel that keeps
// the one import path every caller already uses.

export {
  COPY_FILES_MAX,
  COPY_FILE_PATH_MAX,
  DEV_INSTRUCTIONS_MAX,
  DEVELOPER_MODEL_MAX,
  MAX_PARALLEL_DEVELOPERS_MAX,
  REPO_COMMAND_MAX,
  TEMPLATE_PROMPT_MAX,
  TEMPLATE_SUMMARY_MAX,
  TEMPLATE_TITLE_MAX
} from './editorLogic/limits'
export { DEFAULT_ADVISOR_AGENT } from './editorLogic/shared'
export {
  EDITOR_ROLE_ORDER,
  ROLE_PRESETS,
  addCustomRole,
  addRolePreset,
  customRoleId,
  removeCustomRole,
  setReviewer,
  setRoutingKeywords,
  toggleAdviser,
  updateCustomRole
} from './editorLogic/roles'
export type { OfficeCustomRolePatch, OfficeRolePreset } from './editorLogic/roles'
export { effectiveTemplate, resetTemplate, setTemplateOverride } from './editorLogic/templates'
export { roleCards } from './editorLogic/roleCards'
export type { OfficeRoleCard, OfficeRoleCardKind } from './editorLogic/roleCards'
export {
  OFFICE_AGENT_LABELS,
  advisorAgent,
  advisorModel,
  advisorModelProblem,
  configAgent,
  developerAgent,
  developerModelHint,
  developerModelPlaceholder,
  developerModelProblem,
  setAdvisorAgent,
  setAdvisorModel,
  setDeveloperAgent
} from './editorLogic/agents'
export {
  DEFAULT_LAND_MODE,
  ECONOMY_ROLES,
  OFFICE_EFFORT_LABELS,
  OFFICE_LAND_MODE_LABELS,
  advisorEffort,
  applyEconomyPreset,
  autoFlowOn,
  autoLandOn,
  autoStartBacklogOn,
  landMode,
  maxParallelDevelopers,
  moveIntake,
  recoverySwitch,
  setAdvisorEffort,
  setAlwaysConsult,
  setApprovePlan,
  setAutoFlow,
  setAutoLand,
  setAutoStartBacklog,
  setBudgets,
  setCleanupDevelopers,
  setIntake,
  setLandMode,
  setMaxParallelDevelopers,
  setRecoverySwitch,
  setReviewBeforeLand,
  setTestBeforeDone,
  toggleAlwaysConsult
} from './editorLogic/workflow'
export type { OfficeBudgetPatch } from './editorLogic/workflow'
export {
  EMPTY_REPO_COMMANDS,
  OFFICE_REPO_COMMAND_FIELDS,
  jiraGuide,
  parseCopyFiles,
  repoCommandsFor,
  repoCommandsProblems,
  setJiraGuide,
  setRepoCommand,
  setRepoCommands,
  setRepoCopyFiles
} from './editorLogic/repos'
export type { OfficeRepoCommandField, OfficeRepoCommandsProblems } from './editorLogic/repos'
export {
  addRoute,
  addStep,
  flowAdvisorRoles,
  flowPlanOf,
  flowRouteId,
  flowStatusText,
  flowStepRoleChoices,
  moveStep,
  parseFlowKeywords,
  removeRoute,
  removeStep,
  setFlowPlan,
  updateRoute,
  updateStep
} from './editorLogic/flow'
export type { OfficeFlowRoutePatch, OfficeFlowStepPatch } from './editorLogic/flow'
export {
  applyImportedConfig,
  applyPreset,
  currentPreset,
  discardDraft,
  nextDraftOnSnapshot,
  sameOfficeSettings
} from './editorLogic/draft'
export type { OfficeDraftUpdate } from './editorLogic/draft'
export { editorProblems, setWorkflowPrompt, workflowPreviewValues } from './editorLogic/problems'
