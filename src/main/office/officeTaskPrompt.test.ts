// Office mode (D101): checks the task prompt handed to the Tech Lead. It must identify the task, carry the person's
// words and name every Office tool the Tech Lead is expected to call, or a real session would invent its own flow.
import { describe, expect, it } from 'vitest'
import { buildTechLeadTaskPrompt } from './officeTaskPrompt'

const TASK = { id: 't-42', title: 'Add dark mode', description: 'Follow the operating system theme in the whole app.' }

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
  it('starts with the office header and carries the id, title and description', () => {
    const prompt = buildTechLeadTaskPrompt(TASK)
    expect(prompt.startsWith(`[Office] New task from the user (id ${TASK.id}): ${TASK.title}`)).toBe(true)
    expect(prompt).toContain(TASK.description)
  })

  it('names every tool the Tech Lead has to use', () => {
    const prompt = buildTechLeadTaskPrompt(TASK)
    for (const tool of REQUIRED_TOOLS) expect(prompt).toContain(tool)
  })

  it('keeps the task id as the parent of the developer tasks', () => {
    const prompt = buildTechLeadTaskPrompt(TASK)
    const splitStep = prompt.split('\n').find((line) => line.includes('office_create_task'))
    expect(splitStep).toBeDefined()
    expect(splitStep).toContain(TASK.id)
  })

  it('stays under 1500 characters for a normal task', () => {
    expect(buildTechLeadTaskPrompt(TASK).length).toBeLessThan(1500)
  })
})
