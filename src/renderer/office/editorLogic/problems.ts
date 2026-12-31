// Office Setup screen: everything that stops Save (D106, D108, D120): the problems as plain sentences for the
// person, the workflow prompt as it is stored and the values the prompt preview fills its placeholders with.

import type { OfficeAdvisorRole, OfficeRepoView, OfficeRole, OfficeSettingsFile } from '../../../shared/officeTypes'
import { ADVISOR_ROLES, CUSTOM_ROLES_MAX, OFFICE_JIRA_GUIDE_MAX, OFFICE_ROLES } from '../../../shared/officeTypes'
import {
  DEFAULT_WORKFLOW_PROMPT,
  WORKFLOW_PROMPT_MAX,
  effectiveWorkflowPrompt
} from '../../../shared/officeWorkflowPrompt'
import {
  advisorAgent,
  advisorModel,
  advisorModelProblem,
  developerAgent,
  developerModelProblem
} from './agents'
import {
  DEV_INSTRUCTIONS_MAX,
  TEMPLATE_PROMPT_MAX,
  TEMPLATE_SUMMARY_MAX,
  TEMPLATE_TITLE_MAX
} from './limits'
import { OFFICE_REPO_COMMAND_FIELDS, jiraGuide, repoCommandsProblems } from './repos'
import { effectiveTemplate } from './templates'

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
