// Office mode (D102, D103, D106): checks the task prompt handed to the Tech Lead. It must identify the task, carry the
// person's words and follow the configured workflow (which advisers exist, the always-consult list, the repos, the
// Tester gate, the reviewer) with the Office tools the Tech Lead is expected to call, or a real session would invent
// its own flow. D106: the text is the person's template, filled with those values.
import { describe, expect, it } from 'vitest'
import {
  askReportBrief,
  assignmentBrief,
  backToDeveloperBrief,
  buildPmTaskPrompt,
  buildTechLeadTaskPrompt,
  jiraPostBrief,
  reviewBrief,
  riskApprovalText,
  syncBaseBrief,
  testerBrief,
  type OfficeTaskPromptContext
} from './officeTaskPrompt'

const TASK = { id: 't-42', title: 'Add dark mode', description: 'Follow the operating system theme in the whole app.' }

const REPO = { id: 'repo-7', name: 'SessionDeck', path: 'C:\\code\\session-deck' }

/** What the standard workflow yields: every adviser available, nobody automatic, the Tester on but its gate off. */
function context(overrides: Partial<OfficeTaskPromptContext> = {}): OfficeTaskPromptContext {
  return {
    advisers: [
      {
        role: 'ba',
        title: 'Business Analyst',
        summary: 'Turns the task into clear requirements and acceptance criteria.',
        keywords: ['requirement', 'acceptance', 'scope']
      },
      {
        role: 'sa',
        title: 'Solution Architect',
        summary: 'Owns architecture, infrastructure and the non-functional needs.',
        keywords: ['deploy', 'docker']
      },
      {
        role: 'tester',
        title: 'Tester',
        summary: 'Owns quality: test scenarios, running the tests and the verdict.',
        keywords: ['test', 'qa', 'regression']
      }
    ],
    alwaysConsult: [],
    testBeforeDone: false,
    testerActive: true,
    repos: [],
    lessons: [],
    approvePlan: false,
    workflowPrompt: '',
    ...overrides
  }
}

/** The tools the prompt must mention: asking advisers, splitting, staffing, asking the person, closing. */
const REQUIRED_TOOLS = [
  'office_ask',
  'office_get_task',
  'office_create_task',
  'office_assign_developer',
  'office_raise_question',
  'office_set_task_status'
] as const

