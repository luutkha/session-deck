// The Office review tool (D120, D121, D122): the workflow reviewer's verdict on the developer's diff.

import { afterEach, describe, expect, it } from 'vitest'
import type { OfficeFlowEvent } from '../officeContract'
import { setAskWaitMs } from '../officeTools'
import { setup } from './testHelpers'

afterEach(() => {
  setAskWaitMs()
})

describe('office_review_report', () => {
  it('D120: refuses a task with no developer, a done task and a task on hold', async () => {
    const { run, deps, addTask, tasks } = setup('sa', { reviewer: 'sa' })
    addTask({ id: 't1' })
    addTask({ id: 't2', status: 'done', developerSession: 'dev-1' })
    addTask({ id: 't3', status: 'review', developerSession: 'dev-1' })

    await expect(
      run('office_review_report', { task_id: 't1', verdict: 'approve', summary: 'Looks fine.' })
    ).rejects.toThrow('Task t1 has no developer work to review yet.')
    await expect(
      run('office_review_report', { task_id: 't2', verdict: 'approve', summary: 'Looks fine.' })
    ).rejects.toThrow('Task t2 is done; there is nothing to review.')

    await deps.questions.raise({ task: 't3', askedBy: 'techlead', text: 'Which port?' })
    await expect(
      run('office_review_report', { task_id: 't3', verdict: 'approve', summary: 'Looks fine.' })
    ).rejects.toThrow('Task t3 is on hold until the real person answers; review it after the answers.')
    expect(tasks.every((task) => task.review === undefined)).toBe(true)
  })

  it('D120: saves the review, its per-file notes and the Reviewed by note', async () => {
    const { run, addTask, tasks } = setup('sa', { reviewer: 'sa' })
    addTask({ id: 't1', status: 'review', developerSession: 'dev-1' })

    const answer = await run('office_review_report', {
      task_id: 't1',
      verdict: 'approve',
      summary: 'Small and correct.',
      files: [{ path: 'src/a.ts', verdict: 'ok', note: 'Clear.' }]
    })

    expect(answer).toBe('Recorded review of task t1: APPROVE. The Tech Lead was told.')
    expect(tasks[0].review).toMatchObject({
      verdict: 'approve',
      summary: 'Small and correct.',
      by: 'sa',
      files: [{ path: 'src/a.ts', verdict: 'ok', note: 'Clear.' }]
    })
    expect(tasks[0].notes).toEqual(['Reviewed by Solution Architect: APPROVE — Small and correct.'])
  })

  it('D121: waits for the adviser the flow expects, not another listed reviewer', async () => {
    const sa = setup('sa', {
      reviewer: 'sa',
      reviewerRoles: ['sa', 'dba'],
      expectedReviewer: () => 'dba'
    })
    sa.addTask({ id: 't1', status: 'review', developerSession: 'dev-1' })

    await expect(
      sa.run('office_review_report', { task_id: 't1', verdict: 'approve', summary: 'Looks fine.' })
    ).rejects.toThrow("Task t1 waits for Database Administrator's review, not yours.")
    expect(sa.tasks[0].review).toBeUndefined()

    const dba = setup('dba', { reviewerRoles: ['sa', 'dba'], expectedReviewer: () => 'dba' })
    dba.addTask({ id: 't1', status: 'review', developerSession: 'dev-1' })
    await dba.run('office_review_report', { task_id: 't1', verdict: 'approve', summary: 'Fine.' })
    expect(dba.tasks[0].review?.by).toBe('dba')
  })

  it('D120: a handled review-verdict flow skips the Tech Lead step', async () => {
    const events: OfficeFlowEvent[] = []
    const { run, addTask, steps } = setup('sa', {
      reviewer: 'sa',
      flowEvent: async (event) => {
        events.push(event)
        return { handled: true, text: 'The app sent the changes back to the developer.' }
      }
    })
    addTask({ id: 't1', status: 'review', developerSession: 'dev-1' })

    const answer = await run('office_review_report', {
      task_id: 't1',
      verdict: 'changes',
      summary: 'Fix the error path.'
    })

    expect(events).toEqual([{ kind: 'review-verdict', taskId: 't1', verdict: 'changes', summary: 'Fix the error path.' }])
    expect(steps).toEqual([])
    expect(answer).toBe('Recorded review of task t1: CHANGES. The app sent the changes back to the developer.')
  })

  it('D120: an unhandled review-verdict flow tells the Tech Lead with "[Office] Review of"', async () => {
    const { run, addTask, steps } = setup('sa', {
      reviewer: 'sa',
      flowEvent: async () => ({ handled: false, text: '' })
    })
    addTask({ id: 't1', status: 'review', developerSession: 'dev-1' })

    await run('office_review_report', { task_id: 't1', verdict: 'approve', summary: 'Looks good.' })

    expect(steps).toEqual([
      {
        taskId: 't1',
        sessionId: 'lead-1',
        label: 'Review verdict',
        text: '[Office] Review of t1: APPROVE — Looks good.'
      }
    ])
  })
})
