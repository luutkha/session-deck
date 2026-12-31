// The Office report tool (D103, D119, D120): what a developer, a Tester or an owning adviser reports.

import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_OFFICE_TEMPLATES } from '../../../shared/officeTemplates'
import type { OfficeRoleTemplate } from '../../../shared/officeTypes'
import type { OfficeFlowEvent } from '../officeContract'
import { setAskWaitMs } from '../officeTools'
import { setup } from './testHelpers'

afterEach(() => {
  setAskWaitMs()
})

describe('office_report', () => {
  it('updates the task note and tells the Tech Lead as a recorded step', async () => {
    const { run, addTask, steps, tasks, logs } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })

    const answer = await run('office_report', { task_id: 't1', status: 'in-progress', message: 'Half done.' })

    expect(answer).toBe('Task t1 is now in-progress; the office was told.')
    expect(tasks[0].status).toBe('in-progress')
    expect(tasks[0].notes).toEqual(['Half done.'])
    expect(steps).toEqual([
      {
        taskId: 't1',
        sessionId: 'lead-1',
        label: 'dev-1 reported in-progress',
        text: '[Office] dev-1 reported on t1: in-progress - Half done.'
      }
    ])
    expect(logs.map((entry) => entry.tool)).toEqual(['office_report'])
  })

  it('uses the developer name in the step label and text', async () => {
    const { run, addTask, addDeveloper, steps } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'working' })

    await run('office_report', { task_id: 't1', status: 'review', message: 'Ready.' })

    expect(steps[0].label).toBe('Alice reported review')
    expect(steps[0].text).toBe('[Office] Alice reported on t1: review - Ready.')
  })

  it('maps done to review because only the Tech Lead closes a task', async () => {
    const { run, addTask, steps, tasks } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })

    await run('office_report', { task_id: 't1', status: 'done', message: 'Implemented and tested.' })

    expect(tasks[0].status).toBe('review')
    expect(tasks[0].notes).toEqual(['Implemented and tested.'])
    expect(steps[0].text).toContain('reported on t1: done - Implemented and tested.')
  })

  it('maps blocked to in-progress with a BLOCKED: note, stuck mark, and Question-hub hint', async () => {
    const { run, addTask, steps, tasks } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })

    const answer = await run('office_report', {
      task_id: 't1',
      status: 'blocked',
      message: 'No database access.'
    })

    expect(tasks[0].status).toBe('in-progress')
    expect(tasks[0].notes).toEqual(['BLOCKED: No database access.'])
    expect(tasks[0].stuck).toMatchObject({
      role: 'techlead',
      message: 'No database access.',
      count: 1
    })
    expect(steps[0].text).toContain('reported on t1: blocked - No database access.')
    expect(answer).toContain('office_ask')
    expect(answer).toContain('office_raise_question')
  })

  it('marks tester-owned blocked reports as stuck on tester and hints ask-first then raise', async () => {
    const { run, addTask, tasks } = setup('tester')
    addTask({
      id: 't1',
      status: 'in-progress',
      ownerRole: 'tester',
      testerSession: 'tester-1',
      intent: 'test'
    })

    const answer = await run('office_report', {
      task_id: 't1',
      status: 'blocked',
      message: 'Nothing to test on V2 staging.'
    })

    expect(tasks[0].status).toBe('in-progress')
    expect(tasks[0].stuck).toMatchObject({ role: 'tester', count: 1 })
    expect(answer).toContain('office_ask')
    expect(answer).toContain('Never ask the real person in your session')
  })

  it('D117: ticket-named Tester can office_report after rebound from an older session', async () => {
    const { run, addTask, tasks } = setup('tester', {
      sessionId: '8f057d50',
      sessionName: 'Tester · SHGHL-4231'
    })
    addTask({
      id: '88e081fb',
      status: 'in-progress',
      ownerRole: 'tester',
      intent: 'test',
      ticketId: 'SHGHL-4231',
      testerSession: '906abecb'
    })

    const answer = await run('office_report', {
      task_id: '88e081fb',
      status: 'in-progress',
      message: 'PASS evidence ready.'
    })

    expect(tasks[0].testerSession).toBe('8f057d50')
    expect(answer).toContain('88e081fb')
  })

  it("refuses another developer's task", async () => {
    const { run, addTask, steps, tasks } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-2' })

    await expect(run('office_report', { task_id: 't1', status: 'in-progress', message: 'Mine now.' })).rejects.toThrow(
      'Task t1 is not assigned to you (session dev-1).'
    )
    expect(tasks[0].status).toBe('assigned')
    expect(tasks[0].notes).toEqual([])
    expect(steps).toEqual([])
  })

  it('still updates the task when there is no Tech Lead session to tell', async () => {
    const { run, addTask, steps, tasks } = setup('developer', { techLeadSession: null })
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })

    const answer = await run('office_report', { task_id: 't1', status: 'review', message: 'Ready.' })

    expect(answer).toBe('Task t1 is now review.')
    expect(tasks[0].status).toBe('review')
    expect(steps).toEqual([])
  })

  it('refuses to report while its task waits for the real person', async () => {
    const { run, deps, addTask, steps, tasks } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })
    await deps.questions.raise({ task: 't1', askedBy: 'techlead', text: 'Which port?' })

    await expect(run('office_report', { task_id: 't1', status: 'in-progress', message: 'Still going.' })).rejects.toThrow(
      'Task t1 is on hold until the real person answers; wait for the Tech Lead.'
    )
    expect(tasks[0].status).toBe('assigned')
    expect(tasks[0].notes).toEqual([])
    expect(steps).toEqual([])
  })

  it('refuses to report while its parent waits for the real person', async () => {
    const { run, deps, addTask } = setup('developer')
    addTask({ id: 'p1', origin: 'user' })
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1', parentId: 'p1' })
    await deps.questions.raise({ task: 'p1', askedBy: 'techlead', text: 'Which port?' })

    await expect(run('office_report', { task_id: 't1', status: 'in-progress', message: 'Still going.' })).rejects.toThrow(
      'on hold until the real person answers'
    )
  })

  it('rejects an unknown report status', async () => {
    const { run, addTask } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })
    await expect(run('office_report', { task_id: 't1', status: 'finished', message: 'x' })).rejects.toThrow(
      '"status" must be one of in-progress, review, done, blocked.'
    )
  })

  it('records a report on a budget-paused task and tells the developer to stop', async () => {
    const { run, addTask, tasks, steps, logs } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1', paused: { reason: 'budget', at: 5 } })

    const answer = await run('office_report', { task_id: 't1', status: 'review', message: 'Stopped at the endpoint.' })

    expect(answer).toBe(
      'Task t1 is now review; the office was told. The task is paused: the budget was reached; stop and wait.'
    )
    expect(tasks[0].status).toBe('review')
    expect(tasks[0].notes).toEqual(['Stopped at the endpoint.'])
    expect(steps).toHaveLength(1)
    expect(logs.map((entry) => entry.tool)).toEqual(['office_report'])
  })

  it('says nothing about a pause that is not the budget', async () => {
    const { run, addTask } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1', paused: { reason: 'quota', at: 5 } })

    expect(await run('office_report', { task_id: 't1', status: 'review', message: 'Cut off.' })).toBe(
      'Task t1 is now review; the office was told.'
    )
  })

  it('D119: an adviser done records the deliverable and hands the task back to the PM in planning', async () => {
    const { run, addTask, tasks, steps, logs } = setup('ba')
    addTask({ id: 't1', status: 'in-progress', ownerRole: 'ba' })

    const answer = await run('office_report', {
      task_id: 't1',
      status: 'done',
      message: 'Requirements are ready'
    })

    expect(answer).toBe('Task t1 is back with the PM in planning; the PM was told.')
    expect(tasks[0].status).toBe('planning')
    expect(tasks[0].ownerRole).toBe('pm')
    expect(tasks[0].stuck).toBeUndefined()
    expect(tasks[0].notes).toEqual(['Requirements are ready'])
    expect(steps).toEqual([
      {
        taskId: 't1',
        sessionId: 'pm-session',
        label: 'Business Analyst finished t1',
        text: '[Office] Business Analyst finished its part of task t1: Requirements are ready. Decide the next owner with office_handoff, or close it.'
      }
    ])
    expect(logs.map((entry) => entry.tool)).toEqual(['office_report'])
  })

  it('D119: an adviser blocked marks the task stuck and tells the PM', async () => {
    const { run, addTask, tasks, steps } = setup('sa')
    addTask({ id: 't1', status: 'in-progress', ownerRole: 'sa' })

    const answer = await run('office_report', {
      task_id: 't1',
      status: 'blocked',
      message: 'The schema owner is unknown.'
    })

    expect(answer).toBe('Task t1 is now in-progress and marked stuck; the PM was told.')
    expect(tasks[0].status).toBe('in-progress')
    expect(tasks[0].ownerRole).toBe('sa')
    expect(tasks[0].notes).toEqual(['BLOCKED: The schema owner is unknown.'])
    expect(tasks[0].stuck).toMatchObject({ role: 'sa', message: 'The schema owner is unknown.', count: 1 })
    expect(steps[0]).toMatchObject({ sessionId: 'pm-session', label: 'Solution Architect is blocked on t1' })
    expect(steps[0].text).toContain('[Office] Solution Architect is blocked on task t1: The schema owner is unknown.')
  })

  it('D119: a custom adviser can hand its task back too', async () => {
    const po: OfficeRoleTemplate = {
      ...DEFAULT_OFFICE_TEMPLATES.ba,
      role: 'custom-po',
      title: 'Product Owner',
      hubFolder: 'po'
    }
    const { run, addTask, tasks } = setup('custom-po', { templateOverrides: { 'custom-po': po } })
    addTask({ id: 't1', status: 'in-progress', ownerRole: 'custom-po' })

    await run('office_report', { task_id: 't1', status: 'done', message: 'Scope agreed' })

    expect(tasks[0]).toMatchObject({ status: 'planning', ownerRole: 'pm' })
  })

  it('D119: refuses an adviser report when another role owns the task', async () => {
    const { run, addTask, tasks, steps } = setup('ba')
    addTask({ id: 't1', status: 'in-progress', ownerRole: 'sa' })

    await expect(
      run('office_report', { task_id: 't1', status: 'done', message: 'Mine now.' })
    ).rejects.toThrow('Task t1 is not assigned to you (session ba-1).')
    expect(tasks[0].status).toBe('in-progress')
    expect(tasks[0].notes).toEqual([])
    expect(steps).toEqual([])
  })

  it('D119: refuses an adviser report while the task waits for the real person', async () => {
    const { run, deps, addTask, tasks } = setup('ba')
    addTask({ id: 't1', status: 'in-progress', ownerRole: 'ba' })
    await deps.questions.raise({ task: 't1', askedBy: 'techlead', text: 'Which port?' })

    await expect(
      run('office_report', { task_id: 't1', status: 'done', message: 'Ready.' })
    ).rejects.toThrow('Task t1 is on hold until the real person answers')
    expect(tasks[0].ownerRole).toBe('ba')
  })

  it('D120: refuses a report from an older dispatch', async () => {
    const { run, addTask, tasks } = setup('developer')
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1', attempt: 3 })

    await expect(
      run('office_report', { task_id: 't1', status: 'in-progress', message: 'Old work.', attempt: 2 })
    ).rejects.toThrow(
      'This report is for attempt 2, but task t1 is on attempt 3: a newer assignment replaced yours. Stop and wait.'
    )
    expect(tasks[0].status).toBe('assigned')
    expect(tasks[0].notes).toEqual([])

    await run('office_report', { task_id: 't1', status: 'in-progress', message: 'Current work.', attempt: 3 })
    expect(tasks[0].notes).toEqual(['Current work.'])
  })

  it('D120: a handled developer-done flow skips the Tech Lead step and returns its text', async () => {
    const events: OfficeFlowEvent[] = []
    const { run, addTask, steps, tasks } = setup('developer', {
      flowEvent: async (event) => {
        events.push(event)
        return { handled: true, text: 'The app sent it to the Tester.' }
      }
    })
    addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })

    const answer = await run('office_report', { task_id: 't1', status: 'done', message: 'Implemented and tested.' })

    expect(events).toEqual([
      { kind: 'developer-done', taskId: 't1', by: 'dev-1', message: 'Implemented and tested.' }
    ])
    expect(steps).toEqual([])
    expect(answer).toBe('Task t1 is now review. The app sent it to the Tester.')
    expect(tasks[0].status).toBe('review')
  })

  it('D120: an unhandled or absent developer-done flow still tells the Tech Lead', async () => {
    const unhandled = setup('developer', {
      flowEvent: async () => ({ handled: false, text: 'Not mine.' })
    })
    unhandled.addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })
    await unhandled.run('office_report', { task_id: 't1', status: 'done', message: 'Implemented.' })
    expect(unhandled.steps).toHaveLength(1)
    expect(unhandled.steps[0]?.label).toBe('dev-1 reported done')

    // No flow dep at all keeps the old behaviour of the version before D120.
    const absent = setup('developer')
    absent.addTask({ id: 't1', status: 'assigned', developerSession: 'dev-1' })
    await absent.run('office_report', { task_id: 't1', status: 'done', message: 'Implemented.' })
    expect(absent.steps).toHaveLength(1)
    expect(absent.steps[0]?.text).toBe('[Office] dev-1 reported on t1: done - Implemented.')
  })
})