describe('buildTechLeadTaskPrompt', () => {
  it('starts with the office header and carries the id, title and description whole', () => {
    const prompt = buildTechLeadTaskPrompt(TASK, context())
    expect(prompt.startsWith(`[Office] New task from the user (id ${TASK.id}): ${TASK.title}`)).toBe(true)
    expect(prompt).toContain(TASK.description)
  })

  it('renders the built-in flow exactly as before for a typical task', () => {
    const prompt = buildTechLeadTaskPrompt(
      TASK,
      context({ repos: [REPO], lessons: ['2026-11-01 [shop] Run npm test first.'] })
    )
    expect(prompt).toBe(`[Office] New task from the user (id t-42): Add dark mode

Follow the operating system theme in the whole app.

Repository: SessionDeck at C:\\code\\session-deck (id repo-7); staff it with office_assign_developer repo_id so each developer gets its own worktree.

Project memory (lessons from earlier tasks):
- 2026-11-01 [shop] Run npm test first.

You own this task and the team. Steps:
1. Read the task text with office_get_task t-42 and decide which advisers it needs:
   Business Analyst (ba): Turns the task into clear requirements and acceptance criteria. [hints: requirement, acceptance, scope]
   Solution Architect (sa): Owns architecture, infrastructure and the non-functional needs. [hints: deploy, docker]
   Tester (tester): Owns quality: test scenarios, running the tests and the verdict. [hints: test, qa, regression]
   Consult only those; a small, clear task may need none. Pass task_id to office_ask so the person sees who was consulted.
2. Write the solution, then split it into small developer tasks with office_create_task, parent_id t-42; staff each sub-task with office_assign_developer (create + assign in one call). Declare each sub-task's files with scope (paths or globs) so overlapping work runs one after another.
3. When a sub-task needs another one finished first, pass depends_on in office_create_task.
4. If no role can answer a question, raise ALL the task's questions at once with office_raise_question (single, multi, confirm or text, with options and a recommendation). The task is then on hold: do not work on it until the office says the answers are in.
5. When a developer reports done, call office_request_test so the Tester runs the work. Send any failure back to the developer.
6. The app moves the work along: after a developer reports done it sends the task to the Tester and the reviewer, sends failures back to the developer and closes passing sub-tasks. You are asked only to write the final report. An office_ask may answer within 60 s; if the adviser is slower, carry on and the answer is typed into your session later as "[Office] Answer from <Title> ...".
7. When you close this task, pass lessons (durable commands, conventions, gotchas) in office_set_task_status.
8. Close this task with office_set_task_status done and a report: summary, what changed, branches/worktrees and files, tests, follow-ups.

A task can be paused by the person (restart, quota, budget); stop when the office says so.`)
  })

  it('names every tool the Tech Lead has to use', () => {
    const prompt = buildTechLeadTaskPrompt(TASK, context())
    for (const tool of REQUIRED_TOOLS) expect(prompt).toContain(tool)
  })

  it('lists every adviser with its title, role, summary and keyword hints, and lets the Tech Lead choose', () => {
    const prompt = buildTechLeadTaskPrompt(TASK, context())
    expect(prompt).toContain(
      'Business Analyst (ba): Turns the task into clear requirements and acceptance criteria. [hints: requirement, acceptance, scope]'
    )
    expect(prompt).toContain('Solution Architect (sa): Owns architecture, infrastructure and the non-functional needs.')
    expect(prompt).toContain('Tester (tester): Owns quality: test scenarios, running the tests and the verdict.')
    expect(prompt).toContain('Consult only those; a small, clear task may need none.')
    expect(prompt).toContain('Pass task_id to office_ask')
  })

  it('leaves the choice to the Tech Lead when no adviser is active', () => {
    const prompt = buildTechLeadTaskPrompt(TASK, context({ advisers: [], testerActive: false }))
    expect(prompt).toContain('No other adviser is active; write the requirements and the solution yourself.')
    expect(prompt).not.toContain('Consult only those')
  })

  it('always consults the configured list first, in order, and stays quiet when it is empty', () => {
    const always = buildTechLeadTaskPrompt(
      TASK,
      context({
        alwaysConsult: [
          { role: 'ba', title: 'Business Analyst' },
          { role: 'tester', title: 'Tester' }
        ]
      })
    )
    const line = always.split('\n').find((item) => item.includes('Always consult first')) ?? ''
    expect(line).toContain('Business Analyst (ba)')
    expect(line.indexOf('Business Analyst')).toBeLessThan(line.indexOf('Tester'))
    expect(line).toContain(TASK.id)
    expect(line).toContain('office_ask')

    expect(buildTechLeadTaskPrompt(TASK, context()).split('\n').some((item) => item.includes('Always consult'))).toBe(
      false
    )
  })

  it('names the repo and asks for repo_id, or says developers work in the Office folder', () => {
    const withRepo = buildTechLeadTaskPrompt(TASK, context({ repos: [REPO] }))
    expect(withRepo).toContain('Repository: SessionDeck at C:\\code\\session-deck (id repo-7)')
    expect(withRepo).toContain('office_assign_developer repo_id')

    const withoutRepo = buildTechLeadTaskPrompt(TASK, context())
    expect(withoutRepo).toContain('No repository is set: developers work in the Office folder.')
    expect(withoutRepo).not.toContain('repo_id')
  })

  it('lists every repo of a task that spans several and asks for one developer per repository', () => {
    const prompt = buildTechLeadTaskPrompt(
      TASK,
      context({
        repos: [REPO, { id: 'repo-8', name: 'Shop', path: 'C:\\code\\shop' }]
      })
    )
    expect(prompt).toContain(
      'Repositories (this task spans them): SessionDeck at C:\\code\\session-deck (id repo-7); Shop at C:\\code\\shop (id repo-8)'
    )
    expect(prompt).toContain('Staff one developer per repository with office_assign_developer repo_id')
    expect(prompt).toContain('split the work so each sub-task stays in one repository')
    expect(prompt).not.toContain('Repository: SessionDeck')
  })

  it("renders the person's own template and fills the placeholders it uses", () => {
    const prompt = buildTechLeadTaskPrompt(
      TASK,
      context({
        workflowPrompt:
          'My flow for {{TASK_TITLE}} ({{TASK_ID}}).\nAdvisers:\n{{ADVISERS}}\nAlways: {{ALWAYS_CONSULT}}.\nReviewer: {{REVIEWER}}.\nGate: {{TEST_GATE}}\n{{STEPS}}',
        alwaysConsult: [{ role: 'ba', title: 'Business Analyst' }],
        reviewer: { role: 'sa', title: 'Solution Architect' },
        testBeforeDone: true
      })
    )
    expect(prompt.startsWith('My flow for Add dark mode (t-42).')).toBe(true)
    expect(prompt).toContain('Business Analyst (ba): Turns the task into clear requirements')
    expect(prompt).toContain('Always: Business Analyst (ba).')
    expect(prompt).toContain('Reviewer: Solution Architect.')
    expect(prompt).toContain('Gate: A passing Tester verdict is required before done.')
    expect(prompt).toContain('1. Read the task text with office_get_task')
    expect(prompt).not.toContain('New task from the user')
    expect(prompt).not.toContain('You own this task and the team')
  })

  it('leaves the optional placeholders empty when the workflow has none of them', () => {
    const prompt = buildTechLeadTaskPrompt(
      TASK,
      context({ workflowPrompt: 'Always: [{{ALWAYS_CONSULT}}] Reviewer: [{{REVIEWER}}] Gate: [{{TEST_GATE}}]' })
    )
    expect(prompt).toBe(`Always: [] Reviewer: [] Gate: []\n\n(Task id: ${TASK.id})`)
  })

  it('appends the task id when the template dropped {{TASK_ID}}, because every tool needs it', () => {
    const prompt = buildTechLeadTaskPrompt(TASK, context({ workflowPrompt: 'Do {{TASK_TITLE}} only.' }))
    expect(prompt).toBe(`Do ${TASK.title} only.\n\n(Task id: ${TASK.id})`)

    const withId = buildTechLeadTaskPrompt(TASK, context({ workflowPrompt: 'Task {{TASK_ID}}: {{TASK_TITLE}}.' }))
    expect(withId).toBe(`Task ${TASK.id}: ${TASK.title}.`)
  })

  it('leaves an unknown placeholder in place and uses the built-in flow for a whitespace prompt', () => {
    expect(buildTechLeadTaskPrompt(TASK, context({ workflowPrompt: '{{TASK_ID}} {{TYPO}}' }))).toBe(
      `${TASK.id} {{TYPO}}`
    )
    expect(buildTechLeadTaskPrompt(TASK, context({ workflowPrompt: ' \n\t ' }))).toBe(
      buildTechLeadTaskPrompt(TASK, context())
    )
  })

  it('keeps the task id as the parent of the developer tasks', () => {
    const prompt = buildTechLeadTaskPrompt(TASK, context())
    const splitStep = prompt.split('\n').find((line) => line.includes('office_create_task'))
    expect(splitStep).toBeDefined()
    expect(splitStep).toContain(TASK.id)
    expect(splitStep).toContain('parent_id')
  })

  it('asks for all questions at once and leaves the task on hold until the answers are in', () => {
    const prompt = buildTechLeadTaskPrompt(TASK, context())
    const questionStep = prompt.split('\n').find((line) => line.includes('office_raise_question')) ?? ''
    expect(questionStep).toContain('ALL')
    expect(questionStep).toContain('single, multi, confirm or text')
    expect(questionStep).toContain('on hold')
  })

  it('sends done work to the Tester, and calls the verdict required when the test gate is on', () => {
    const openGate = buildTechLeadTaskPrompt(TASK, context())
    const openStep = openGate.split('\n').find((line) => line.includes('office_request_test')) ?? ''
    expect(openStep).toContain('developer reports done')
    expect(openStep).toContain('Send any failure back to the developer')
    expect(openStep).not.toContain('required before done')

    const gated = buildTechLeadTaskPrompt(TASK, context({ testBeforeDone: true }))
    const gatedStep = gated.split('\n').find((line) => line.includes('office_request_test')) ?? ''
    expect(gatedStep).toContain('required before done')

    const noTester = buildTechLeadTaskPrompt(TASK, context({ testerActive: false }))
    expect(noTester).not.toContain('office_request_test')
  })

  it('adds the reviewer step only when the workflow names one', () => {
    const plain = buildTechLeadTaskPrompt(TASK, context())
    expect(plain).not.toContain('review the result')

    const reviewed = buildTechLeadTaskPrompt(
      TASK,
      context({ reviewer: { role: 'sa', title: 'Solution Architect' } })
    )
    const reviewStep = reviewed.split('\n').find((line) => line.includes('review the result')) ?? ''
    expect(reviewStep).toContain('Solution Architect')
    expect(reviewStep).toContain('Reviewed by sa:')
  })

  it('closes the user task with a report of what changed, the branches and the tests', () => {
    const prompt = buildTechLeadTaskPrompt(TASK, context())
    const closeStep = prompt.split('\n').find((line) => line.includes('office_set_task_status done')) ?? ''
    expect(closeStep).toContain('report')
    expect(closeStep).toContain('branches/worktrees')
    expect(closeStep).toContain('tests')
    expect(closeStep).toContain('follow-ups')
  })

  it('carries the newest lessons of the project memory as a section before the steps', () => {
    const prompt = buildTechLeadTaskPrompt(
      TASK,
      context({ lessons: ['2026-11-01 [shop] Run npm test first.', '2026-11-02 [general] Keep commits small.'] })
    )
    expect(prompt).toContain('Project memory (lessons from earlier tasks):')
    expect(prompt).toContain('- 2026-11-01 [shop] Run npm test first.')
    expect(prompt).toContain('- 2026-11-02 [general] Keep commits small.')
    // The context comes before the steps, oldest lesson first (newest last).
    expect(prompt.indexOf('Run npm test first')).toBeLessThan(prompt.indexOf('You own this task and the team'))
    expect(prompt.indexOf('Run npm test first')).toBeLessThan(prompt.indexOf('Keep commits small'))

    const withoutLessons = buildTechLeadTaskPrompt(TASK, context())
    expect(withoutLessons).not.toContain('Project memory')
  })

  it('asks for plan approval before any developer starts, only when the workflow is on', () => {
    const waiting = buildTechLeadTaskPrompt(TASK, context({ approvePlan: true }))
    const planStep = waiting.split('\n').find((line) => line.includes('office_submit_plan')) ?? ''
    expect(planStep).toContain('Before you create or assign any developer')
    expect(planStep).toContain("wait for the person's decision")
    // The plan step comes before the split/assign step it gates.
    expect(waiting.indexOf('office_submit_plan')).toBeLessThan(waiting.indexOf('Write the solution'))

    expect(buildTechLeadTaskPrompt(TASK, context()).split('\n').some((line) => line.includes('office_submit_plan'))).toBe(
      false
    )
  })

  it('uses the testing-only workflow when intent is test', () => {
    const prompt = buildTechLeadTaskPrompt(TASK, context({ intent: 'test', testBeforeDone: true }))
    expect(prompt).toContain('testing-only path')
    expect(prompt).toContain('office_request_test immediately')
    expect(prompt).toContain('do not ask BA/SA/DBA')
    expect(prompt).not.toContain('Read the task and decide which advisers it needs')
  })

  it('tells the Tech Lead about depends_on and the lessons to pass when closing', () => {
    const prompt = buildTechLeadTaskPrompt(TASK, context())
    const dependsLine = prompt.split('\n').find((line) => line.includes('depends_on')) ?? ''
    expect(dependsLine).toContain('office_create_task')
    expect(dependsLine).toContain('needs another one finished first')

    const lessonsLine = prompt.split('\n').find((line) => line.includes('pass lessons')) ?? ''
    expect(lessonsLine).toContain('office_set_task_status')
    expect(lessonsLine).toContain('durable commands, conventions, gotchas')
  })

  it('stays under the D119 brief-file threshold for a normal task with the full workflow and lessons', () => {
    const prompt = buildTechLeadTaskPrompt(
      TASK,
      context({
        alwaysConsult: [{ role: 'ba', title: 'Business Analyst' }],
        testBeforeDone: true,
        repos: [REPO],
        reviewer: { role: 'sa', title: 'Solution Architect' },
        approvePlan: true,
        lessons: ['2026-11-01 [SessionDeck] Run npx vitest run src/main/office before every commit.']
      })
    )
    expect(prompt.length).toBeLessThan(3500)
  })

  it('D120: lists the acceptance criteria and asks for them on every sub-task', () => {
    const prompt = buildTechLeadTaskPrompt(
      TASK,
      context({ acceptance: ['Dark mode follows the operating system theme.', 'The choice survives a restart.'] })
    )
    expect(prompt).toContain('office_create_task acceptance')
    expect(prompt).toContain('- Dark mode follows the operating system theme.')
    expect(prompt).toContain('- The choice survives a restart.')
  })

  it('D120: adds the precomputed similar-work section', () => {
    const prompt = buildTechLeadTaskPrompt(
      TASK,
      context({ similar: '- t-7 (2026-11-20): the theme switch lives in Settings.' })
    )
    expect(prompt).toContain('Similar work from earlier tasks:')
    expect(prompt).toContain('- t-7 (2026-11-20): the theme switch lives in Settings.')
  })

  it('D121: states the person flow, the advise order and what the app runs itself', () => {
    const prompt = buildTechLeadTaskPrompt(
      TASK,
      context({ flowText: 'BA advises → Developer builds → Tester tests → SA reviews → Open a PR → Report' })
    )
    expect(prompt).toContain(
      "The person's flow for this task: BA advises → Developer builds → Tester tests → SA reviews → Open a PR → Report."
    )
    expect(prompt).toContain("Consult the advisers of its 'advises' steps in that order (office_ask with task_id)")
    expect(prompt).toContain('the app runs the steps after development')
    expect(prompt).toContain('by itself')
    // Absent: the built-in flow text is unchanged.
    expect(buildTechLeadTaskPrompt(TASK, context())).not.toContain("person's flow for this task")
  })

  it('D120: says the app moves the work along, unless autoFlow is off', () => {
    const flowing = buildTechLeadTaskPrompt(TASK, context())
    expect(flowing).toContain('The app moves the work along: after a developer reports done')
    expect(flowing).toContain('You are asked only to write the final report.')
    expect(flowing).toContain('the answer is typed into your session later')

    const manual = buildTechLeadTaskPrompt(TASK, context({ autoFlow: false }))
    expect(manual).not.toContain('The app moves the work along')
  })

  it('D120: names the developer cap and its queue', () => {
    const capped = buildTechLeadTaskPrompt(TASK, context({ maxParallelDevelopers: 3 }))
    expect(capped).toContain('office_assign_developer queues work when all 3 slots are busy')
    expect(buildTechLeadTaskPrompt(TASK, context())).not.toContain('queues work when all')
  })

  it('D122: size S skips the advisers and asks for one short developer task', () => {
    const prompt = buildTechLeadTaskPrompt(
      TASK,
      context({ size: 'S', alwaysConsult: [{ role: 'ba', title: 'Business Analyst' }] })
    )
    expect(prompt).toContain('This is a small task (S): do not consult the advisers')
    expect(prompt).not.toContain('decide which advisers it needs')
    expect(prompt).not.toContain('Business Analyst (ba): Turns the task')
    expect(prompt).not.toContain('Always consult first')
    expect(prompt).toContain('create one developer task with office_create_task')
    expect(prompt).not.toContain('split it into small developer tasks')
  })

  it('D122: size L consults every active adviser before planning', () => {
    const prompt = buildTechLeadTaskPrompt(TASK, context({ size: 'L' }))
    expect(prompt).toContain('This is a large task (L): consult every active adviser above with office_ask before you plan.')
    expect(prompt).toContain('Solution Architect (sa):')
    expect(buildTechLeadTaskPrompt(TASK, context())).not.toContain('This is a large task (L)')
  })

  it('D122: asks for every sub-task scope so overlapping work runs one after another', () => {
    const prompt = buildTechLeadTaskPrompt(TASK, context())
    expect(prompt).toContain("Declare each sub-task's files with scope (paths or globs)")
    expect(prompt).toContain('so overlapping work runs one after another')
  })
})

