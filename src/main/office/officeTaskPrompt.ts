// Office mode (D101, D102, D103, D106): the prompt a task from the real person becomes when the wiring hands it to the
// Tech Lead. Pure text, so the order of work (decide which advisers the task needs, always consult the configured ones,
// split, ask the person only when nobody can answer, have the Tester run the work, let the reviewer check, close with a
// report) is checked by a test instead of by watching a real session. D106: the text is a template the person edits
// (settings.workflowPrompt); this file supplies the values behind its {{PLACEHOLDERS}}. Kept compact: it is one message
// in a model's turn.
import type { OfficeAdvisorRole, OfficeRepoView } from '../../shared/officeTypes'
import { effectiveWorkflowPrompt, renderWorkflowPrompt } from '../../shared/officeWorkflowPrompt'

/** One adviser the Tech Lead consults, as the workflow names it. */
export interface OfficeTaskAdviser {
  readonly role: OfficeAdvisorRole
  readonly title: string
}

/** D103: an active adviser the Tech Lead may consult, with its routing keywords as hints. */
export interface OfficeTaskAdviserHint extends OfficeTaskAdviser {
  readonly summary: string
  readonly keywords: readonly string[]
}

/**
 * What the configured office says about a new task (D103, D106): every adviser it may consult, the workflow's
 * "always consult" list, the Tester and its gate, the reviewer, the repos and the person's workflow prompt.
 */
export interface OfficeTaskPromptContext {
  /** Route hint from the submitter: build or test-only. */
  readonly intent?: 'build' | 'test'
  /** Every active adviser except the Tech Lead (the decisions are the Tech Lead's own). */
  readonly advisers: readonly OfficeTaskAdviserHint[]
  /** workflow.intake: consulted on every task, in this order; empty means nobody is automatic. */
  readonly alwaysConsult: readonly OfficeTaskAdviser[]
  /** The workflow's test gate: a passing Tester verdict is required before done. */
  readonly testBeforeDone: boolean
  /** The Tester is switched on and has a session: only then can the Tech Lead request a test. */
  readonly testerActive: boolean
  readonly reviewer?: OfficeTaskAdviser
  /** D106: the repos the task is about, in the order the person picked them; empty means none. */
  readonly repos: readonly OfficeRepoView[]
  /** D104: the newest lessons of the project memory (oldest first), so a new task inherits what earlier ones learned. */
  readonly lessons: readonly string[]
  /** D104: workflow.approvePlan: the person approves the plan before any developer starts. */
  readonly approvePlan: boolean
  /** D106: the person's workflow prompt ('' = the built-in one); the values below fill its {{PLACEHOLDERS}}. */
  readonly workflowPrompt: string
}

/** One-line context PM needs before picking the first handoff. */
function pmContext(
  task: { id: string; title: string; description: string; ticketId?: string },
  ctx: OfficeTaskPromptContext
): string {
  const repo = repoText(ctx.repos, false)
  const ticket = `Ticket id: ${task.ticketId ?? 'none'}`
  const intent = `Intent: ${ctx.intent ?? 'build'}`
  return `${repo}\n${ticket}\n${intent}`
}

/** D110: PM entry prompt: route first, keep it lean, avoid adviser tours unless required. */
export function buildPmTaskPrompt(
  task: { id: string; title: string; description: string; ticketId?: string },
  ctx: OfficeTaskPromptContext
): string {
  const description = clippedPmDescription(task.description)
  const lines = [
    `[Office] New task from the user (id ${task.id}): ${task.title}`,
    '',
    `Task id: ${task.id}`,
    `Task title: ${task.title}`,
    description,
    '',
    pmContext(task, ctx),
    '',
    'You are PM. Do not deep-analyze. Decide the first handoff quickly:',
    `- Read the full task text with office_get_task ${task.id} before routing.`,
    '- Testing-only work: hand off to tester (Tester owns a ticket session/worktree; no developer hop).',
    '- Implementation work: hand off to techlead.',
    '- Requirement/architecture/database clarifications: hand off only to the one needed role.',
    'Do not ask BA/SA/DBA by default. Prefer office_handoff over office_ask for ownership transfer.',
    '',
    'PM handoff contract (strict):',
    '1. Choose exactly one first target role.',
    '2. Call office_handoff once with:',
    `   task_id=${task.id}`,
    '   role=<techlead|tester|ba|sa|dba|custom-...>',
    '   expected="<outcome>"',
    '   constraints="<constraints>"',
    '3. Do not produce multi-role tours. One task starts with one owner.',
    '',
    `Delivery guard: if any part looked cut off, ask for a resend and include "CUT_OFF task_id=${task.id}" in your reply.`
  ]
  return lines.join('\n').trim()
}

