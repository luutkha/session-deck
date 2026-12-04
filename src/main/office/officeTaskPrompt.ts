// Office mode (D101, D102, D103, D106): the prompt a task from the real person becomes when the wiring hands it to the
// Tech Lead. Pure text, so the order of work (decide which advisers the task needs, always consult the configured ones,
// split, ask the person only when nobody can answer, have the Tester run the work, let the reviewer check, close with a
// report) is checked by a test instead of by watching a real session. D106: the text is a template the person edits
// (settings.workflowPrompt); this file supplies the values behind its {{PLACEHOLDERS}}. Kept compact: it is one message
// in a model's turn.
import type { OfficeAdvisorRole, OfficeRepoCommands, OfficeRepoView, OfficeTaskRisk, OfficeTaskSize } from '../../shared/officeTypes'
import { OFFICE_COMMAND_OUTPUT_MAX } from '../../shared/officeTypes'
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
  /** D120: the task's acceptance criteria; the Tech Lead passes them on to the sub-tasks. */
  readonly acceptance?: readonly string[]
  /** D120: a ready-made "similar earlier work" section (the wiring builds it from the project memory). */
  readonly similar?: string
  /** D120: workflow.autoFlow: the app makes the obvious moves after a report (absent = on). */
  readonly autoFlow?: boolean
  /** D120: workflow.maxParallelDevelopers; 0 or absent = no cap. */
  readonly maxParallelDevelopers?: number
  /** D121: the person's compiled flow for this task (describeRoute plus the steps' notes); absent = built-in flow. */
  readonly flowText?: string
  /** D121: the route's name, so the PM brief can quote it. */
  readonly flowName?: string
  /** D122: the PM's size for the task; S skips the advisers and one developer does it, L consults the whole team. */
  readonly size?: OfficeTaskSize
}