describe('D120 brief builders', () => {
  it('testerBrief numbers the criteria, names the commands and the attempt, and keeps testRef and the folder', () => {
    const brief = testerBrief({
      task: {
        id: 't-42',
        title: 'Add dark mode',
        description: 'Follow the operating system theme.',
        ticketId: 'SD-9',
        testRef: 'feature/dark',
        acceptance: ['Follows the OS theme.', 'Survives a restart.']
      },
      folder: 'C:\\work\\dark',
      testCommand: 'npm test',
      buildCommand: 'npm run build',
      attempt: 2
    })
    expect(brief).toContain('0. Follows the OS theme.')
    expect(brief).toContain('1. Survives a restart.')
    expect(brief).toContain('office_test_report')
    expect(brief).toContain('criteria')
    expect(brief).toContain('commands')
    expect(brief).toContain('A pass needs every criterion passing')
    // D122: a pass rests on the last lines each command printed, not only its exit code.
    expect(brief).toContain('[{ command, exitCode, output }]')
    expect(brief).toContain('at most 2000 characters of output each')
    expect(brief).toContain('No output means no PASS')
    expect(brief).toContain('Run: npm test')
    expect(brief).toContain('Run: npm run build')
    expect(brief).toContain('This is attempt 2; pass attempt 2 to office_report.')
    expect(brief).toContain('Check out feature/dark')
    expect(brief).toContain("developer's folder: C:\\work\\dark")
    expect(brief).toContain('office_get_task t-42')
  })

  it('reviewBrief points the reviewer at the diff and office_review_report, and forbids edits', () => {
    const brief = reviewBrief({
      task: { id: 't-42', title: 'Add dark mode' },
      acceptance: ['Follows the OS theme.'],
      diffPath: 'C:\\office\\diffs\\t-42-2.diff',
      testSummary: 'All tests passed.',
      attempt: 2
    })
    expect(brief).toContain('Read the diff at C:\\office\\diffs\\t-42-2.diff')
    expect(brief).toContain('office_get_task t-42')
    expect(brief).toContain('- Follows the OS theme.')
    expect(brief).toContain('All tests passed.')
    expect(brief).toContain('This is attempt 2.')
    expect(brief).toContain('office_review_report')
    expect(brief).toContain("verdict: 'approve' or 'changes'")
    expect(brief).toContain("verdict: 'ok' | 'change'")
    expect(brief).toContain('Never edit code')
    // D122: findings carry a severity, and only a blocking one holds the work back.
    expect(brief).toContain('blocking: must be fixed before landing')
    expect(brief).toContain('a bug, a broken test, a security hole, a missing acceptance criterion')
    expect(brief).toContain('should: worth fixing')
    expect(brief).toContain('minor: style and nits')
    expect(brief).toContain('Only blocking findings send the work back')
    expect(brief).toContain('precision over volume')
    expect(brief).toContain('review only the diff file')
    expect(brief).not.toContain('cd there')
  })

  it('D122: reviewBrief sends the reviewer into the worktree and its commands when it may run code', () => {
    const brief = reviewBrief({
      task: { id: 't-42', title: 'Add dark mode' },
      diffPath: 'C:\\office\\diffs\\t-42.diff',
      worktreePath: 'C:\\work\\dark',
      runsCode: true,
      commands: { test: 'npm test', build: 'npm run build', setup: 'npm ci', copyFiles: [] }
    })
    expect(brief).toContain('cd there')
    expect(brief).toContain('C:\\work\\dark')
    expect(brief).toContain('read the whole repo as needed')
    expect(brief).toContain('Run these commands in that folder')
    expect(brief).toContain('- npm run build')
    expect(brief).toContain('- npm test')
    expect(brief).not.toContain('review only the diff file')

    // Without a worktree there is nothing to run in, so the diff file stays the review.
    const noWorktree = reviewBrief({
      task: { id: 't-42', title: 'Add dark mode' },
      diffPath: 'C:\\office\\diffs\\t-42.diff',
      runsCode: true
    })
    expect(noWorktree).toContain('review only the diff file')
    expect(noWorktree).not.toContain('cd there')
  })

  it('D121: reviewBrief carries the note the person attached to the review step', () => {
    const brief = reviewBrief({
      task: { id: 't-42', title: 'Add dark mode' },
      diffPath: 'C:\\office\\diffs\\t-42.diff',
      stepNote: 'Check the API shape'
    })
    expect(brief).toContain('The person asked this review to check: Check the API shape')
    expect(
      reviewBrief({ task: { id: 't-42', title: 'Add dark mode' }, diffPath: 'd.diff' })
    ).not.toContain('asked this review to check')
  })

  it('backToDeveloperBrief names the source, the reason and the same attempt', () => {
    const brief = backToDeveloperBrief({
      taskId: 't-42',
      title: 'Add dark mode',
      reason: 'The restart case fails',
      source: 'test',
      attempt: 3
    })
    expect(brief).toContain(
      '[Office] Tester found problems on t-42 (attempt 3): The restart case fails. Fix them in your folder, then office_report done with attempt 3.'
    )
    expect(
      backToDeveloperBrief({ taskId: 't-42', title: 'X', reason: 'R', source: 'review', attempt: 4 })
    ).toContain('[Office] Reviewer found problems on t-42')
    expect(
      backToDeveloperBrief({ taskId: 't-42', title: 'X', reason: 'R', source: 'ci', attempt: 5 })
    ).toContain('[Office] CI found problems on t-42')
  })

  it('askReportBrief asks the Tech Lead for the final report and lessons', () => {
    const brief = askReportBrief({
      task: { id: 't-42', title: 'Add dark mode' },
      children: [
        { id: 't-43', title: 'Theme switch', status: 'done', testVerdict: 'pass', reviewVerdict: 'approve' },
        { id: 't-44', title: 'Persist choice', status: 'done' }
      ]
    })
    expect(brief).toContain('Every sub-task of t-42: Add dark mode is finished.')
    expect(brief).toContain('- t-43: Theme switch (done; test pass, review approve)')
    expect(brief).toContain('- t-44: Persist choice (done)')
    expect(brief).toContain('office_set_task_status done')
    expect(brief).toContain('report')
    expect(brief).toContain('lessons')
  })

  it('jiraPostBrief quotes the person guide and asks for a done report', () => {
    const brief = jiraPostBrief({ ticketId: 'SD-9', guide: 'jira comment --issue SD-9' })
    expect(brief).toContain('post the QA comment on SD-9')
    expect(brief).toContain("Follow the person's Jira guide exactly:")
    expect(brief).toContain('> jira comment --issue SD-9')
    expect(brief).toContain('office_report done')
  })

  it('assignmentBrief carries the criteria and tells the developer to report the attempt', () => {
    const brief = assignmentBrief({
      task: { id: 't-42', title: 'Add dark mode', description: 'Follow the OS theme.' },
      acceptance: ['Follows the OS theme.'],
      attempt: 2
    })
    expect(brief).toContain('[Office] Task t-42: Add dark mode')
    expect(brief).toContain('- Follows the OS theme.')
    expect(brief).toContain('This is attempt 2; pass attempt 2 to office_report.')
    expect(brief).toContain('office_report')

    // The flat form reads the task's own acceptance/attempt, so the existing assignment call site can switch over.
    const flat = assignmentBrief(
      {
        id: 't-43',
        title: 'Persist choice',
        description: 'Save the theme choice.',
        acceptance: ['The choice survives a restart.'],
        attempt: 4
      },
      'Use the settings store.'
    )
    expect(flat).toContain('- The choice survives a restart.')
    expect(flat).toContain('This is attempt 4; pass attempt 4 to office_report.')
    expect(flat).toContain('Use the settings store.')
  })

  it('D122: syncBaseBrief tells the developer to merge the moved base and report', () => {
    const brief = syncBaseBrief({ id: 't-42', title: 'Add dark mode' }, 'main', 'Theme switch')
    expect(brief).toContain('Theme switch was merged into main.')
    expect(brief).toContain('Task t-42: Add dark mode')
    expect(brief).toContain('git merge main')
    expect(brief).toContain("resolve conflicts keeping both changes' intent")
    expect(brief).toContain('run the tests')
    expect(brief).toContain('report done with office_report')
  })

  it('D122: riskApprovalText asks to land a risky task and lists the reasons', () => {
    const approval = riskApprovalText(
      { id: 't-42', title: 'Add dark mode' },
      { risky: true, reasons: ['touches db/migrations/001.sql', '612 lines changed'], at: 1 }
    )
    expect(approval.text).toBe('Land "Add dark mode"? It looks risky.')
    expect(approval.context.startsWith('[risk approval]')).toBe(true)
    expect(approval.context).toContain('t-42: Add dark mode')
    expect(approval.context).toContain('- touches db/migrations/001.sql')
    expect(approval.context).toContain('- 612 lines changed')

    const noReasons = riskApprovalText({ id: 't-43', title: 'X' }, { risky: true, reasons: [], at: 1 })
    expect(noReasons.context).toContain('no reason was recorded')
  })
})

