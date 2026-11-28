// Office mode (D101, D102): the prompt a task from the real person becomes when the wiring hands it to the Tech Lead.
// Pure text, so the order of work (consult the intake advisers, split, ask the person only when nobody can answer,
// let the reviewer check, close with a report) is checked by a test instead of by watching a real session. Kept
// compact: it is one message in a model's turn.
import type { OfficeAdvisorRole } from '../../shared/officeTypes'

/** One adviser the Tech Lead consults on a new task, as the workflow names it. */
export interface OfficeTaskAdviser {
  readonly role: OfficeAdvisorRole
  readonly title: string
}

/** One topic rule of the workflow: a question mentioning a keyword goes to that adviser. */
export interface OfficeTaskRouting {
  readonly title: string
  readonly keywords: readonly string[]
}

/** What the configured workflow says about a new task (D102): who to ask, who reviews, which repo, what is routed. */
export interface OfficeTaskPromptContext {
  readonly intake: readonly OfficeTaskAdviser[]
  readonly reviewer?: OfficeTaskAdviser
  readonly repo?: { readonly id: string; readonly name: string; readonly path: string }
  readonly routing: readonly OfficeTaskRouting[]
}

/**
 * The message typed into the Tech Lead's session for a new task from the user.
 *
 * The description is copied whole on purpose: it is the person's own words and the only place the Tech Lead sees
 * them (office_list_tasks shows just the title), so truncating it would silently lose the request. The fixed text
 * stays short so a normal task prompt fits well under 1500 characters.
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
  lines.push('', 'You own this task and the team. Steps:')

  let step = 1
  if (ctx.intake.length === 0) {
    lines.push(`${step++}. No adviser review is configured; write the requirements yourself.`)
  }
  for (const adviser of ctx.intake) {
    lines.push(`${step++}. Ask the ${adviser.title} with office_ask to review the task and answer in its own area.`)
  }

  if (ctx.routing.length > 0) {
    lines.push(`${step++}. Route a later question to the adviser whose topics it touches (keywords, case-insensitive):`)
    for (const rule of ctx.routing) lines.push(`   ${rule.title}: ${rule.keywords.join(', ')}`)
  }

  lines.push(
    `${step++}. Write the solution, then split it into small developer tasks with office_create_task, parent_id ${task.id}.`,
    `${step++}. Create a developer per sub-task with office_create_developer and assign it with office_assign.`,
    `${step++}. If no role can answer a question, raise ALL the task's questions at once with office_raise_question (single, multi, confirm or text, with options and a recommendation). The task is then on hold: do not work on it until the office says the answers are in.`
  )

  // The reviewer is a gate on "done" (D102): the tool refuses to close a task without its note.
  if (ctx.reviewer !== undefined) {
    lines.push(
      `${step++}. Before done, ask the ${ctx.reviewer.title} with office_ask to review the result and record it in a note "Reviewed by ${ctx.reviewer.role}: ...".`
    )
  }

  lines.push(
    `${step++}. Close this task with office_set_task_status done and a report: summary, what changed, branches/worktrees and files, tests, follow-ups.`
  )
  return lines.join('\n')
}
