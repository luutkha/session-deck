// Office mode (D101): the prompt a task from the real person becomes when the wiring hands it to the Tech Lead. Pure
// text, so the order of work (consult BA/SA/DBA, split, assign, ask the person only when nobody can answer) is checked
// by a test instead of by watching a real session. Kept compact: it is one message in a model's turn.

/**
 * The message typed into the Tech Lead's session for a new task from the user.
 *
 * The description is copied whole on purpose: it is the person's own words and the only place the Tech Lead sees
 * them (office_list_tasks shows just the title), so truncating it would silently lose the request. The fixed text
 * stays short so a normal task prompt fits well under 1500 characters.
 */
export function buildTechLeadTaskPrompt(task: { id: string; title: string; description: string }): string {
  return [
    `[Office] New task from the user (id ${task.id}): ${task.title}`,
    '',
    task.description,
    '',
    'You own this task and the team. Steps:',
    '1. Ask the BA with office_ask to turn it into requirements and acceptance criteria.',
    '2. Ask the SA with office_ask about the architecture and infrastructure impact.',
    '3. Ask the DBA with office_ask if a database is involved.',
    `4. Write the solution, then split it into small developer tasks with office_create_task; task id ${task.id} stays the parent, so name it in every description.`,
    '5. Create the developers with office_create_developer (ask the user nothing; they work in the Office folder unless a worktree is known) and assign the work with office_assign.',
    '6. If no role can answer a question, use office_raise_question for the real person and do not guess.',
    '7. Follow every developer until done, then close the task with office_set_task_status.'
  ].join('\n')
}