describe('buildPmTaskPrompt', () => {
  it('includes repo, ticket and intent context for routing', () => {
    const prompt = buildPmTaskPrompt(
      { id: 't-77', title: 'Retest onboarding flow', description: 'Run regression test list.', ticketId: 'SHGHL-77' },
      context({ intent: 'test', repos: [REPO] })
    )
    expect(prompt).toContain('Repository: SessionDeck at C:\\code\\session-deck (id repo-7)')
    expect(prompt).toContain('Ticket id: SHGHL-77')
    expect(prompt).toContain('Intent: test')
  })

  it('uses strict one-owner handoff contract', () => {
    const prompt = buildPmTaskPrompt({ id: 't-1', title: 'X', description: 'Y' }, context())
    expect(prompt).toContain('PM handoff contract (strict):')
    expect(prompt).toContain('Call office_handoff once with:')
    expect(prompt).toContain('task_id=t-1')
    expect(prompt).toContain('role=<techlead|tester|ba|sa|dba|custom-...>')
    expect(prompt).toContain('Do not produce multi-role tours. One task starts with one owner.')
  })

  it('D122: sizes the task in the handoff, from one small change to cross-cutting work', () => {
    const prompt = buildPmTaskPrompt({ id: 't-1', title: 'X', description: 'Y' }, context())
    expect(prompt).toContain('size=<S|M|L>')
    expect(prompt).toContain('size=S for one small change in one place with no design questions')
    expect(prompt).toContain('size=M for normal work')
    expect(prompt).toContain('size=L when it is cross-cutting')
  })

  it('sends the whole PM description (D120: no clip) and keeps task id in the contract', () => {
    const prompt = buildPmTaskPrompt(
      { id: 't-9', title: 'Long task', description: 'x'.repeat(2000) },
      context()
    )
    expect(prompt).toContain('x'.repeat(2000))
    expect(prompt).not.toContain('[Description clipped for safe delivery.')
    expect(prompt).not.toContain('Ask Tech Lead for full details')
    expect(prompt).toContain('task_id=t-9')
    expect(prompt).toContain('CUT_OFF task_id=t-9')
  })

  it('does not ask PM to create developers (no such tool) and names office_get_task', () => {
    const prompt = buildPmTaskPrompt({ id: 't-1', title: 'X', description: 'Y' }, context({ repos: [REPO] }))
    expect(prompt).toContain('Repository: SessionDeck at C:\\code\\session-deck (id repo-7).')
    expect(prompt).not.toContain('create developers')
    expect(prompt).not.toContain('office_create_developer')
    expect(prompt).not.toContain('repo_id')
    expect(prompt).toContain('office_get_task t-1')
    // The routing rules stay.
    expect(prompt).toContain('hand off to tester')
    expect(prompt).toContain('hand off to techlead')
  })

  it('keeps the PM routing rules for several repos without the staffing instruction', () => {
    const prompt = buildPmTaskPrompt(
      { id: 't-1', title: 'X', description: 'Y' },
      context({ repos: [REPO, { id: 'repo-8', name: 'Shop', path: 'C:\\code\\shop' }] })
    )
    expect(prompt).toContain('Repositories (this task spans them): SessionDeck at C:\\code\\session-deck (id repo-7); Shop at C:\\code\\shop (id repo-8)')
    expect(prompt).not.toContain('office_assign_developer')
    expect(prompt).not.toContain('one developer per repository')
  })

  it('D121: names the person flow and asks the PM to route into it', () => {
    const prompt = buildPmTaskPrompt(
      { id: 't-1', title: 'X', description: 'Y' },
      context({ flowName: 'Bug fix', flowText: 'Developer builds → Tester tests → Report' })
    )
    expect(prompt).toContain(
      'This task follows the person\'s flow "Bug fix": Developer builds → Tester tests → Report. Route it so that flow can run.'
    )
    // Without a name the sentence still works; without a flow the brief is unchanged.
    expect(
      buildPmTaskPrompt({ id: 't-1', title: 'X', description: 'Y' }, context({ flowText: 'Tester tests' }))
    ).toContain("This task follows the person's flow: Tester tests.")
    expect(buildPmTaskPrompt({ id: 't-1', title: 'X', description: 'Y' }, context())).not.toContain("person's flow")
  })
})
