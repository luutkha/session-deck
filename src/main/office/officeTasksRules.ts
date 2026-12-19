// Office mode (D101, D102, D103, D104, D105, D106): the Office task store's pure rules, gathered in one place.
// The Tech Lead owns one list of tasks and moves each one through planning -> assigned -> in-progress -> review ->
// done; D102 adds where a task came from, its parent, its repo, the hold state, its last step (Retry) and the
// completion report; D103 adds the advisers consulted for it and the Tester's verdict; D104 adds the timeline,
// dependencies, the plan and the landing record; D105 adds the backlog, the pause, the priority, the imported issue,
// the review mark, the spend cap and the stale test; D106 adds the extra repos of a task that spans several.
// This file is only the door: the rules themselves live in ./taskRules, one job per module. No IO here.
export {
  TASK_BRIEF_PATH_MAX,
  TASK_CONSULTED_MAX,
  TASK_COMMAND_MAX,
  TASK_CRITERION_NOTE_MAX,
  TASK_DEPENDS_MAX,
  TASK_DESCRIPTION_MAX,
  TASK_EVENTS_MAX,
  TASK_EVENT_TEXT_MAX,
  TASK_ID_MAX,
  TASK_ISSUE_URL_MAX,
  TASK_LANDED_MESSAGE_MAX,
  TASK_NOTE_MAX,
  TASK_NOTES_MAX,
  TASK_PLAN_FEEDBACK_MAX,
  TASK_PLAN_TEXT_MAX,
  TASK_PR_FAILING_MAX,
  TASK_PR_URL_MAX,
  TASK_REPORT_SUMMARY_MAX,
  TASK_REPO_IDS_MAX,
  TASK_REVIEW_FILE_NOTE_MAX,
  TASK_REVIEW_FILE_PATH_MAX,
  TASK_REVIEW_FILES_MAX,
  TASK_REVIEW_FINDING_NOTE_MAX,
  TASK_REVIEW_FINDINGS_MAX,
  TASK_REVIEW_SUMMARY_MAX,
  TASK_RISK_REASON_MAX,
  TASK_RISK_REASONS_MAX,
  TASK_STATUSES,
  TASK_STEP_LABEL_MAX,
  TASK_STEP_PROMPT_MAX,
  TASK_TEST_EVIDENCE_MAX,
  TASK_TEST_REF_MAX,
  TASK_TEST_SUMMARY_MAX,
  TASK_TICKET_ID_MAX,
  TASK_TITLE_MAX,
  TASKS_MAX
} from './taskRules/limits'
export { activeTasks, blockedBy, isTaskStatus } from './taskRules/status'
export { parseTasks } from './taskRules/parseTask'
export { addTask, serializeTasks } from './taskRules/tasks'
export { patchTask } from './taskRules/patchTask'
