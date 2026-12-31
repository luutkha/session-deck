// Office task rules: the caps and the status list every stored task is held to (D101-D106, D119-D122).
// They live here so the parsers, the board and the Tech Lead measure the same way; no logic, only limits.

import type { OfficeTaskIntent, OfficeTaskStatus } from '../../../shared/officeTypes'

export const TASK_TITLE_MAX = 120

export const TASK_DESCRIPTION_MAX = 8000

export const TASK_NOTE_MAX = 1000

/** Only the newest notes survive: the log is for humans, not an audit trail. */
export const TASK_NOTES_MAX = 50

/** A ceiling so the file and the Tech Lead's prompt stay small; finished tasks make room first. */
export const TASKS_MAX = 300

/** D102: ids of a parent task or a repo stay short; a step prompt may be a whole brief. */
export const TASK_ID_MAX = 100

/** D106: a task touches a handful of repos, not the whole workspace. */
export const TASK_REPO_IDS_MAX = 10

export const TASK_STEP_LABEL_MAX = 120

export const TASK_STEP_PROMPT_MAX = 20000

export const TASK_REPORT_SUMMARY_MAX = 500

/** D103: no office has this many advisers, so the cap only guards against a hand-edited file. */
export const TASK_CONSULTED_MAX = 20

/** D103: the Tester's verdict is evidence, not a report: a short paragraph is enough. */
export const TASK_TEST_SUMMARY_MAX = 2000

/** D120: a review summary may be a few paragraphs; each file note is one line. */
export const TASK_REVIEW_SUMMARY_MAX = 4000

export const TASK_REVIEW_FILE_PATH_MAX = 260

export const TASK_REVIEW_FILE_NOTE_MAX = 300

export const TASK_REVIEW_FILES_MAX = 50

/** D122: findings with a severity; the note is one line, the path is a file path. */
export const TASK_REVIEW_FINDINGS_MAX = 50

export const TASK_REVIEW_FINDING_NOTE_MAX = 500

/** D122: a stored risk check keeps a short list of plain reasons. */
export const TASK_RISK_REASONS_MAX = 20

export const TASK_RISK_REASON_MAX = 300

/** D120: one acceptance result or command run per criterion/command, with short evidence. */
export const TASK_CRITERION_NOTE_MAX = 300

export const TASK_COMMAND_MAX = 500

export const TASK_TEST_EVIDENCE_MAX = 20

/** D120: a PR link is a URL and its failing check names are short. */
export const TASK_PR_URL_MAX = 500

export const TASK_PR_FAILING_MAX = 20

/** D120: the newest brief file path; a path, not a document. */
export const TASK_BRIEF_PATH_MAX = 1000

/** D104: the timeline is for the person, not an audit trail, so the newest lines survive. */
export const TASK_EVENTS_MAX = 100

export const TASK_EVENT_TEXT_MAX = 300

/** D104: a plan may hold the Tech Lead's whole approach; the feedback is the person's short note. */
export const TASK_PLAN_TEXT_MAX = 20000

export const TASK_PLAN_FEEDBACK_MAX = 4000

export const TASK_LANDED_MESSAGE_MAX = 500

/** D104: a hand-edited file cannot make a task wait on an endless list (the tool refuses unknown ids anyway). */
export const TASK_DEPENDS_MAX = 20

/** D105: a GitHub issue link is a URL, not a paragraph. */
export const TASK_ISSUE_URL_MAX = 500

export const TASK_TICKET_ID_MAX = 80

export const TASK_INTENTS: readonly OfficeTaskIntent[] = ['build', 'test']

export const TASK_STUCK_MESSAGE_MAX = 500

export const TASK_STATUSES: readonly OfficeTaskStatus[] = [
  'backlog',
  'planning',
  'assigned',
  'in-progress',
  'pending-question',
  'review',
  'done',
  'cancelled'
]

/** D119: the branch, tag or commit a test-only task tests: one git ref, no whitespace, capped. */
export const TASK_TEST_REF_MAX = 200

