// Office mode (D102, D103, D106): checks the task prompt handed to the Tech Lead. It must identify the task, carry the
// person's words and follow the configured workflow (which advisers exist, the always-consult list, the repos, the
// Tester gate, the reviewer) with the Office tools the Tech Lead is expected to call, or a real session would invent
// its own flow. D106: the text is the person's template, filled with those values.
import { describe, expect, it } from 'vitest'
import {
  buildPmTaskPrompt,
  buildTechLeadTaskPrompt,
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
2. Write the solution, then split it into small developer tasks with office_create_task, parent_id t-42; staff each sub-task with office_assign_developer (create + assign in one call).
3. When a sub-task needs another one finished first, pass depends_on in office_create_task.
4. If no role can answer a question, raise ALL the task's questions at once with office_raise_question (single, multi, confirm or text, with options and a recommendation). The task is then on hold: do not work on it until the office says the answers are in.
5. When a developer reports done, call office_request_test so the Tester runs the work. Send any failure back to the developer.
6. When you close this task, pass lessons (durable commands, conventions, gotchas) in office_set_task_status.
7. Close this task with office_set_task_status done and a report: summary, what changed, branches/worktrees and files, tests, follow-ups.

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
    expect(prompt).not.toContain('[Office]')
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

  it('stays under 2400 characters for a normal task with the full workflow and lessons', () => {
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
    expect(prompt.length).toBeLessThan(2400)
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

  it('clips long PM descriptions to avoid delivery cutoffs and keeps task id in the contract', () => {
    const prompt = buildPmTaskPrompt(
      { id: 't-9', title: 'Long task', description: 'x'.repeat(2000) },
      context()
    )
    expect(prompt).toContain('[Description clipped for safe delivery.')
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
})
