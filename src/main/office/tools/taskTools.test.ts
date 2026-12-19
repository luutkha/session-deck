// The Office task tools (D101, D102, D104, D105, D119, D120): the list, the read, the status, the plan and the resume.

import { afterEach, describe, expect, it } from 'vitest'
import { setAskWaitMs } from '../officeTools'
import { setup } from './testHelpers'

afterEach(() => {
  setAskWaitMs()
})

describe('office_list_tasks', () => {
  it('says "No tasks." when the store is empty', async () => {
    const { run } = setup('ba')
    expect(await run('office_list_tasks')).toBe('No tasks.')
  })

  it('shows id, status, title and the assigned developer name', async () => {
    const { run, addTask, addDeveloper } = setup('ba')
    addTask({ id: 't1', title: 'Build API', status: 'assigned', developerSession: 'dev-1' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'working' })

    expect(await run('office_list_tasks')).toBe('- t1: assigned, "Build API", developer Alice')
  })

  it('shows the parent and "on hold" when the parent waits for the person', async () => {
    const { run, deps, addTask, addDeveloper } = setup('ba')
    addTask({ id: 'p1', title: 'User task', origin: 'user' })
    addTask({ id: 't1', title: 'Build API', status: 'assigned', developerSession: 'dev-1', parentId: 'p1' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'working' })
    await deps.questions.raise({ task: 'p1', askedBy: 'techlead', text: 'Which port?' })

    expect(await run('office_list_tasks')).toBe(
      '- p1: planning, "User task", on hold\n- t1: assigned, "Build API", parent p1, on hold, developer Alice'
    )
  })

  it('shows "on hold" for a task with its own open question', async () => {
    const { run, deps, addTask } = setup('ba')
    addTask({ id: 't1' })
    await deps.questions.raise({ task: 't1', askedBy: 'techlead', text: 'Which port?' })

    expect(await run('office_list_tasks')).toBe('- t1: planning, "Build API", on hold')
  })

  it('shows the repos of a task that spans several, and nothing for one repo', async () => {
    const { run, addTask } = setup('ba')
    addTask({ id: 't1', repoId: 'repo-a', repoIds: ['repo-a', 'repo-b'] })
    addTask({ id: 't2', repoId: 'repo-a' })

    expect(await run('office_list_tasks')).toBe(
      '- t1: planning, "Build API", repos repo-a, repo-b\n- t2: planning, "Build API"'
    )
  })

  it('shows the Tester verdict and the consulted advisers when they exist', async () => {
    const { run, addTask } = setup('ba')
    addTask({
      id: 't1',
      title: 'Build API',
      status: 'review',
      consulted: ['ba', 'sa'],
      test: { verdict: 'pass', summary: 'All green.', at: 1234 }
    })

    expect(await run('office_list_tasks')).toBe(
      '- t1: review, "Build API", tested pass, consulted: ba, sa'
    )
  })

  it('shows a failed verdict and leaves both parts out when absent', async () => {
    const { run, addTask } = setup('ba')
    addTask({ id: 't1', test: { verdict: 'fail', summary: 'One red.', at: 1234 } })
    addTask({ id: 't2' })

    expect(await run('office_list_tasks')).toBe(
      '- t1: planning, "Build API", tested fail\n- t2: planning, "Build API"'
    )
  })

  it('shows the unfinished dependencies and the plan status', async () => {
    const { run, addTask } = setup('ba')
    addTask({ id: 't0', title: 'Setup', status: 'done' })
    addTask({
      id: 't1',
      title: 'Build API',
      dependsOn: ['t0', 't2'],
      plan: { text: 'The plan.', at: 1, status: 'waiting' }
    })
    addTask({ id: 't2', title: 'Database', status: 'in-progress' })

    expect(await run('office_list_tasks')).toBe(
      '- t0: done, "Setup"\n- t1: planning, "Build API", blocked by t2, plan: waiting\n- t2: in-progress, "Database"'
    )
  })

  it('shows the backlog with its priority and issue, a pause and a stale test', async () => {
    const { run, addTask } = setup('ba')
    addTask({
      id: 't1',
      status: 'backlog',
      priority: 2,
      issue: { number: 42, url: 'https://github.com/acme/app/issues/42' }
    })
    addTask({
      id: 't2',
      status: 'in-progress',
      paused: { reason: 'budget', at: 5 },
      test: { verdict: 'pass', summary: 'All green.', at: 6 },
      testStale: true
    })

    expect(await run('office_list_tasks')).toBe(
      '- t1: backlog, "Build API", priority 2, issue #42\n- t2: in-progress, "Build API", paused: budget, tested pass, test stale'
    )
  })
})

