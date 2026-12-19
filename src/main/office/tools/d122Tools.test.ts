// The D122 features across the tools (D122): the review findings, the command proof, the task size, the scope and the flow approval.

import { afterEach, describe, expect, it } from 'vitest'
import type { OfficeFlowEvent } from '../officeContract'
import { setAskWaitMs } from '../officeTools'
import { setup } from './testHelpers'

afterEach(() => {
  setAskWaitMs()
})

describe('D122: findings, command proof, size, scope and flow approvals', () => {
  it('office_review_report: a blocking finding makes the verdict changes whatever was passed', async () => {
    const events: OfficeFlowEvent[] = []
    const { run, addTask, tasks, steps } = setup('sa', {
      reviewer: 'sa',
      flowEvent: async (event) => {
        events.push(event)
        return { handled: true, text: 'The app sent the changes back.' }
      }
    })
    addTask({ id: 't1', status: 'review', developerSession: 'dev-1' })

    const answer = await run('office_review_report', {
      task_id: 't1',
      verdict: 'approve',
      summary: 'One blocker.',
      findings: [
        { path: 'src/a.ts', severity: 'blocking', note: 'Fix the error path.' },
        { path: 'src/b.ts', severity: 'minor', note: 'Rename this.' }
      ]
    })

    expect(tasks[0].review).toMatchObject({
      verdict: 'changes',
      findings: [
        { path: 'src/a.ts', severity: 'blocking', note: 'Fix the error path.' },
        { path: 'src/b.ts', severity: 'minor', note: 'Rename this.' }
      ]
    })
    expect(events).toEqual([{ kind: 'review-verdict', taskId: 't1', verdict: 'changes', summary: 'One blocker.' }])
    expect(answer).toContain('CHANGES')
    expect(answer).toContain('because a finding is blocking')
    expect(steps).toEqual([])
  })

  it('office_review_report: with findings but none blocking the verdict is approve, and old reviews still work', async () => {
    const { run, addTask, tasks } = setup('sa', { reviewer: 'sa' })
    addTask({ id: 't1', status: 'review', developerSession: 'dev-1' })

    const answer = await run('office_review_report', {
      task_id: 't1',
      verdict: 'changes',
      summary: 'Nits only.',
      findings: [{ path: 'src/a.ts', severity: 'should', note: 'Could be simpler.' }]
    })

    expect(tasks[0].review?.verdict).toBe('approve')
    expect(answer).toContain('APPROVE')
    expect(answer).toContain('because no finding is blocking')

    await run('office_review_report', { task_id: 't1', verdict: 'approve', summary: 'No findings.' })
    expect(tasks[0].review?.verdict).toBe('approve')
    expect(tasks[0].review?.findings).toBeUndefined()
  })

  it('office_test_report: a pass on a task with a repo needs command output as proof', async () => {
    const { run, addTask, tasks } = setup('tester')
    addTask({ id: 't1', status: 'review', developerSession: 'dev-1', repoId: 'repo-a' })

    await expect(
      run('office_test_report', {
        task_id: 't1',
        verdict: 'pass',
        summary: 'All green.',
        commands: [{ command: 'npm test', exitCode: 0 }]
      })
    ).rejects.toThrow('needs the output of at least one command')
    await expect(
      run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'All green.' })
    ).rejects.toThrow('rerun the tests')
    expect(tasks[0].test).toBeUndefined()

    await run('office_test_report', {
      task_id: 't1',
      verdict: 'pass',
      summary: 'All green.',
      commands: [{ command: 'npm test', exitCode: 0, output: `old-${'x'.repeat(2100)}` }]
    })
    expect(tasks[0].test?.commands?.[0]?.output).toHaveLength(2000)
    expect(tasks[0].test?.commands?.[0]?.output?.endsWith('x')).toBe(true)
  })

  it('office_test_report: a task with no repo keeps the old rule', async () => {
    const { run, addTask, tasks } = setup('tester')
    addTask({ id: 't1', status: 'review', developerSession: 'dev-1' })

    await run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'All green.' })
    expect(tasks[0].test).toMatchObject({ verdict: 'pass' })
  })

  it('office_handoff records the PM size and mentions it in the handoff', async () => {
    const { run, addTask, tasks } = setup('pm', { advisorRoles: ['pm', 'techlead'] })
    addTask({ id: 't1' })

    const answer = await run('office_handoff', {
      task_id: 't1',
      role: 'techlead',
      expected: 'Ship it',
      size: 'M'
    })

    expect(tasks[0].size).toBe('M')
    expect(answer).toContain('Size: M')
    await expect(
      run('office_handoff', { task_id: 't1', role: 'techlead', expected: 'Ship it', size: 'XL' })
    ).rejects.toThrow('"size" must be one of S, M, L.')
  })

  it('office_create_task stores the declared scope', async () => {
    const { run, tasks } = setup('techlead')

    await run('office_create_task', {
      title: 'Sub',
      description: 'Do it.',
      scope: [' src/a.ts ', 'src/a.ts', 'src/b.ts']
    })
    expect(tasks[0].scope).toEqual(['src/a.ts', 'src/b.ts'])

    await expect(
      run('office_create_task', {
        title: 'Sub',
        description: 'Do it.',
        scope: Array.from({ length: 21 }, (_, index) => `src/${String(index)}.ts`)
      })
    ).rejects.toThrow('A scope needs 1 to 20 file paths or globs.')
    await expect(
      run('office_create_task', { title: 'Sub', description: 'Do it.', scope: ['x'.repeat(201)] })
    ).rejects.toThrow('Scope item 1 is longer than 200 characters.')
  })

  it('office_raise_question passes a flow approval and its expiry to the hub', async () => {
    const { run, addTask, questions } = setup('techlead')
    addTask({ id: 't1' })

    await run('office_raise_question', {
      task_id: 't1',
      context: 'The flow asks for your OK.',
      questions: [{ text: 'Go on?', kind: 'confirm', recommended: 'yes' }],
      flow: { task_id: 't1', step: 2, attempt: 1 },
      expires_at: 500
    })
    expect(questions[0]).toMatchObject({
      flow: { taskId: 't1', step: 2, attempt: 1 },
      expiresAt: 500
    })
  })
})
