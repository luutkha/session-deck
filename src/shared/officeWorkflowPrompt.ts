// Office mode (D106): the Tech Lead's workflow prompt as a template the person can edit in Office Setup. The app fills
// the {{PLACEHOLDERS}} from the task and the configured workflow, so a custom prompt still knows the task id and the
// rules the Office tools enforce. Pure: no Node, no DOM (the renderer shows the placeholder list and the preview).

/** One placeholder the editor lists next to the prompt. */
export interface WorkflowPlaceholder {
  readonly name: string
  readonly description: string
}

/** D106: every placeholder renderWorkflowPrompt can fill, in the order the editor lists them. */
export const WORKFLOW_PROMPT_PLACEHOLDERS: readonly WorkflowPlaceholder[] = [
  { name: 'TASK_ID', description: 'The task id the Tech Lead passes to every Office tool.' },
  { name: 'TASK_TITLE', description: 'The task title, on one line.' },
  { name: 'TASK_DESCRIPTION', description: "The person's own words: the whole task description." },
  {
    name: 'REPOS',
    description: 'The repository line (or lines) of the task, with the repo_id instruction developers need.'
  },
  {
    name: 'LESSONS',
    description: 'The project-memory block of earlier tasks, starting with a blank line; empty when there are no lessons.'
  },
  {
    name: 'STEPS',
    description: 'The numbered steps from the workflow: advisers, always consult, plan approval, test gate, reviewer.'
  },
  { name: 'ADVISERS', description: 'Every active adviser with its role, summary and topic hints.' },
  { name: 'ALWAYS_CONSULT', description: 'The advisers consulted on every task, in order; empty when none.' },
  { name: 'REVIEWER', description: "The reviewer's title; empty when the workflow names none." },
  { name: 'TEST_GATE', description: 'The sentence that a passing Tester verdict is required before done; empty when off.' }
]

/** D106: the built-in flow, used while the person has not written one (the output matches the pre-D106 prompt). */
export const DEFAULT_WORKFLOW_PROMPT = `[Office] New task from the user (id {{TASK_ID}}): {{TASK_TITLE}}

{{TASK_DESCRIPTION}}

{{REPOS}}{{LESSONS}}

You own this task and the team. Steps:
{{STEPS}}

A task can be paused by the person (restart, quota, budget); stop when the office says so.`

/** The editor refuses a longer prompt: it is one message in a model's turn, like the adviser prompts. */
export const WORKFLOW_PROMPT_MAX = 20000

/** {{NAME}}: braces with optional spaces inside, the name as a plain identifier. */
const PLACEHOLDER_RE = /\{\{[ \t]*([A-Za-z0-9_-]+)[ \t]*\}\}/g

/**
 * The template with its known placeholders filled. A placeholder whose name is not in `values` stays as written (the
 * editor warns about it, but the prompt must still send something sensible), and 3+ newlines collapse so an empty
 * placeholder cannot leave a hole in the message.
 */
export function renderWorkflowPrompt(template: string, values: Readonly<Record<string, string>>): string {
  const filled = template.replace(PLACEHOLDER_RE, (match, name: string) => {
    const value = Object.hasOwn(values, name) ? values[name] : undefined
    return value ?? match
  })
  return filled.replace(/\n{3,}/g, '\n\n').trimEnd()
}

/** Placeholder names the template uses that the app cannot fill, once each, in the order they appear. */
export function unknownPlaceholders(template: string): readonly string[] {
  const known = new Set(WORKFLOW_PROMPT_PLACEHOLDERS.map((placeholder) => placeholder.name))
  const used = [...template.matchAll(PLACEHOLDER_RE)]
    .map((match) => match[1] ?? '')
    .filter((name) => name.length > 0 && !known.has(name))
  return [...new Set(used)]
}

/** The prompt to render: the person's own, or the built-in one while it is empty or whitespace. */
export function effectiveWorkflowPrompt(stored: string): string {
  return stored.trim().length > 0 ? stored : DEFAULT_WORKFLOW_PROMPT
}