describe('office_get_task', () => {
  it('D119: returns the task in full for any role, with the last 10 notes', async () => {
    const { run, addTask, tasks } = setup('developer', {
      repos: [{ id: 'repo-a', name: 'Repo A', path: 'C:\\a' }]
    })
    addTask({
      id: 't1',
      title: 'Build API',
      description: 'Add /health.\nThen its tests.',
      status: 'in-progress',
      intent: 'test',
      ticketId: 'SHGHL-1',
      testRef: 'release/1.2',
      repoIds: ['repo-a', 'repo-b'],
      ownerRole: 'tester',
      parentId: 'p1',
      notes: Array.from({ length: 12 }, (_, index) => `note ${String(index + 1)}`),
      test: { verdict: 'pass', summary: 'All green.', at: 1 },
      plan: { text: 'The plan.', at: 1, status: 'approved' },
      report: { summary: 'QA PASS', at: 1, read: false }
    })

    const answer = await run('office_get_task', { task_id: 't1' })

    expect(answer).toContain('Task t1: Build API')
    expect(answer).toContain('Status: in-progress')
    expect(answer).toContain('Intent: test')
    expect(answer).toContain('Ticket: SHGHL-1')
    expect(answer).toContain('Test ref: release/1.2')
    expect(answer).toContain('Repos: Repo A, repo-b')
    expect(answer).toContain('Owner: tester')
    expect(answer).toContain('Parent: p1')
    expect(answer).toContain('Add /health.\nThen its tests.')
    expect(answer).toContain('Last notes (10 of 12):')
    expect(answer).not.toContain('note 2\n')
    expect(answer).toContain('- note 3')
    expect(answer).toContain('- note 12')
    expect(answer).toContain('Test: pass — All green.')
    expect(answer).toContain('Plan: approved')
    expect(answer).toContain('Report: QA PASS')
    // Read-only: reading must not add a note of its own.
    expect(tasks[0].notes).toHaveLength(12)
  })

  it('D120: shows the acceptance criteria, their results, the review and the PR', async () => {
    const { run, addTask } = setup('developer')
    addTask({
      id: 't1',
      acceptance: ['Answers 200', 'Logs the request'],
      test: {
        verdict: 'pass',
        summary: 'Both held.',
        at: 3,
        criteria: [
          { index: 0, pass: true, note: '200 seen.' },
          { index: 1, pass: false, note: 'No log yet.' }
        ],
        commands: [{ command: 'npm test', exitCode: 0 }]
      },
      review: { verdict: 'approve', summary: 'Small diff.', at: 4, by: 'sa' },
      pr: {
        url: 'https://github.com/acme/repo/pull/7',
        number: 7,
        state: 'open',
        checks: 'fail',
        failing: ['lint', 'build'],
        checkedAt: 5
      }
    })

    const answer = await run('office_get_task', { task_id: 't1' })

    expect(answer).toContain('Acceptance:\n- 1. Answers 200\n- 2. Logs the request')
    expect(answer).toContain('Criteria results:\n- #0 pass: 200 seen.\n- #1 fail: No log yet.')
    expect(answer).toContain('Review: approve by sa — Small diff.')
    expect(answer).toContain('PR: https://github.com/acme/repo/pull/7, open, checks fail (failing: lint, build)')
  })

  it('D119: says none for the fields a fresh task does not have', async () => {
    const { run, addTask } = setup('sa')
    addTask({ id: 't1' })

    const answer = await run('office_get_task', { task_id: 't1' })

    expect(answer).toContain('Intent: none')
    expect(answer).toContain('Ticket: none')
    expect(answer).toContain('Test ref: none')
    expect(answer).toContain('Repos: none')
    expect(answer).toContain('Owner: none')
    expect(answer).toContain('Parent: none')
    expect(answer).toContain('Last notes (0 of 0):\n- none')
    expect(answer).toContain('Test: none')
    expect(answer).toContain('Plan: none')
    expect(answer).toContain('Report: none')
  })

  it('D121: shows the flow route and the step in progress', async () => {
    const { run, addTask } = setup('developer')
    addTask({ id: 't1', flowRouteId: 'feature', flowStep: 2 })
    addTask({ id: 't2' })

    const answer = await run('office_get_task', { task_id: 't1' })

    expect(answer).toContain('Flow: feature step 3')
    expect(await run('office_get_task', { task_id: 't2' })).not.toContain('Flow:')
  })

  it('D119: rejects an unknown task', async () => {
    const { run } = setup('tester')
    await expect(run('office_get_task', { task_id: 't9' })).rejects.toThrow('No task with id t9.')
  })
})

