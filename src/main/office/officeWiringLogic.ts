// Office mode (D101, D102): the shared helper layer of the Office wiring — the fs/path/ids/timers surface the wiring
// injects and the pure rules it needs. The helpers live in ./logic/*; this file re-exports them, so every caller keeps
// importing from here and the wiring file stays small.

export type { StartServer, OfficeWiringIo } from './logic/io'
export { createDefaultIo } from './logic/io'
export { plainError, isTrustRefusal, isQueuedSend, isUnreadableAnswer, OFFICE_TRUST_SEND_RETRIES, OFFICE_TRUST_SEND_RETRY_MS, assertPromptTyped } from './logic/errors'
export { OFFICE_BRIEF_FILE_MAX, briefNeedsFile, firstBriefLine, briefPointerText } from './logic/briefs'
export { testerTestRefLine, OFFICE_TESTER_NAME_SEP, officeTesterSessionName, isBareOfficeTesterName, officeTesterTaskSessionName, isTesterSessionForTask } from './logic/tester'
export type { OfficeSettingsStoreDeps, OfficeSettingsStore } from './logic/settings'
export { createOfficeSettingsStore, resolvedHubRoot, resolvedQuestionPath } from './logic/settings'
export { questionsForTask, openQuestionsForTask, answeredQuestionsForTask, JIRA_GO_QUESTION_PREFIX, expectsJiraConfirm, isJiraGoQuestion, buildAnswersMessage, asAnswerInputs, questionsNotice } from './logic/questions'
export type { IdleOfficeSessionsInput } from './logic/tasks'
export { asTaskAction, guessOfficeTaskIntent, PM_ROUND_MS, OFFICE_IDLE_REMOVE_MS, isOpenOfficeTask, backlogAutoStartOrder, nextAutoStartBacklogTask, OFFICE_TASK_DISK_TTL_MS, isDefaultIntegrationBranch, officeTasksDueForLifecycleCleanup, pmRoundPrompt, idleOfficeSessionsToRemove } from './logic/tasks'
export { REPORT_SUMMARY_MAX, LESSONS_FILE, LESSONS_HEADER, LESSONS_MAX, parseLessons, appendLessons, reportSummary } from './logic/lessons'
export { findDeveloper, parseDevelopersFile, serializeDevelopersFile, asDeveloperAgent, validateDeveloperConfig } from './logic/developers'
export { asSubmitOptions, asAcceptance, asJiraTicketIds, asTaskPriority, RELEASE_DAYS_MIN, RELEASE_DAYS_MAX, asReleaseDays, TEMPLATES_MAX, parseTaskTemplates, serializeTaskTemplates } from './logic/inputs'