/** D121: the person's flow text, or '' when the task follows the built-in flow. */
function flowTextOf(ctx: OfficeTaskPromptContext): string {
  return ctx.flowText?.trim() ?? ''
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
  // D120: the whole description is sent. D119 writes a long brief to a file, so clipping loses the person's words
  // for no gain and the "ask the Tech Lead" fallback only made the PM look like it had the full text when it did not.
  const description = task.description.trim()
  const flow = flowTextOf(ctx)
  const flowName = ctx.flowName?.trim() ?? ''
  const lines = [
    `[Office] New task from the user (id ${task.id}): ${task.title}`,
    '',
    `Task id: ${task.id}`,
    `Task title: ${task.title}`,
    description,
    '',
    pmContext(task, ctx),
    '',
    // D121: the person saved this flow, so the PM routes the task into it rather than inventing one.
    ...(flow.length > 0
      ? [
          flowName.length > 0
            ? `This task follows the person's flow "${flowName}": ${flow}. Route it so that flow can run.`
            : `This task follows the person's flow: ${flow}. Route it so that flow can run.`,
          ''
        ]
      : []),
    'You are PM. Do not deep-analyze. Decide the first handoff quickly:',
    `- Read the full task text with office_get_task ${task.id} before routing.`,
    '- Testing-only work: hand off to tester (Tester owns a ticket session/worktree; no developer hop).',
    '- Implementation work: hand off to techlead.',
    '- Requirement/architecture/database clarifications: hand off only to the one needed role.',
    'Do not ask BA/SA/DBA by default. Prefer office_handoff over office_ask for ownership transfer.',
    '',
    'PM handoff contract (strict):',
    '1. Choose exactly one first target role.',
    '2. Size the task in the same handoff: size=S for one small change in one place with no design questions, size=M for normal work, size=L when it is cross-cutting, needs a new design, spans several repos or touches risky areas.',
    '3. Call office_handoff once with:',
    `   task_id=${task.id}`,
    '   role=<techlead|tester|ba|sa|dba|custom-...>',
    '   size=<S|M|L>',
    '   expected="<outcome>"',
    '   constraints="<constraints>"',
    '4. Do not produce multi-role tours. One task starts with one owner.',
    '',
    `Delivery guard: if any part looked cut off, ask for a resend and include "CUT_OFF task_id=${task.id}" in your reply.`
  ]
  return lines.join('\n').trim()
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

/** D120: the acceptance criteria as bullets, or '' when the task has none. */
function acceptanceBullets(acceptance: readonly string[] | undefined): string {
  const criteria = (acceptance ?? []).map((line) => line.trim()).filter((line) => line.length > 0)
  return criteria.map((line) => `- ${line}`).join('\n')
}

/** D120: what the app does by itself after a report (workflow.autoFlow, on unless the person switched it off). */
function autoFlowText(): string {
  return 'The app moves the work along: after a developer reports done it sends the task to the Tester and the reviewer, sends failures back to the developer and closes passing sub-tasks. You are asked only to write the final report. An office_ask may answer within 60 s; if the adviser is slower, carry on and the answer is typed into your session later as "[Office] Answer from <Title> ...".'
}

/** The numbered steps, exactly in the order the workflow applies them. */
function workflowSteps(task: { id: string }, ctx: OfficeTaskPromptContext): readonly string[] {
  const cap = ctx.maxParallelDevelopers ?? 0
  if (ctx.intent === 'test') {
    const lines: string[] = [
      '1. Keep this in a testing-only path: do not ask BA/SA/DBA unless a blocker explicitly requires one.',
      `2. Ensure exactly one developer owns task ${task.id} (create/assign if none exists), and ask that developer for the latest test-ready branch/worktree state.`,
      '3. Call office_request_test immediately so Tester validates the work first; include developer context so Tester can run the right checks.',
      "4. If Tester fails, send one concise fix loop back to that same developer, then request test again (office_request_test).",
      "5. If Tester passes, close with office_set_task_status done and a report (what was verified, test evidence, and any follow-ups)."
    ]
    if (cap > 0) {
      lines.push(
        `${lines.length + 1}. office_assign_developer queues work when all ${cap} slots are busy; queued work starts by itself when one frees up.`
      )
    }
    if (ctx.autoFlow !== false) lines.push(`${lines.length + 1}. ${autoFlowText()}`)
    return lines
  }
  const lines: string[] = []
  let step = 1
  const size = ctx.size
  if (size === 'S') {
    // D122: a small task needs no adviser tour; one developer makes the change.
    lines.push(`${step++}. This is a small task (S): do not consult the advisers; keep the work short and in one place.`)
  } else if (ctx.advisers.length === 0) {
    lines.push(`${step++}. ${advisersText(ctx)}`)
  } else {
    lines.push(`${step++}. Read the task text with office_get_task ${task.id} and decide which advisers it needs:`)
    for (const adviser of ctx.advisers) lines.push(adviserLine(adviser))
    lines.push(
      size === 'L'
        ? '   This is a large task (L): consult every active adviser above with office_ask before you plan.'
        : '   Consult only those; a small, clear task may need none. Pass task_id to office_ask so the person sees who was consulted.'
    )
  }

  if (ctx.alwaysConsult.length > 0 && size !== 'S') {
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
    `${step++}. ${
      size === 'S'
        ? 'Write the small solution, then create one developer task with office_create_task'
        : 'Write the solution, then split it into small developer tasks with office_create_task'
    }, parent_id ${task.id}; staff each sub-task with office_assign_developer (create + assign in one call). Declare each sub-task's files with scope (paths or globs) so overlapping work runs one after another.`
  )
  // D120: criteria are what the Tester checks, so every sub-task must carry the ones it covers.
  const criteria = acceptanceBullets(ctx.acceptance)
  if (criteria.length > 0) {
    const bullets = criteria
      .split('\n')
      .map((line) => `   ${line}`)
      .join('\n')
    lines.push(
      `${step++}. The task's acceptance criteria (pass each one on with office_create_task acceptance on the sub-task it belongs to):\n${bullets}`
    )
  }
  if (cap > 0) {
    lines.push(
      `${step++}. office_assign_developer queues work when all ${cap} slots are busy; queued work starts by itself when one frees up.`
    )
  }
  lines.push(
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

  // D120: say who moves the work, so the Tech Lead does not poll for every status change.
  if (ctx.autoFlow !== false) {
    lines.push(`${step++}. ${autoFlowText()}`)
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
    TEST_GATE: testGateText(ctx),
    // D120: extra values so a person's own template can place the criteria and the similar-work hint itself.
    ACCEPTANCE: acceptanceBullets(ctx.acceptance),
    SIMILAR: ctx.similar?.trim() ?? ''
  }
  const prompt = renderWorkflowPrompt(effectiveWorkflowPrompt(ctx.workflowPrompt), values)
  // The Tech Lead passes the id to every Office tool: a template that dropped {{TASK_ID}} still gets it.
  const withId = prompt.includes(task.id) ? prompt : `${prompt}\n\n(Task id: ${task.id})`
  // D120: the built-in flow lists the criteria in its steps; a template that drops STEPS still gets them, and the
  // precomputed similar-work section is added when the template does not place it itself.
  const extras: string[] = []
  const criteria = acceptanceBullets(ctx.acceptance)
  if (criteria.length > 0 && !withId.includes(criteria)) extras.push(`Acceptance criteria:\n${criteria}`)
  const similar = ctx.similar?.trim() ?? ''
  if (similar.length > 0 && !withId.includes(similar)) extras.push(`Similar work from earlier tasks:\n${similar}`)
  // D121: the person's own flow; the app runs the steps after development, so the Tech Lead only consults and builds.
  const flow = flowTextOf(ctx)
  if (flow.length > 0 && !withId.includes(flow)) {
    extras.push(
      `The person's flow for this task: ${flow}. Consult the advisers of its 'advises' steps in that order (office_ask with task_id) before development; the app runs the steps after development (tests, reviews, approvals, landing) by itself.`
    )
  }
  return extras.length === 0 ? withId : `${withId}\n\n${extras.join('\n\n')}`
}

/** The task fields a Tester brief needs (the whole OfficeTask is not required, so the text stays easy to test). */
export interface OfficeTesterBriefTask {
  readonly id: string
  readonly title: string
  readonly description?: string
  readonly ticketId?: string
  /** D119: the branch, tag or commit the Tester checks out before testing. */
  readonly testRef?: string
  /** D120: the acceptance criteria, checked one by one. */
  readonly acceptance?: readonly string[]
}

/** D120: what a Tester is told when work is dispatched to it. */
export interface TesterBriefInput {
  readonly task: OfficeTesterBriefTask
  /** D119: the developer's folder the Tester runs in. */
  readonly folder?: string
  /** D120: the repo's own test command from Office setup. */
  readonly testCommand?: string
  /** D120: the repo's own build command from Office setup. */
  readonly buildCommand?: string
  /** D120: the dispatch number; office_report and office_test_report must name it. */
  readonly attempt?: number
  readonly instructions?: string
}

/** D120: the checkout line of a Tester brief; absent when the task names no ref. */
function testRefLine(testRef: string | undefined): string {
  const ref = testRef?.trim() ?? ''
  return ref.length === 0 ? '' : `Check out ${ref} in your folder before testing (git fetch && git checkout ${ref}).`
}

/** D120: a non-empty "Run:" line for the Tester, or '' when the repo has none set. */
function runLine(command: string | undefined): string {
  const text = command?.trim() ?? ''
  return text.length === 0 ? '' : `Run: ${text}`
}

/**
 * D120: the message typed into the Tester's session. The criteria are numbered from 0 because office_test_report's
 * `criteria` entries carry that index; the commands are named so the report can record their exit codes.
 */
export function testerBrief(input: TesterBriefInput): string {
  const { task } = input
  const lines: string[] = [`[Office] Test task ${task.id}: ${task.title}`, '']
  const description = task.description?.trim() ?? ''
  if (description.length > 0) lines.push(description, '')
  const ticket = task.ticketId?.trim() ?? ''
  if (ticket.length > 0) lines.push(`Ticket: ${ticket}`)
  const ref = testRefLine(task.testRef)
  if (ref.length > 0) lines.push(ref)
  const folder = input.folder?.trim() ?? ''
  lines.push(
    folder.length > 0
      ? `Test the work in the developer's folder: ${folder}`
      : "Test the work in the folder the assignment names (office_get_task shows the task)."
  )
  const criteria = (task.acceptance ?? []).map((criterion) => criterion.trim()).filter((criterion) => criterion.length > 0)
  if (criteria.length > 0) {
    lines.push('', 'Acceptance criteria (check every one, in order; the index is 0-based):')
    criteria.forEach((criterion, index) => lines.push(`${index}. ${criterion}`))
  } else {
    lines.push('', `Check every acceptance criterion in the task (read it with office_get_task ${task.id}).`)
  }
  for (const line of [runLine(input.testCommand), runLine(input.buildCommand)]) {
    if (line.length > 0) lines.push(line)
  }
  const attempt = input.attempt ?? 0
  if (attempt > 0) lines.push(`This is attempt ${attempt}; pass attempt ${attempt} to office_report.`)
  lines.push(
    '',
    'Report progress with office_report and finish with office_test_report (pass/fail):',
    '- criteria: one { index, pass, note } per acceptance criterion (0-based).',
    `- commands: every command you ran with its exit code and the last lines it printed in output, [{ command, exitCode, output }]; at most ${OFFICE_COMMAND_OUTPUT_MAX} characters of output each.`,
    '- No output means no PASS: a command without its last lines is not evidence.',
    '- A pass needs every criterion passing; a failing criterion is a fail, with the failure and how to reproduce it.',
    `Read the whole task with office_get_task ${task.id} when the brief is not enough. Never edit code or commit; the developer makes every change.`
  )
  const instructions = input.instructions?.trim() ?? ''
  if (instructions.length > 0) lines.push('', 'Instructions:', instructions)
  return lines.join('\n')
}

/** D120: what a reviewer reads before it judges a developer's diff. */
export interface ReviewBriefInput {
  readonly task: { readonly id: string; readonly title: string }
  /** D120: the criteria the diff must satisfy; defaults to none. */
  readonly acceptance?: readonly string[]
  /** D120: the diff file the app wrote for this attempt. */
  readonly diffPath: string
  /** D120: the Tester's summary, so the reviewer does not repeat the test run. */
  readonly testSummary?: string
  /** D121: what the person asked this review step to check. */
  readonly stepNote?: string
  readonly attempt?: number
  /** D122: the developer's worktree; with runsCode the reviewer reads it and runs the repo commands. */
  readonly worktreePath?: string
  /** D122: the repo's build and test commands (workflow.reviewerRunsCode). */
  readonly commands?: OfficeRepoCommands
  /** D122: true when the reviewer may run code; otherwise it reviews the diff file only. */
  readonly runsCode?: boolean
}

/** D122: the commands a reviewer runs in the worktree, in the order they matter. */
function reviewerCommands(commands: OfficeRepoCommands | undefined): readonly string[] {
  if (commands === undefined) return []
  return [commands.build, commands.test]
    .map((command) => command.trim())
    .filter((command) => command.length > 0)
}

/** D120: the message typed into the reviewer's session when the app asks it to review a diff. */
export function reviewBrief(input: ReviewBriefInput): string {
  const lines: string[] = [`[Office] Review task ${input.task.id}: ${input.task.title}`, '']
  const worktree = input.worktreePath?.trim() ?? ''
  // D122: running code is only possible inside a worktree; otherwise the diff file is the whole review.
  const runsCode = input.runsCode === true && worktree.length > 0
  lines.push(
    runsCode
      ? `Read the diff at ${input.diffPath.trim()}, then work in ${worktree}: cd there, read the whole repo as needed and run the build and test commands given.`
      : `Read the diff at ${input.diffPath.trim()} and review only the diff file.`
  )
  lines.push(`Read the task and its notes with office_get_task ${input.task.id}.`)
  // D121: the person's own words for this review step, when the flow names a note.
  const stepNote = input.stepNote?.trim() ?? ''
  if (stepNote.length > 0) lines.push(`The person asked this review to check: ${stepNote}`)
  // D122: the reviewer runs the repo's own commands in the worktree, so it checks more than the diff.
  if (runsCode) {
    const commands = reviewerCommands(input.commands)
    if (commands.length > 0) {
      lines.push('', 'Run these commands in that folder and read the output:')
      for (const command of commands) lines.push(`- ${command}`)
    } else {
      lines.push('', 'The repo has no build or test command set; say what you could not run.')
    }
  }
  const criteria = acceptanceBullets(input.acceptance)
  if (criteria.length > 0) lines.push('', 'Acceptance criteria to check:', criteria)
  const summary = input.testSummary?.trim() ?? ''
  if (summary.length > 0) lines.push('', 'Tester summary:', summary)
  const attempt = input.attempt ?? 0
  if (attempt > 0) lines.push('', `This is attempt ${attempt}.`)
  lines.push(
    '',
    'Check the diff against the task and its criteria, then call office_review_report:',
    `- task_id: ${input.task.id}`,
    "- verdict: 'approve' or 'changes'",
    '- summary: what you checked and what you found',
    "- files: [{ path, verdict: 'ok' | 'change', note }] for the files you examined",
    '- findings: [{ path, severity, note }] for each problem, severity one of:',
    '  - blocking: must be fixed before landing (a bug, a broken test, a security hole, a missing acceptance criterion).',
    '  - should: worth fixing, but the work can still land.',
    '  - minor: style and nits.',
    'Only blocking findings send the work back to the developer; should and minor findings do not change the verdict.',
    'Report only what you are confident about: precision over volume.',
    'Never edit code; the developer makes every change.'
  )
  return lines.join('\n')
}

/** D120: which role found the problem that goes back to the developer. */
export type BackToDeveloperSource = 'test' | 'review' | 'ci'

export interface BackToDeveloperInput {
  readonly taskId: string
  readonly title: string
  readonly reason: string
  readonly source: BackToDeveloperSource
  /** D120: the dispatch number the developer must name in office_report. */
  readonly attempt: number
}

const BACK_SOURCE_LABEL: Readonly<Record<BackToDeveloperSource, string>> = {
  test: 'Tester',
  review: 'Reviewer',
  ci: 'CI'
}

/** D120: the failure the app types into the developer's session (test, review or CI), with the same attempt. */
export function backToDeveloperBrief(input: BackToDeveloperInput): string {
  const attempt = input.attempt
  return [
    `[Office] ${BACK_SOURCE_LABEL[input.source]} found problems on ${input.taskId} (attempt ${attempt}): ${input.reason.trim()}. Fix them in your folder, then office_report done with attempt ${attempt}.`,
    `Task: ${input.title.trim()}`
  ].join('\n')
}

/** D120: one finished sub-task on the report request. */
export interface AskReportChild {
  readonly id: string
  readonly title: string
  readonly status: string
  readonly testVerdict?: string
  readonly reviewVerdict?: string
}

export interface AskReportInput {
  readonly task: { readonly id: string; readonly title: string }
  readonly children: readonly AskReportChild[]
}

/** D120: the Tech Lead is woken for the last step only: every sub-task is finished, write the report and close. */
export function askReportBrief(input: AskReportInput): string {
  const lines: string[] = [`[Office] Every sub-task of ${input.task.id}: ${input.task.title} is finished.`]
  if (input.children.length > 0) {
    lines.push('', 'Sub-tasks:')
    for (const child of input.children) {
      const verdicts = [
        child.testVerdict === undefined ? '' : `test ${child.testVerdict}`,
        child.reviewVerdict === undefined ? '' : `review ${child.reviewVerdict}`
      ].filter((part) => part.length > 0)
      const suffix = verdicts.length > 0 ? `; ${verdicts.join(', ')}` : ''
      lines.push(`- ${child.id}: ${child.title} (${child.status}${suffix})`)
    }
  }
  lines.push(
    '',
    'Write the completion report and close the task with office_set_task_status done: the report (summary, what changed, branches/worktrees and files, tests, follow-ups) and the lessons from the work.'
  )
  return lines.join('\n')
}

export interface JiraPostInput {
  readonly ticketId: string
  /** D120: the person's Jira guide, quoted so the Tester follows their exact steps. */
  readonly guide: string
}

/** D120: after the person said yes, the Tester posts the QA comment following their own Jira guide. */
export function jiraPostBrief(input: JiraPostInput): string {
  const guide = input.guide
    .trim()
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join('\n')
  return [
    `[Office] The person said yes: post the QA comment on ${input.ticketId.trim()}.`,
    '',
    "Follow the person's Jira guide exactly:",
    guide.length > 0 ? guide : '> (no guide was written)',
    '',
    'Then call office_report done with the comment you posted (or why it could not be posted).'
  ].join('\n')
}

export interface AssignmentBriefTask {
  readonly id: string
  readonly title: string
  readonly description: string
  /** D120: the criteria this sub-task covers (an OfficeTask already carries it). */
  readonly acceptance?: readonly string[]
  /** D120: the dispatch number (an OfficeTask already carries it). */
  readonly attempt?: number
}

export interface AssignmentBriefInput {
  readonly task: AssignmentBriefTask
  readonly instructions?: string
  /** D120: overrides the task's criteria when the caller splits them per sub-task. */
  readonly acceptance?: readonly string[]
  /** D120: overrides the task's attempt when the caller dispatches again. */
  readonly attempt?: number
}

/** D120: the object form of assignmentBrief, told apart from a plain task by its `task` field. */
function isNestedAssignment(value: AssignmentBriefInput | AssignmentBriefTask): value is AssignmentBriefInput {
  return 'task' in value
}

/**
 * D120: the developer's assignment, with the criteria it must meet and the attempt its reports must name.
 *
 * Two call shapes so the existing `assignmentPrompt(task, instructions)` call site can switch over unchanged:
 * `assignmentBrief(task, instructions)` reads the task's own acceptance/attempt, and the object form lets a caller
 * override them when work is split or dispatched again.
 */
export function assignmentBrief(input: AssignmentBriefInput): string
export function assignmentBrief(task: AssignmentBriefTask, instructions?: string): string
export function assignmentBrief(input: AssignmentBriefInput | AssignmentBriefTask, instructions?: string): string {
  const task = isNestedAssignment(input) ? input.task : input
  const acceptance = isNestedAssignment(input) ? input.acceptance ?? input.task.acceptance : input.acceptance
  const attempt = isNestedAssignment(input) ? input.attempt ?? input.task.attempt : input.attempt
  const text = isNestedAssignment(input) ? input.instructions : instructions
  const lines: string[] = [`[Office] Task ${task.id}: ${task.title}`, '', task.description.trim()]
  const criteria = acceptanceBullets(acceptance)
  if (criteria.length > 0) lines.push('', 'Acceptance criteria:', criteria)
  const extra = text?.trim() ?? ''
  if (extra.length > 0) lines.push('', 'Instructions:', extra)
  const number = attempt ?? 0
  if (number > 0) lines.push('', `This is attempt ${number}; pass attempt ${number} to office_report.`)
  lines.push(
    '',
    'Report progress and the result with office_report; ask the Tech Lead with office_ask when blocked, never the user.',
    // D105: a pause is the person's call, so the developer must not spend more without it.
    'If the office pauses this task (budget, usage limit or an app restart), stop and wait for the person.'
  )
  return lines.join('\n')
}

/**
 * D122: the developer is told that the base branch moved, so its work merges cleanly before landing. Kept short: it
 * arrives while the developer is working.
 */
export function syncBaseBrief(
  task: { readonly id: string; readonly title: string },
  base: string,
  landedTitle: string
): string {
  const branch = base.trim()
  return [
    `[Office] ${landedTitle.trim()} was merged into ${branch}.`,
    `Task ${task.id}: ${task.title}`,
    `Merge ${branch} into your branch now (git merge ${branch}), resolve conflicts keeping both changes' intent, run the tests, then report done with office_report.`
  ].join('\n')
}

/** D122: what the Question hub asks before a risky task lands, and the reasons behind it. */
export interface RiskApprovalText {
  readonly text: string
  readonly context: string
}

/** D122: the person's go/no-go for a risky landing, raised as a Question-hub confirm. */
export function riskApprovalText(
  task: { readonly id: string; readonly title: string },
  risk: OfficeTaskRisk
): RiskApprovalText {
  const reasons = risk.reasons.map((reason) => reason.trim()).filter((reason) => reason.length > 0)
  const context = [
    `[risk approval] ${task.id}: ${task.title}`,
    reasons.length > 0 ? 'It looks risky because:' : 'It looks risky, but no reason was recorded.',
    ...reasons.map((reason) => `- ${reason}`)
  ].join('\n')
  return { text: `Land "${task.title}"? It looks risky.`, context }
}
