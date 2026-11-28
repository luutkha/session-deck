// Office mode (D102, D103): checks the task prompt handed to the Tech Lead. It must identify the task, carry the
// person's words and follow the configured workflow (which advisers exist, the always-consult list, the repo, the
// Tester gate, the reviewer) with the Office tools the Tech Lead is expected to call, or a real session would invent
// its own flow.
import { describe, expect, it } from 'vitest'
import { buildTechLeadTaskPrompt, type OfficeTaskPromptContext } from './officeTaskPrompt'

const TASK = { id: 't-42', title: 'Add dark mode', description: 'Follow the operating system theme in the whole app.' }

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
    lessons: [],
    approvePlan: false,
    ...overrides
  }
}

/** The tools the prompt must mention: asking advisers, splitting, staffing, asking the person, closing. */
const REQUIRED_TOOLS = [
  'office_ask',
  'office_create_task',
  'office_create_developer',
  'office_assign',
  'office_raise_question',
  'office_set_task_status'
] as const

describe('buildTechLeadTaskPrompt', () => {
  it('starts with the office header and carries the id, title and description whole', () => {
    const prompt = buildTechLeadTaskPrompt(TASK, context())
    expect(prompt.startsWith(`[Office] New task from the user (id ${TASK.id}): ${TASK.title}`)).toBe(true)
    expect(prompt).toContain(TASK.description)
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
    const withRepo = buildTechLeadTaskPrompt(
      TASK,
      context({ repo: { id: 'repo-7', name: 'SessionDeck', path: 'C:\\code\\session-deck' } })
    )
    expect(withRepo).toContain('Repository: SessionDeck at C:\\code\\session-deck (id repo-7)')
    expect(withRepo).toContain('repo_id')

    const withoutRepo = buildTechLeadTaskPrompt(TASK, context())
    expect(withoutRepo).toContain('No repository is set: developers work in the Office folder.')
    expect(withoutRepo).not.toContain('repo_id')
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

  it('tells the Tech Lead about depends_on and the lessons to pass when closing', () => {
    const prompt = buildTechLeadTaskPrompt(TASK, context())
    const dependsLine = prompt.split('\n').find((line) => line.includes('depends_on')) ?? ''
    expect(dependsLine).toContain('office_create_task')
    expect(dependsLine).toContain('needs another one finished first')

    const lessonsLine = prompt.split('\n').find((line) => line.includes('pass lessons')) ?? ''
    expect(lessonsLine).toContain('office_set_task_status')
    expect(lessonsLine).toContain('durable commands, conventions, gotchas')
  })

  it('stays under 2300 characters for a normal task with the full workflow and lessons', () => {
    const prompt = buildTechLeadTaskPrompt(
      TASK,
      context({
        alwaysConsult: [{ role: 'ba', title: 'Business Analyst' }],
        testBeforeDone: true,
        repo: { id: 'repo-7', name: 'SessionDeck', path: 'C:\\code\\session-deck' },
        reviewer: { role: 'sa', title: 'Solution Architect' },
        approvePlan: true,
        lessons: ['2026-11-01 [SessionDeck] Run npx vitest run src/main/office before every commit.']
      })
    )
    expect(prompt.length).toBeLessThan(2300)
  })
})
