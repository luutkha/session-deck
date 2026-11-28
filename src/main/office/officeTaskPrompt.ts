// Office mode (D101, D102, D103): the prompt a task from the real person becomes when the wiring hands it to the
// Tech Lead. Pure text, so the order of work (decide which advisers the task needs, always consult the configured ones,
// split, ask the person only when nobody can answer, have the Tester run the work, let the reviewer check, close with a
// report) is checked by a test instead of by watching a real session. Kept compact: it is one message in a model's turn.
import type { OfficeAdvisorRole } from '../../shared/officeTypes'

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
 * What the configured office says about a new task (D103): every adviser it may consult, the workflow's
 * "always consult" list, the Tester and its gate, the reviewer and the repo.
 */
export interface OfficeTaskPromptContext {
  /** Every active adviser except the Tech Lead (the decisions are the Tech Lead's own). */
  readonly advisers: readonly OfficeTaskAdviserHint[]
  /** workflow.intake: consulted on every task, in this order; empty means nobody is automatic. */
  readonly alwaysConsult: readonly OfficeTaskAdviser[]
  /** The workflow's test gate: a passing Tester verdict is required before done. */
  readonly testBeforeDone: boolean
  /** The Tester is switched on and has a session: only then can the Tech Lead request a test. */
  readonly testerActive: boolean
  readonly reviewer?: OfficeTaskAdviser
  readonly repo?: { readonly id: string; readonly name: string; readonly path: string }
  /** D104: the newest lessons of the project memory (oldest first), so a new task inherits what earlier ones learned. */
  readonly lessons: readonly string[]
  /** D104: workflow.approvePlan: the person approves the plan before any developer starts. */
  readonly approvePlan: boolean
}

/** One adviser line: who it is, what it decides, and the topics that point at it. */
function adviserLine(adviser: OfficeTaskAdviserHint): string {
  const hints = adviser.keywords.length > 0 ? ` [hints: ${adviser.keywords.join(', ')}]` : ''
  return `   ${adviser.title} (${adviser.role}): ${adviser.summary}${hints}`
}

/**
 * The message typed into the Tech Lead's session for a new task from the user.
 *
 * The description is copied whole on purpose: it is the person's own words and the only place the Tech Lead sees
 * them (office_list_tasks shows just the title), so truncating it would silently lose the request. The fixed text
 * stays short so a normal task prompt fits well under 2400 characters.
 */
export function buildTechLeadTaskPrompt(
  task: { id: string; title: string; description: string },
  ctx: OfficeTaskPromptContext
): string {
  const lines: string[] = [
    `[Office] New task from the user (id ${task.id}): ${task.title}`,
    '',
    task.description,
    ''
  ]

  // The repo is context for every step, so it comes before them: a developer without one works in the Office folder.
  lines.push(
    ctx.repo === undefined
      ? 'No repository is set: developers work in the Office folder.'
      : `Repository: ${ctx.repo.name} at ${ctx.repo.path} (id ${ctx.repo.id}); create developers with repo_id so each gets its own worktree.`
  )
  // D104: what earlier tasks learned (the project memory file) comes before the steps, as context for all of them.
  if (ctx.lessons.length > 0) {
    lines.push('', 'Project memory (lessons from earlier tasks):')
    for (const lesson of ctx.lessons) lines.push(`- ${lesson}`)
  }
  lines.push('', 'You own this task and the team. Steps:')

  let step = 1
  if (ctx.advisers.length === 0) {
    lines.push(`${step++}. No other adviser is active; write the requirements and the solution yourself.`)
  } else {
    lines.push(`${step++}. Read the task and decide which advisers it needs:`)
    for (const adviser of ctx.advisers) lines.push(adviserLine(adviser))
    lines.push(
      '   Consult only those; a small, clear task may need none. Pass task_id to office_ask so the person sees who was consulted.'
    )
  }

  if (ctx.alwaysConsult.length > 0) {
    const names = ctx.alwaysConsult.map((adviser) => `${adviser.title} (${adviser.role})`).join(', ')
    lines.push(`${step++}. Always consult first, in this order, with office_ask and task_id ${task.id}: ${names}.`)
  }

  // D104: with plan approval on, no developer may start before the person has seen the plan.
  if (ctx.approvePlan) {
    lines.push(
      `${step++}. Before you create or assign any developer, send your plan with office_submit_plan and wait for the person's decision.`
    )
  }

  lines.push(
    `${step++}. Write the solution, then split it into small developer tasks with office_create_task, parent_id ${task.id}; create and assign a developer per sub-task with office_create_developer and office_assign.`,
    `${step++}. When a sub-task needs another one finished first, pass depends_on in office_create_task.`,
    `${step++}. If no role can answer a question, raise ALL the task's questions at once with office_raise_question (single, multi, confirm or text, with options and a recommendation). The task is then on hold: do not work on it until the office says the answers are in.`
  )

  // D103: only a switched-on Tester can be asked; the workflow decides whether its verdict gates "done".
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
    `${step++}. Close this task with office_set_task_status done and a report: summary, what changed, branches/worktrees and files, tests, follow-ups.`,
    '',
    'A task can be paused by the person (restart, quota, budget); stop when the office says so.'
  )
  return lines.join('\n')
}