describe('office_submit_plan', () => {
  it('records the plan, notes it and tells the person while it waits', async () => {
    const { run, addTask, tasks, planNotices, logs } = setup('techlead', { approvePlan: true })
    addTask({ id: 't1' })

    const answer = await run('office_submit_plan', { task_id: 't1', plan: '# Plan\n\nDo it.' })

    expect(answer).toContain('Stop here and wait')
    expect(tasks[0].plan).toMatchObject({ text: '# Plan\n\nDo it.', status: 'waiting', at: expect.any(Number) })
    expect(tasks[0].notes).toEqual(['Plan sent for approval'])
    expect(planNotices).toEqual(['t1'])
    expect(logs.map((entry) => entry.tool)).toEqual(['office_submit_plan'])
  })

  it('records the plan but says no approval is needed when the switch is off', async () => {
    const { run, addTask, tasks, planNotices } = setup('techlead')
    addTask({ id: 't1' })

    const answer = await run('office_submit_plan', { task_id: 't1', plan: 'The plan.' })

    expect(answer).toBe('Plan recorded for task t1. No approval is needed in this workflow; you may continue.')
    expect(tasks[0].plan).toMatchObject({ text: 'The plan.', status: 'approved' })
    expect(tasks[0].notes).toEqual(['Plan recorded'])
    expect(planNotices).toEqual([])
  })

  it('refuses a finished task and an oversized plan', async () => {
    const { run, addTask, tasks, planNotices } = setup('techlead', { approvePlan: true })
    addTask({ id: 't1', status: 'done' })
    addTask({ id: 't2' })

    await expect(run('office_submit_plan', { task_id: 't1', plan: 'Late.' })).rejects.toThrow(
      'Task t1 is done and cannot take a plan.'
    )
    await expect(run('office_submit_plan', { task_id: 't2', plan: 'x'.repeat(20001) })).rejects.toThrow(
      '"plan" must be at most 20000 characters.'
    )
    expect(tasks[0].plan).toBeUndefined()
    expect(tasks[1].plan).toBeUndefined()
    expect(planNotices).toEqual([])
  })
})