const PM_DESCRIPTION_MAX = 1400

/** Keeps PM briefs compact so terminal delivery is reliable even for long user descriptions. */
function clippedPmDescription(description: string): string {
  const text = description.trim()
  if (text.length <= PM_DESCRIPTION_MAX) return text
  return `${text.slice(0, PM_DESCRIPTION_MAX)}\n\n[Description clipped for safe delivery. Ask Tech Lead for full details if needed.]`
}

/** One adviser line: who it is, what it decides, and the topics that point at it. */
function adviserLine(adviser: OfficeTaskAdviserHint): string {
  const hints = adviser.keywords.length > 0 ? ` [hints: ${adviser.keywords.join(', ')}]` : ''
  return `   ${adviser.title} (${adviser.role}): ${adviser.summary}${hints}`
}

/** The adviser names as a step line (or the ALWAYS_CONSULT value) reads them. */
function consultNames(alwaysConsult: readonly OfficeTaskAdviser[]): readonly string[] {
  return alwaysConsult.map((adviser) => `${adviser.title} (${adviser.role})`)
}

/**
 * The repository context every step needs: one line with repo_id, several lines when the task spans repos (one
 * developer per repo, else two worktrees of the same task would collide), or the Office-folder fallback. `canStaff` is
 * false for PM, which routes but has no tool to create developers (D119 item 11).
 */
function repoText(repos: readonly OfficeRepoView[], canStaff: boolean): string {
  const [first] = repos
  if (first === undefined) return 'No repository is set: developers work in the Office folder.'
  if (repos.length === 1) {
    return canStaff
      ? `Repository: ${first.name} at ${first.path} (id ${first.id}); staff it with office_assign_developer repo_id so each developer gets its own worktree.`
      : `Repository: ${first.name} at ${first.path} (id ${first.id}).`
  }
  const list = repos.map((repo) => `${repo.name} at ${repo.path} (id ${repo.id})`).join('; ')
  const span = `Repositories (this task spans them): ${list}`
  return canStaff
    ? `${span}\nStaff one developer per repository with office_assign_developer repo_id, and split the work so each sub-task stays in one repository.`
    : span
}

/** D104: what earlier tasks learned (the project memory file), as a block that starts with a blank line. */
function lessonsText(lessons: readonly string[]): string {
  if (lessons.length === 0) return ''
  return `\n\nProject memory (lessons from earlier tasks):\n${lessons.map((lesson) => `- ${lesson}`).join('\n')}`
}

/** The adviser block on its own, so a person can write their own steps around it. */
function advisersText(ctx: OfficeTaskPromptContext): string {
  if (ctx.advisers.length === 0) return 'No other adviser is active; write the requirements and the solution yourself.'
  return ctx.advisers.map(adviserLine).join('\n')
}

/** D103: only a switched-on Tester can be asked; the workflow decides whether its verdict gates "done". */
function testGateText(ctx: OfficeTaskPromptContext): string {
  return ctx.testerActive && ctx.testBeforeDone ? 'A passing Tester verdict is required before done.' : ''
}

