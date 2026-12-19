// The Office MCP tools' shared limits and instruction texts (D101, D102, D103, D104, D119, D120, D122): the caps
// that keep one runaway model from filling a task file, and the closing sentences every assignment and every test
// request ends with. One place, so a cap changed for one tool is changed for all of them.

import type { OfficeAdvisorRole, OfficeTaskStatus } from '../../../shared/officeTypes'

/** What a developer may report. "done" and "blocked" are mapped: only the Tech Lead closes a task. */
export const REPORT_STATUSES = ['in-progress', 'review', 'done', 'blocked'] as const
export type ReportStatus = (typeof REPORT_STATUSES)[number]

/** What the Tech Lead may set directly. "pending-question" is set by office_raise_question, never by hand. */
export const TASK_STATUSES: readonly OfficeTaskStatus[] = ['planning', 'assigned', 'in-progress', 'review', 'done', 'cancelled']

/** D102: one raise call carries a whole task's questions; more than this would not fit one Question hub card. */
export const QUESTION_BATCH_MAX = 10

/** D102: the report is markdown kept in reports/<id>.md; the cap keeps a runaway model from filling the disk. */
export const REPORT_MARKDOWN_MAX = 20000

/** A parent in one of these states needs no hold: it is finished or already waiting for the person. */
export const PARENT_HOLD_SKIP: readonly OfficeTaskStatus[] = ['done', 'cancelled', 'pending-question']

/** D104: the plan is markdown; the cap keeps a runaway model from filling the task file. */
export const PLAN_MARKDOWN_MAX = 20000
/** D123: the PM's extra line on a nudge is a sentence, not a second brief. */
export const NUDGE_MESSAGE_MAX = 500
/** D104: durable lessons are short lines, a few of them, not a second report. */
export const LESSON_MAX = 300
export const LESSONS_MAX = 10

/**
 * The closing sentence of every assignment. It is the only place a developer learns how to talk to the office, so it
 * names both tools and forbids going to the user.
 */
export const REPORT_INSTRUCTION =
  'Report progress and the result with the office_report tool; ask the Tech Lead with office_ask when blocked, never the user.'

export const LIST_TITLE_MAX = 120
export const LIST_TEXT_MAX = 120
export const ANSWER_TEXT_MAX = 1500
export const NOTE_QUESTION_MAX = 200
export const LOG_TEXT_MAX = 80

/** D103: the consulted note names the adviser and enough of the question to recognise it, not the whole prompt. */
export const CONSULT_NOTE_MAX = 120
export const TEST_INTENT_BLOCKED_ADVISERS: readonly OfficeAdvisorRole[] = ['ba', 'sa', 'dba']
/** D103: the developer's last reports are the context the Tester needs, not the whole log. */
export const TEST_RECENT_NOTES = 3
/** The acceptance summary the Tester writes; the cap keeps one runaway report out of the task file. */
export const TEST_SUMMARY_MAX = 8000
/** D103: what the task keeps of the summary; the note is shorter still, it is one log line. */
export const TEST_SUMMARY_SAVED_MAX = 2000
export const TEST_NOTE_MAX = 300
export const TEST_VERDICTS = ['pass', 'fail'] as const
export type TestVerdict = (typeof TEST_VERDICTS)[number]

/** D120: the reviewer writes a few paragraphs; each file gets a one-line note. */
export const REVIEW_SUMMARY_MAX = 4000
export const REVIEW_FILE_PATH_MAX = 260
export const REVIEW_FILE_NOTE_MAX = 300
export const REVIEW_FILES_MAX = 50
/** D122: findings carry a severity; only a blocking one sends the work back. */
export const REVIEW_FINDINGS_MAX = 50
export const REVIEW_FINDING_NOTE_MAX = 500
/** D120: the Tester's evidence per criterion and per command. */
export const CRITERION_NOTE_MAX = 300
export const COMMAND_MAX = 500
export const TEST_EVIDENCE_MAX = 20

/** What the Tester is asked to do after the evidence has been laid out for it. */
export const TEST_INSTRUCTION =
  'Find how this project runs its tests, run the relevant ones (and the full suite and the build when the change is broad), check every acceptance criterion, try the edge cases. Do not edit code or commit. Then call office_test_report with verdict pass or fail, the commands you ran and the failures.'
