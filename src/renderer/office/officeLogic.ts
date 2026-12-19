// Office mode (D101): the barrel of the Office screen's pure renderer logic.
// Every helper lives in its own module under ./logic; this file only re-exports them, so the screen keeps
// importing from './officeLogic'.

export { TASK_COLUMNS, backlogFirst, groupTasks, taskCounts } from './logic/columns'

export type { OfficeTaskColumnDef, OfficeTaskCounts, OfficeTaskGroup } from './logic/columns'

export { openQuestionCount, splitQuestions, stateTone } from './logic/questions'

export type { OfficeStateTone } from './logic/questions'

export { ADVISOR_TURNS_HINT_AT, OFFICE_BUDGET_MAX_USD, PLAN_FEEDBACK_MAX, TEST_REF_MAX, advisorTurnsHint, validateDeveloperName, validatePlanFeedback, validateSettingsForm, validateTaskForm, validateTestRef } from './logic/validation'

export { PAUSE_LABELS, PRIORITY_LABELS, developerAgentBadgeLabel, pausedLabel, priorityLabel, toPriority } from './logic/labels'

export { detectTaskIntent, parseAcceptance, validateAcceptance } from './logic/intent'

export type { OfficeIntentDetection } from './logic/intent'

export { jiraImportTooLarge, parseJiraTicketIds } from './logic/jira'

export type { OfficeJiraParse } from './logic/jira'

export { dayCapWarningText, developerSlotsText, formatAgo, landAllConfirmText, landAllGroups, restartPausedCount } from './logic/flow'

export type { OfficeLandAllGroup } from './logic/flow'

export { RELEASE_HOLD_CONFIRM, REVIEW_GATE_HINT, continueConfirmText, landConfirmText, taskMenuItems, taskMenuState } from './logic/menu'

export type { OfficeTaskMenuItem, OfficeTaskMenuItemId, OfficeTaskMenuOptions, OfficeTaskMenuState } from './logic/menu'

export { badgeAction, clockTime, costText, formatCost, prBadge, prChecksLabel, stuckBadge, taskBadges, todayCostText } from './logic/badges'

export type { OfficeTaskBadge, OfficeTaskBadgeId, OfficeTaskBadgeTone } from './logic/badges'

export { formatTime, taskTimeline } from './logic/timeline'

export type { OfficeTimelineEntry } from './logic/timeline'

export { defaultRepoChoice, defaultRepoSelection, taskOwnerSession, taskRepoArgs, taskReposLabel, toggleRepoSelection } from './logic/repos'

export type { OfficeTaskRepoArgs } from './logic/repos'

export { DEFAULT_REPORTS_FILTER, REPORT_AGE_DAYS, REPORT_FILTER_STATUSES, filteredReportsList, reportsList, unreadReports } from './logic/reports'

export type { ReportsFilter } from './logic/reports'

export { childTasks, topLevelTasks } from './logic/tasks'

export { consultedLabel, knowledgeFor } from './logic/knowledge'

export { METRIC_UNKNOWN, formatMinutes, formatPercent, formatUsd } from './logic/metrics'

export { OFFICE_RISK_PATTERN_MAX, OFFICE_RISK_PATTERNS_MAX, parseRiskPatterns, riskPatternsProblem } from './logic/risk'

export { economySuggested, spendRows } from './logic/spend'

export type { SpendRow } from './logic/spend'

export { applyTemplate } from './logic/templates'

export type { OfficeTaskFormValues } from './logic/templates'
