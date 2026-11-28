// Office mode (D102): checks the task prompt handed to the Tech Lead. It must identify the task, carry the person's
// words and follow the configured workflow (intake advisers, routing, repo, reviewer) with the Office tools the Tech
// Lead is expected to call, or a real session would invent its own flow.
import { describe, expect, it } from 'vitest'
import { buildTechLeadTaskPrompt, type OfficeTaskPromptContext } from './officeTaskPrompt'

const TASK = { id: 't-42', title: 'Add dark mode', description: 'Follow the operating system theme in the whole app.' }

/** What the shipped workflow yields: BA, SA and DBA in that order, the default topic routing, no reviewer or repo. */
function context(overrides: Partial<OfficeTaskPromptContext> = {}): OfficeTaskPromptContext {
  return {
    intake: [
      { role: 'ba', title: 'Business Analyst' },
      { role: 'sa', title: 'Solution Architect' },
      { role: 'dba', title: 'Database Administrator' }
    ],
    routing: [
      { title: 'Database Administrator', keywords: ['database', 'sql'] },
      { title: 'Solution Architect', keywords: ['deploy', 'docker'] }
    ],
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

  it('consults the intake advisers in the configured order with office_ask', () => {
    const prompt = buildTechLeadTaskPrompt(
      TASK,
      context({ intake: [{ role: 'custom-ux', title: 'UX Reviewer' }, { role: 'sa', title: 'Solution Architect' }] })
    )
    const ux = prompt.indexOf('Ask the UX Reviewer with office_ask')
    const sa = prompt.indexOf('Ask the Solution Architect with office_ask')
    expect(ux).toBeGreaterThan(-1)
    expect(sa).toBeGreaterThan(ux)
    expect(prompt).not.toContain('Business Analyst')
  })

  it('writes the requirements itself when no adviser review is configured', () => {
    const prompt = buildTechLeadTaskPrompt(TASK, context({ intake: [] }))
    expect(prompt).toContain('No adviser review is configured; write the requirements yourself.')
    expect(prompt).not.toContain('with office_ask to review the task')
  })

  it('routes questions with one line per adviser and its keywords', () => {
    const prompt = buildTechLeadTaskPrompt(
      TASK,
      context({ routing: [{ title: 'Database Administrator', keywords: ['database', 'sql', 'index'] }] })
    )
    expect(prompt).toContain('Database Administrator: database, sql, index')
    expect(prompt).not.toContain('Solution Architect: deploy')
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

  it('stays under 1500 characters for a normal task with the full workflow', () => {
    const prompt = buildTechLeadTaskPrompt(
      TASK,
      context({
        repo: { id: 'repo-7', name: 'SessionDeck', path: 'C:\\code\\session-deck' },
        reviewer: { role: 'sa', title: 'Solution Architect' }
      })
    )
    expect(prompt.length).toBeLessThan(1500)
  })
})