describe('office_set_task_status reports and reviews', () => {
  it('requires a report to close a task the user submitted', async () => {
    const { run, addTask, tasks, reports } = setup('techlead')
    addTask({ id: 't1', origin: 'user' })

    await expect(run('office_set_task_status', { task_id: 't1', status: 'done' })).rejects.toThrow(
      'A task the user submitted needs a report'
    )
    await expect(run('office_set_task_status', { task_id: 't1', status: 'done', report: '   ' })).rejects.toThrow(
      'A task the user submitted needs a report'
    )
    expect(tasks[0].status).toBe('planning')
    expect(reports).toEqual([])
  })

  it('D114: closes a user task without a new report when the Reports inbox already has one', async () => {
    const { run, addTask, tasks, reports } = setup('techlead')
    addTask({
      id: 't1',
      origin: 'user',
      status: 'review',
      report: { summary: 'QA PASS', at: 1, read: false }
    })

    expect(await run('office_set_task_status', { task_id: 't1', status: 'done' })).toBe('Task t1 is now done.')
    expect(tasks[0].status).toBe('done')
    expect(reports).toEqual([])
  })

  it('D114: PM may close or cancel, and refuses other statuses', async () => {
    const { run, addTask, tasks } = setup('pm')
    addTask({
      id: 't1',
      origin: 'user',
      status: 'review',
      report: { summary: 'QA PASS', at: 1, read: false }
    })
    addTask({ id: 't2', origin: 'user', status: 'review' })

    expect(await run('office_set_task_status', { task_id: 't1', status: 'done' })).toBe('Task t1 is now done.')
    expect(tasks[0].status).toBe('done')
    expect(await run('office_set_task_status', { task_id: 't2', status: 'cancelled' })).toBe(
      'Task t2 is now cancelled.'
    )
    await expect(run('office_set_task_status', { task_id: 't2', status: 'in-progress' })).rejects.toThrow(
      'PM may only set status to done or cancelled.'
    )
  })

  it('closes a user task with its report and saves the markdown', async () => {
    const { run, addTask, tasks, reports } = setup('techlead')
    addTask({ id: 't1', origin: 'user' })
    const report = '# Done\n\nAdded the endpoint.\n\nTests: 12 passed.'

    expect(await run('office_set_task_status', { task_id: 't1', status: 'done', report })).toBe('Task t1 is now done.')
    expect(tasks[0].status).toBe('done')
    expect(reports).toEqual([{ taskId: 't1', markdown: report }])
  })

  it('rejects a report over the length cap', async () => {
    const { run, addTask, tasks } = setup('techlead')
    addTask({ id: 't1', origin: 'user' })

    await expect(
      run('office_set_task_status', { task_id: 't1', status: 'done', report: 'x'.repeat(20001) })
    ).rejects.toThrow('at most 20000 characters')
    expect(tasks[0].status).toBe('planning')
  })

  it('refuses done until the workflow reviewer is recorded in a note', async () => {
    const { run, addTask, tasks } = setup('techlead', { reviewer: 'sa' })
    addTask({ id: 't1' })

    await expect(run('office_set_task_status', { task_id: 't1', status: 'done' })).rejects.toThrow(
      'must be reviewed by sa before it is done'
    )
    expect(tasks[0].status).toBe('planning')

    expect(
      await run('office_set_task_status', {
        task_id: 't1',
        status: 'done',
        note: 'Reviewed by sa: approved.'
      })
    ).toBe('Task t1 is now done.')
    expect(tasks[0].status).toBe('done')
  })

  it('D120: a saved approve review satisfies the reviewer gate without a Reviewed by note', async () => {
    const { run, addTask, tasks } = setup('techlead', { reviewer: 'sa' })
    addTask({
      id: 't1',
      origin: 'user',
      status: 'review',
      report: { summary: 'QA PASS', at: 1, read: false },
      review: { verdict: 'approve', summary: 'Fine.', at: 2, by: 'sa' }
    })

    expect(await run('office_set_task_status', { task_id: 't1', status: 'done' })).toBe('Task t1 is now done.')
    expect(tasks[0].status).toBe('done')
  })

  it('does not need a reviewer note when the workflow names no reviewer', async () => {
    const { run, addTask, tasks } = setup('techlead')
    addTask({ id: 't1' })

    await run('office_set_task_status', { task_id: 't1', status: 'done' })
    expect(tasks[0].status).toBe('done')
  })

  it('refuses done without a passing Tester verdict when the workflow requires a test', async () => {
    const { run, addTask, tasks } = setup('techlead', { testBeforeDone: true })
    addTask({ id: 't1', developerSession: 'dev-1' })
    addTask({
      id: 't2',
      developerSession: 'dev-2',
      test: { verdict: 'fail', summary: 'One red.', at: 1234 }
    })

    await expect(run('office_set_task_status', { task_id: 't1', status: 'done' })).rejects.toThrow(
      'Task t1 needs a passing test from the Tester first: use office_request_test.'
    )
    await expect(run('office_set_task_status', { task_id: 't2', status: 'done' })).rejects.toThrow(
      'Task t2 needs a passing test from the Tester first: use office_request_test.'
    )
    expect(tasks[0].status).toBe('planning')
    expect(tasks[1].status).toBe('planning')
  })

  it('closes a developer task with a passing Tester verdict', async () => {
    const { run, addTask, tasks } = setup('techlead', { testBeforeDone: true })
    addTask({ id: 't1', developerSession: 'dev-1', test: { verdict: 'pass', summary: 'All green.', at: 1234 } })

    expect(await run('office_set_task_status', { task_id: 't1', status: 'done' })).toBe('Task t1 is now done.')
    expect(tasks[0].status).toBe('done')
  })

  it('does not gate a task no developer worked on, or a workflow without the test rule', async () => {
    const gated = setup('techlead', { testBeforeDone: true })
    gated.addTask({ id: 't1' })
    await gated.run('office_set_task_status', { task_id: 't1', status: 'done' })
    expect(gated.tasks[0].status).toBe('done')

    const open = setup('techlead')
    open.addTask({ id: 't1', developerSession: 'dev-1' })
    await open.run('office_set_task_status', { task_id: 't1', status: 'done' })
    expect(open.tasks[0].status).toBe('done')
  })

  it('checks the test gate before the reviewer and the report', async () => {
    const { run, addTask, tasks, reports } = setup('techlead', { testBeforeDone: true, reviewer: 'sa' })
    addTask({ id: 't1', origin: 'user', developerSession: 'dev-1' })

    await expect(run('office_set_task_status', { task_id: 't1', status: 'done' })).rejects.toThrow(
      'needs a passing test from the Tester first'
    )
    expect(tasks[0].status).toBe('planning')
    expect(reports).toEqual([])
  })

  it('refuses every status but cancelled while the task is on hold', async () => {
    const { run, deps, addTask, tasks } = setup('techlead')
    addTask({ id: 't1' })
    await deps.questions.raise({ task: 't1', askedBy: 'techlead', text: 'Which port?' })

    await expect(run('office_set_task_status', { task_id: 't1', status: 'in-progress' })).rejects.toThrow(
      'Task t1 is on hold until the real person answers; only "cancelled" can be set until then.'
    )
    expect(tasks[0].status).toBe('planning')

    expect(await run('office_set_task_status', { task_id: 't1', status: 'cancelled' })).toBe('Task t1 is now cancelled.')
    expect(tasks[0].status).toBe('cancelled')
  })

  it('refuses done while its parent is on hold', async () => {
    const { run, deps, addTask } = setup('techlead')
    addTask({ id: 'p1', origin: 'user' })
    addTask({ id: 't1', parentId: 'p1' })
    await deps.questions.raise({ task: 'p1', askedBy: 'techlead', text: 'Which port?' })

    await expect(run('office_set_task_status', { task_id: 't1', status: 'done' })).rejects.toThrow('on hold')
  })

  it('saves the lessons of a finished task and drops the blank ones', async () => {
    const { run, addTask, tasks, savedLessons } = setup('techlead')
    addTask({ id: 't1' })

    const answer = await run('office_set_task_status', {
      task_id: 't1',
      status: 'done',
      lessons: [' Use pnpm. ', '', '   ', 'Run the tests in the office folder.']
    })

    expect(answer).toBe('Task t1 is now done.')
    expect(tasks[0].status).toBe('done')
    expect(savedLessons).toEqual([
      { taskId: 't1', lessons: ['Use pnpm.', 'Run the tests in the office folder.'] }
    ])
  })

  it('does not save lessons when the task is not being closed', async () => {
    const { run, addTask, savedLessons } = setup('techlead')
    addTask({ id: 't1' })

    await run('office_set_task_status', { task_id: 't1', status: 'in-progress', lessons: ['A lesson.'] })

    expect(savedLessons).toEqual([])
  })

  it('closes the task even when the lessons cannot be saved', async () => {
    const { run, addTask, tasks, savedLessons } = setup('techlead', { saveLessonsFails: 'disk full' })
    addTask({ id: 't1' })

    const answer = await run('office_set_task_status', { task_id: 't1', status: 'done', lessons: ['A lesson.'] })

    expect(answer).toBe('Task t1 is now done. (lessons not saved: disk full)')
    expect(tasks[0].status).toBe('done')
    expect(savedLessons).toEqual([])
  })

  it('rejects too many lessons or one over the length cap', async () => {
    const { run, addTask, tasks, savedLessons } = setup('techlead')
    addTask({ id: 't1' })

    await expect(
      run('office_set_task_status', {
        task_id: 't1',
        status: 'done',
        lessons: Array.from({ length: 11 }, () => 'A lesson.')
      })
    ).rejects.toThrow('"lessons" must have at most 10 entries.')
    await expect(
      run('office_set_task_status', { task_id: 't1', status: 'done', lessons: ['x'.repeat(301)] })
    ).rejects.toThrow('Each lesson must be at most 300 characters.')
    expect(tasks[0].status).toBe('planning')
    expect(savedLessons).toEqual([])
  })
})
