// Office mode (D101, D104, D105, D119): the Office form validators.
// The developer name, the settings form, the New task form, a test-only ref, the plan feedback and the
// adviser's turn hint. Pure renderer logic: no React, no IO.

import type { OfficeSettingsFile } from '../../../shared/officeTypes'

/**
 * Null when the name is usable. Trims first, so a name of only spaces is rejected; the length limit is checked on the
 * trimmed value because that is what gets sent and shown.
 */
export function validateDeveloperName(name: string): string | null {
  const trimmed = name.trim()
  if (trimmed.length === 0) return 'Enter a developer name.'
  if (trimmed.length > 60) return 'Use 60 characters or fewer.'
  return null
}

/** Longest accepted path in the settings form (a sanity cap, not a Windows path limit). */
const SETTINGS_PATH_MAX = 500
/** Longest accepted Claude model name. */
const SETTINGS_MODEL_MAX = 80
/** Characters Claude model names use: claude-sonnet-4-5, provider aliases, `[1m]` context tags. */
const MODEL_PATTERN = /^[A-Za-z0-9._:[\]-]+$/

/** D104: the phone page listens on a fixed port; these are the ranges a free port can come from. */
const OFFICE_REMOTE_PORT_MIN = 1024
const OFFICE_REMOTE_PORT_MAX = 65535

/** D105: the most a budget input accepts (a typo cannot turn a cap into a fortune). */
export const OFFICE_BUDGET_MAX_USD = 10000

/** Why a budget field is refused, or null. 0 = off, decimals are allowed (a cap of 2.50 USD is a real choice). */
function budgetProblem(value: number, label: string): string | null {
  if (!Number.isFinite(value) || value < 0 || value > OFFICE_BUDGET_MAX_USD) {
    return `The ${label} must be a number from 0 to ${String(OFFICE_BUDGET_MAX_USD)} USD (0 = none).`
  }
  return null
}

/**
 * Null when the Office settings can be saved. Paths are capped so a pasted log line cannot become a "folder"; the
 * model is optional ('' = Claude's default) and limited to the characters model ids actually use. The model is
 * validated trimmed: surrounding blanks are not a reason to block Save. D105: both budgets stay in 0..10000 USD.
 */
export function validateSettingsForm(form: OfficeSettingsFile): string | null {
  if (form.hubRoot.length > SETTINGS_PATH_MAX) {
    return `The knowledge hub folder must be ${String(SETTINGS_PATH_MAX)} characters or fewer.`
  }
  if (form.questionHubPath.length > SETTINGS_PATH_MAX) {
    return `The question hub file must be ${String(SETTINGS_PATH_MAX)} characters or fewer.`
  }
  const model = form.model.trim()
  if (model.length > SETTINGS_MODEL_MAX) {
    return `The model name must be ${String(SETTINGS_MODEL_MAX)} characters or fewer.`
  }
  if (model.length > 0 && !MODEL_PATTERN.test(model)) {
    return 'The model name may use letters, digits and . _ : [ ] - only.'
  }
  const port = form.remoteAnswers.port
  if (!Number.isInteger(port) || port < OFFICE_REMOTE_PORT_MIN || port > OFFICE_REMOTE_PORT_MAX) {
    return `The phone page port must be a whole number from ${String(OFFICE_REMOTE_PORT_MIN)} to ${String(OFFICE_REMOTE_PORT_MAX)}.`
  }
  const taskBudgetProblem = budgetProblem(form.budget.perTaskUsd, 'budget per task')
  if (taskBudgetProblem !== null) return taskBudgetProblem
  const dayBudgetProblem = budgetProblem(form.budget.perDayUsd, 'budget per day')
  if (dayBudgetProblem !== null) return dayBudgetProblem
  return null
}

/** Longest accepted task title (main caps the IPC payload at the same 120 chars). */
const TASK_TITLE_MAX = 120
/** Longest accepted task description (main caps the IPC payload at the same 8000 chars). */
const TASK_DESCRIPTION_MAX = 8000

/**
 * Null when the "New task" form can be sent. Both fields are measured trimmed: that is what main stores and hands to
 * the Tech Lead, so a title of only blanks is not a task. The limits mirror main's, so a form that looks valid is
 * never rejected after a few seconds of "Sending...".
 */
export function validateTaskForm(title: string, description: string): string | null {
  const trimmedTitle = title.trim()
  const trimmedDescription = description.trim()
  if (trimmedTitle.length === 0) return 'Enter a task title.'
  if (trimmedTitle.length > TASK_TITLE_MAX) {
    return `Keep the title to ${String(TASK_TITLE_MAX)} characters or fewer.`
  }
  if (trimmedDescription.length === 0) return 'Describe what the team should build.'
  if (trimmedDescription.length > TASK_DESCRIPTION_MAX) {
    return `Keep the description to ${String(TASK_DESCRIPTION_MAX)} characters or fewer.`
  }
  return null
}

/** D119: the longest accepted branch, tag or commit name a test-only task may name. */
export const TEST_REF_MAX = 200

/**
 * D119: null when a test-only task's branch/tag/commit may be sent. Empty is fine (the repo's current branch); a real
 * git ref or commit id never holds a space. Measured trimmed, because that is what main stores.
 */
export function validateTestRef(value: string): string | null {
  const trimmed = value.trim()
  if (trimmed.length === 0) return null
  if (/\s/.test(trimmed)) return 'The branch, tag or commit must not contain spaces.'
  if (trimmed.length > TEST_REF_MAX) {
    return `Keep the branch, tag or commit to ${String(TEST_REF_MAX)} characters or fewer.`
  }
  return null
}

/** D119: the turn count from which an adviser's conversation is long enough to suggest starting fresh. */
export const ADVISOR_TURNS_HINT_AT = 40

/** D119: the "start fresh" hint of an adviser, or null while its conversation is still short (or unknown). */
export function advisorTurnsHint(turns: number | undefined): string | null {
  if (turns === undefined || !Number.isFinite(turns) || turns < ADVISOR_TURNS_HINT_AT) return null
  return `Long conversation (${String(Math.floor(turns))} turns): start fresh to save tokens`
}

/** D104: the longest accepted plan feedback (main caps the IPC payload at the same 4000 chars). */
export const PLAN_FEEDBACK_MAX = 4000

/**
 * Null when "Ask for changes" can send. Measured trimmed, because blanks are not a request the Tech Lead can act on;
 * the limit mirrors main's, so a text that looks valid is never rejected after the click.
 */
export function validatePlanFeedback(text: string): string | null {
  const trimmed = text.trim()
  if (trimmed.length === 0) return 'Say what the Tech Lead should change.'
  if (trimmed.length > PLAN_FEEDBACK_MAX) {
    return `Keep the feedback to ${String(PLAN_FEEDBACK_MAX)} characters or fewer.`
  }
  return null
}