/** The numbered steps, exactly in the order the workflow applies them. */
function workflowSteps(task: { id: string }, ctx: OfficeTaskPromptContext): readonly string[] {
  if (ctx.intent === 'test') {
    return [
      '1. Keep this in a testing-only path: do not ask BA/SA/DBA unless a blocker explicitly requires one.',
      `2. Ensure exactly one developer owns task ${task.id} (create/assign if none exists), and ask that developer for the latest test-ready branch/worktree state.`,
      '3. Call office_request_test immediately so Tester validates the work first; include developer context so Tester can run the right checks.',
      "4. If Tester fails, send one concise fix loop back to that same developer, then request test again (office_request_test).",
      "5. If Tester passes, close with office_set_task_status done and a report (what was verified, test evidence, and any follow-ups)."
    ]
  }
  const lines: string[] = []
  let step = 1
  if (ctx.advisers.length === 0) {
    lines.push(`${step++}. ${advisersText(ctx)}`)
  } else {
    lines.push(`${step++}. Read the task text with office_get_task ${task.id} and decide which advisers it needs:`)
    for (const adviser of ctx.advisers) lines.push(adviserLine(adviser))
    lines.push(
      '   Consult only those; a small, clear task may need none. Pass task_id to office_ask so the person sees who was consulted.'
    )
  }

  if (ctx.alwaysConsult.length > 0) {
    const names = consultNames(ctx.alwaysConsult).join(', ')
    lines.push(`${step++}. Always consult first, in this order, with office_ask and task_id ${task.id}: ${names}.`)
  }

  // D104: with plan approval on, no developer may start before the person has seen the plan.
  if (ctx.approvePlan) {
    lines.push(
      `${step++}. Before you create or assign any developer, send your plan with office_submit_plan and wait for the person's decision.`
    )
  }

  lines.push(
    `${step++}. Write the solution, then split it into small developer tasks with office_create_task, parent_id ${task.id}; staff each sub-task with office_assign_developer (create + assign in one call).`,
    `${step++}. When a sub-task needs another one finished first, pass depends_on in office_create_task.`,
    `${step++}. If no role can answer a question, raise ALL the task's questions at once with office_raise_question (single, multi, confirm or text, with options and a recommendation). The task is then on hold: do not work on it until the office says the answers are in.`
  )

  if (ctx.testerActive) {
    const gate = ctx.testBeforeDone ? ' A passing verdict is required before done.' : ''
    lines.push(
      `${step++}. When a developer reports done, call office_request_test so the Tester runs the work.${gate} Send any failure back to the developer.`
    )
  }

  // The reviewer is a gate on "done" (D102): the tool refuses to close a task without its note.
  if (ctx.reviewer !== undefined) {
    lines.push(
      `${step++}. Before done, ask the ${ctx.reviewer.title} with office_ask to review the result and record it in a note "Reviewed by ${ctx.reviewer.role}: ...".`
    )
  }

  lines.push(
    `${step++}. When you close this task, pass lessons (durable commands, conventions, gotchas) in office_set_task_status.`,
    `${step++}. Close this task with office_set_task_status done and a report: summary, what changed, branches/worktrees and files, tests, follow-ups.`
  )
  return lines
}

/**
 * The message typed into the Tech Lead's session for a new task from the user.
 *
 * The description is copied whole on purpose: it is the person's own words and the only place the Tech Lead sees
 * them (office_list_tasks shows just the title), so truncating it would silently lose the request. The values stay
 * short so a normal task prompt fits well under 2400 characters, even with the default template.
 */
export function buildTechLeadTaskPrompt(
  task: { id: string; title: string; description: string },
  ctx: OfficeTaskPromptContext
): string {
  const values: Record<string, string> = {
    TASK_ID: task.id,
    TASK_TITLE: task.title,
    TASK_DESCRIPTION: task.description,
    REPOS: repoText(ctx.repos, true),
    LESSONS: lessonsText(ctx.lessons),
    STEPS: workflowSteps(task, ctx).join('\n'),
    ADVISERS: advisersText(ctx),
    ALWAYS_CONSULT: consultNames(ctx.alwaysConsult).join(', '),
    REVIEWER: ctx.reviewer === undefined ? '' : ctx.reviewer.title,
    TEST_GATE: testGateText(ctx)
  }
  const prompt = renderWorkflowPrompt(effectiveWorkflowPrompt(ctx.workflowPrompt), values)
  // The Tech Lead passes the id to every Office tool: a template that dropped {{TASK_ID}} still gets it.
  return prompt.includes(task.id) ? prompt : `${prompt}\n\n(Task id: ${task.id})`
}
