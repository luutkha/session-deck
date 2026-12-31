// The Office Tester tools (D103, D114, D117, D120, D122): the test request and the verdict.

import { afterEach, describe, expect, it } from 'vitest'
import type { OfficeFlowEvent } from '../officeContract'
import { setAskWaitMs } from '../officeTools'
import { setup } from './testHelpers'

afterEach(() => {
  setAskWaitMs()
})

describe('office_request_test', () => {
  it('sends the task, folder and latest reports to the Tester and notes the request', async () => {
    const { run, addTask, tasks, steps, logs, testerRequests } = setup('techlead', {
      developerFolders: { 'dev-1': 'C:\\work\\wt-1' }
    })
    addTask({
      id: 't1',
      title: 'Build API',
      description: 'Add /health and its tests.',
      status: 'review',
      developerSession: 'dev-1',
      notes: ['First report.', 'Second report.', 'Third report.', 'Fourth report.']
    })

    const answer = await run('office_request_test', { task_id: 't1', instructions: 'Try a cold database.' })

    expect(answer).toBe('Asked Tester to test task t1; the verdict will arrive with office_test_report.')
    expect(testerRequests()).toBe(1)
    expect(steps).toHaveLength(1)
    expect(steps[0]).toMatchObject({ taskId: 't1', sessionId: 'tester-1', label: 'Test request to Tester' })
    const prompt = steps[0].text
    expect(prompt).toContain('[Office] Test task t1: Build API')
    expect(prompt).toContain('Add /health and its tests.')
    expect(prompt).toContain('Developer folder: C:\\work\\wt-1')
    // Only the last three reports are context; the older one would just be noise.
    expect(prompt).not.toContain('First report.')
    expect(prompt).toContain('- Second report.')
    expect(prompt).toContain('- Fourth report.')
    expect(prompt).toContain('Try a cold database.')
    expect(prompt).toContain('Then call office_test_report with verdict pass or fail')
    expect(prompt).toContain('Do not edit code or commit.')
    expect(tasks[0].notes).toContain('Test requested from the Tester')
    expect(logs.map((entry) => entry.tool)).toEqual(['office_request_test'])
  })

  it('D120: bumps the attempt and asks the Tester to report that attempt', async () => {
    const { run, addTask, tasks, steps } = setup('techlead', { developerFolders: { 'dev-1': 'C:\\work' } })
    addTask({ id: 't1', developerSession: 'dev-1', attempt: 4 })

    await run('office_request_test', { task_id: 't1' })

    expect(tasks[0].attempt).toBe(5)
    expect(steps[0].text).toContain('This is attempt 5')
    expect(steps[0].text).toContain('pass attempt 5 to office_test_report')
  })

  it('leaves the instructions section out when none are given', async () => {
    const { run, addTask, steps } = setup('techlead', { developerFolders: { 'dev-1': 'C:\\work' } })
    addTask({ id: 't1', developerSession: 'dev-1' })

    await run('office_request_test', { task_id: 't1' })

    expect(steps[0].text).not.toContain('Instructions:')
    expect(steps[0].text).toContain('Developer folder: C:\\work')
  })

  it('refuses a task that has no developer work yet', async () => {
    const { run, addTask, steps } = setup('techlead')
    addTask({ id: 't1' })

    await expect(run('office_request_test', { task_id: 't1' })).rejects.toThrow(
      'Task t1 has no developer work to test yet.'
    )
    expect(steps).toEqual([])
  })

  it('refuses while the task or its parent is on hold for the real person', async () => {
    const { run, deps, addTask, steps } = setup('techlead', { developerFolders: { 'dev-1': 'C:\\work' } })
    addTask({ id: 'p1', origin: 'user' })
    addTask({ id: 't1', developerSession: 'dev-1', parentId: 'p1' })
    await deps.questions.raise({ task: 'p1', askedBy: 'techlead', text: 'Which port?' })

    await expect(run('office_request_test', { task_id: 't1' })).rejects.toThrow(
      "Task t1 is pending the real person's answer; resume it with office_resume_task before requesting a test."
    )
    expect(steps).toEqual([])
  })

  it("passes on the reason the Tester cannot be asked", async () => {
    const { run, addTask, steps } = setup('techlead', {
      developerFolders: { 'dev-1': 'C:\\work' },
      testerOff: 'The Tester is switched off in the office workflow.'
    })
    addTask({ id: 't1', developerSession: 'dev-1' })

    await expect(run('office_request_test', { task_id: 't1' })).rejects.toThrow(
      'The Tester is switched off in the office workflow.'
    )
    expect(steps).toEqual([])
  })

  it("refuses when the developer's folder is not known", async () => {
    const { run, addTask, steps } = setup('techlead')
    addTask({ id: 't1', developerSession: 'dev-1' })

    await expect(run('office_request_test', { task_id: 't1' })).rejects.toThrow(
      "The developer's folder is not known."
    )
    expect(steps).toEqual([])
  })
})

describe('office_test_report', () => {
  it('records a passing verdict on the task and tells the Tech Lead', async () => {
    const { run, addTask, tasks, steps, logs } = setup('tester')
    addTask({ id: 't1', status: 'review', developerSession: 'dev-1' })

    const answer = await run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'All green.' })

    expect(answer).toBe('Recorded task t1: PASS. The office was told.')
    expect(tasks[0].test).toEqual({ verdict: 'pass', summary: 'All green.', at: expect.any(Number) })
    expect(tasks[0].notes).toEqual(['Tested by Tester: PASS — All green.'])
    expect(steps).toEqual([
      {
        taskId: 't1',
        sessionId: 'lead-1',
        label: 'Tester verdict',
        text: '[Office] Tester verdict on t1: PASS\nAll green.\nYou may close the task when everything else is done.'
      }
    ])
    expect(logs.map((entry) => entry.tool)).toContain('office_test_report')
    expect(tasks[0].testerSession).toBe('tester-1')
  })

  it('asks the Tech Lead to send the failures back after a failed verdict', async () => {
    const { run, addTask, tasks, steps } = setup('tester')
    addTask({ id: 't1', status: 'review', developerSession: 'dev-1' })

    const answer = await run('office_test_report', { task_id: 't1', verdict: 'fail', summary: 'login.test.ts: expected 200, got 500.' })

    expect(answer).toBe('Recorded task t1: FAIL. The office was told.')
    expect(tasks[0].test).toMatchObject({ verdict: 'fail' })
    expect(tasks[0].notes).toEqual(['Tested by Tester: FAIL — login.test.ts: expected 200, got 500.'])
    expect(steps[0].text).toBe(
      '[Office] Tester verdict on t1: FAIL\nlogin.test.ts: expected 200, got 500.\nSend the failures to the developer and request a new test after the fix.'
    )
  })

  it('keeps the first 2000 characters of the summary and clips the note to 300', async () => {
    const { run, addTask, tasks } = setup('tester')
    addTask({ id: 't1' })
    const summary = 'x'.repeat(2500)

    await run('office_test_report', { task_id: 't1', verdict: 'pass', summary })

    expect(tasks[0].test?.summary).toHaveLength(2000)
    expect(tasks[0].notes[0]).toBe(`Tested by Tester: PASS — ${'x'.repeat(299)}…`)
  })

  it('still records the verdict when there is no Tech Lead session', async () => {
    const { run, addTask, tasks, steps } = setup('tester', { techLeadSession: null })
    addTask({ id: 't1' })

    const answer = await run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'All green.' })

    expect(answer).toBe('Recorded task t1: PASS.')
    expect(tasks[0].test).toMatchObject({ verdict: 'pass' })
    expect(steps).toEqual([])
  })

  it('still records the verdict when the Tech Lead cannot be told', async () => {
    const { run, addTask, tasks, steps } = setup('tester', { sendStepFails: true })
    addTask({ id: 't1' })

    const answer = await run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'All green.' })

    expect(answer).toBe('Recorded task t1: PASS.')
    expect(tasks[0].test).toMatchObject({ verdict: 'pass' })
    expect(steps).toEqual([])
  })

  it('rejects a summary that is empty or over the cap, and an unknown verdict', async () => {
    const { run, addTask, tasks } = setup('tester')
    addTask({ id: 't1' })

    await expect(run('office_test_report', { task_id: 't1', verdict: 'pass', summary: '   ' })).rejects.toThrow(
      '"summary" is required.'
    )
    await expect(
      run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'x'.repeat(8001) })
    ).rejects.toThrow('"summary" must be at most 8000 characters.')
    await expect(run('office_test_report', { task_id: 't1', verdict: 'maybe', summary: 'Why not.' })).rejects.toThrow(
      '"verdict" must be one of pass, fail.'
    )
    expect(tasks[0].test).toBeUndefined()
    expect(tasks[0].notes).toEqual([])
  })

  it('rejects an unknown task', async () => {
    const { run } = setup('tester')
    await expect(run('office_test_report', { task_id: 't9', verdict: 'pass', summary: 'Fine.' })).rejects.toThrow(
      'No task with id t9.'
    )
  })

  it('D114: test-only pass saves the Reports inbox and stays in review without a ticket', async () => {
    const { run, addTask, tasks, reports, questions } = setup('tester')
    addTask({
      id: 't1',
      status: 'in-progress',
      origin: 'user',
      intent: 'test',
      ownerRole: 'tester',
      testerSession: 'tester-1'
    })

    const answer = await run('office_test_report', {
      task_id: 't1',
      verdict: 'pass',
      summary: 'All acceptance criteria held.'
    })

    expect(tasks[0].status).toBe('review')
    expect(tasks[0].report).toMatchObject({ read: false })
    expect(reports).toHaveLength(1)
    expect(reports[0].markdown).toContain('# QA Build API: PASS')
    expect(reports[0].markdown).toContain('All acceptance criteria held.')
    expect(questions).toEqual([])
    expect(answer).toContain('Reports inbox updated')
    expect(answer).toContain('office_raise_question')
  })

  it('D114: test-only pass with ticketId raises a Jira go confirm to the Question hub', async () => {
    const { run, addTask, tasks, reports, questions, steps } = setup('tester')
    addTask({
      id: 't1',
      title: 'QA SHGHL-4559',
      status: 'in-progress',
      origin: 'user',
      intent: 'test',
      ownerRole: 'tester',
      ticketId: 'SHGHL-4559',
      testerSession: 'tester-1'
    })

    const answer = await run('office_test_report', {
      task_id: 't1',
      verdict: 'pass',
      summary: '## SHGHL-4559 QA Report\n\nBoth ACs passed.'
    })

    expect(tasks[0].status).toBe('pending-question')
    expect(reports[0].markdown.startsWith('## SHGHL-4559')).toBe(true)
    expect(questions).toHaveLength(1)
    expect(questions[0]).toMatchObject({
      task: 't1',
      askedBy: 'tester',
      kind: 'confirm',
      recommended: 'yes',
      text: 'Post the QA comment to Jira for SHGHL-4559?'
    })
    expect(answer).toContain('Question hub is waiting for go')
    expect(steps[0].text).toContain('Waiting for you on whether to post the Jira QA comment')
  })

  it('D114: test-only fail saves the report and stays in progress without a Jira ask', async () => {
    const { run, addTask, tasks, reports, questions } = setup('tester')
    addTask({
      id: 't1',
      status: 'in-progress',
      origin: 'user',
      intent: 'test',
      ownerRole: 'tester',
      ticketId: 'SHGHL-4559',
      testerSession: 'tester-1'
    })

    await run('office_test_report', {
      task_id: 't1',
      verdict: 'fail',
      summary: 'AC1 returned 500.'
    })

    expect(tasks[0].status).toBe('in-progress')
    expect(reports).toHaveLength(1)
    expect(questions).toEqual([])
  })

  it('D117: ticket-named Tester rebinds testerSession then files pass', async () => {
    const { run, addTask, tasks, reports, logs } = setup('tester', {
      sessionId: '8f057d50',
      sessionName: 'Tester · SHGHL-4231'
    })
    addTask({
      id: '88e081fb',
      title: 'QA SHGHL-4231',
      status: 'in-progress',
      origin: 'user',
      intent: 'test',
      ownerRole: 'tester',
      ticketId: 'SHGHL-4231',
      testerSession: '906abecb'
    })

    const answer = await run('office_test_report', {
      task_id: '88e081fb',
      verdict: 'pass',
      summary: '# QA SHGHL-4231: PASS\n\n5/5.'
    })

    expect(tasks[0].testerSession).toBe('8f057d50')
    expect(tasks[0].test?.verdict).toBe('pass')
    expect(reports).toHaveLength(1)
    expect(answer).toContain('Reports inbox updated')
    expect(logs.some((entry) => entry.tool === 'office_tester_claim')).toBe(true)
  })

  it('D117: refuses reclaim when the session name does not match the ticket', async () => {
    const { run, addTask, tasks } = setup('tester', {
      sessionId: 'other-tester',
      sessionName: 'Tester'
    })
    addTask({
      id: 't1',
      status: 'in-progress',
      intent: 'test',
      ownerRole: 'tester',
      ticketId: 'SHGHL-4231',
      testerSession: '906abecb'
    })

    await expect(
      run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'ok' })
    ).rejects.toThrow(/bound to another Tester session/)
    expect(tasks[0].testerSession).toBe('906abecb')
    expect(tasks[0].test).toBeUndefined()
  })

  it('D117: reclaim when the bound Tester session is gone', async () => {
    const { run, addTask, tasks } = setup('tester', {
      sessionId: 'live-tester',
      sessionName: 'Tester',
      testerSessionExists: () => false
    })
    addTask({
      id: 't1',
      status: 'in-progress',
      intent: 'test',
      ownerRole: 'tester',
      ticketId: 'SHGHL-4231',
      testerSession: 'dead-tester'
    })

    await run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'ok' })
    expect(tasks[0].testerSession).toBe('live-tester')
    expect(tasks[0].test?.verdict).toBe('pass')
  })

  it('D120: a handled test-verdict flow skips the Tech Lead step', async () => {
    const events: OfficeFlowEvent[] = []
    const { run, addTask, steps } = setup('tester', {
      flowEvent: async (event) => {
        events.push(event)
        return { handled: true, text: 'The app sent the failures to the developer.' }
      }
    })
    // A build task (no intent 'test', no Tester owner) is what the auto flow may route on.
    addTask({ id: 't1', status: 'review', developerSession: 'dev-1' })

    const answer = await run('office_test_report', { task_id: 't1', verdict: 'fail', summary: 'One red.' })

    expect(events).toEqual([{ kind: 'test-verdict', taskId: 't1', verdict: 'fail', summary: 'One red.' }])
    expect(steps).toEqual([])
    expect(answer).toBe('Recorded task t1: FAIL. The app sent the failures to the developer.')
  })

  it('D121: a handled test-only PASS flow skips the Jira go and the close', async () => {
    const events: OfficeFlowEvent[] = []
    const { run, addTask, tasks, questions, steps, reports } = setup('tester', {
      jiraEnabled: () => true,
      flowEvent: async (event) => {
        events.push(event)
        return { handled: true, text: 'The app asked you to approve.' }
      }
    })
    addTask({
      id: 't1',
      status: 'in-progress',
      origin: 'user',
      intent: 'test',
      ownerRole: 'tester',
      ticketId: 'SHGHL-1',
      testerSession: 'tester-1'
    })

    const answer = await run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'All good.' })

    expect(events).toEqual([{ kind: 'test-verdict', taskId: 't1', verdict: 'pass', summary: 'All good.' }])
    expect(questions).toEqual([])
    expect(steps).toEqual([])
    expect(reports).toHaveLength(1)
    expect(tasks[0].status).toBe('review')
    expect(answer).toBe('Recorded task t1: PASS. The app asked you to approve.')
  })

  it('D121: an unhandled test-only PASS flow keeps the Jira go question', async () => {
    const { run, addTask, questions } = setup('tester', {
      jiraEnabled: () => true,
      flowEvent: async () => ({ handled: false, text: 'Not mine.' })
    })
    addTask({
      id: 't1',
      status: 'in-progress',
      origin: 'user',
      intent: 'test',
      ownerRole: 'tester',
      ticketId: 'SHGHL-1',
      testerSession: 'tester-1'
    })

    await run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'All good.' })

    expect(questions).toHaveLength(1)
  })

  it('D120: a ticket PASS with no Jira guide closes the task and asks nobody', async () => {
    const { run, addTask, tasks, questions, steps, reports } = setup('tester', { jiraEnabled: () => false })
    addTask({
      id: 't1',
      status: 'in-progress',
      origin: 'user',
      intent: 'test',
      ownerRole: 'tester',
      ticketId: 'SHGHL-1',
      testerSession: 'tester-1'
    })

    const answer = await run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'All good.' })

    expect(questions).toEqual([])
    expect(reports).toHaveLength(1)
    expect(tasks[0].status).toBe('done')
    expect(tasks[0].notes).toContain('Closed: test-only PASS, report in the Reports inbox')
    expect(steps).toEqual([])
    expect(answer).toContain('Test-only PASS closed the task')
  })

  it('D120: with Jira on a ticket PASS still raises the D114 go confirm', async () => {
    const absent = setup('tester')
    absent.addTask({
      id: 't1',
      status: 'in-progress',
      origin: 'user',
      intent: 'test',
      ownerRole: 'tester',
      ticketId: 'SHGHL-1',
      testerSession: 'tester-1'
    })
    await absent.run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'All good.' })
    expect(absent.questions).toHaveLength(1)
    expect(absent.questions[0]).toMatchObject({ kind: 'confirm', text: 'Post the QA comment to Jira for SHGHL-1?' })
    expect(absent.tasks[0].status).toBe('pending-question')

    const on = setup('tester', { jiraEnabled: () => true })
    on.addTask({
      id: 't1',
      status: 'in-progress',
      origin: 'user',
      intent: 'test',
      ownerRole: 'tester',
      ticketId: 'SHGHL-1',
      testerSession: 'tester-1'
    })
    await on.run('office_test_report', { task_id: 't1', verdict: 'pass', summary: 'All good.' })
    expect(on.questions).toHaveLength(1)
    expect(on.tasks[0].status).toBe('pending-question')
  })

  it('D120: a pass must cover every acceptance criterion', async () => {
    const { run, addTask, tasks } = setup('tester')
    addTask({ id: 't1', status: 'review', developerSession: 'dev-1', acceptance: ['Answers 200', 'Logs the request'] })

    await expect(
      run('office_test_report', {
        task_id: 't1',
        verdict: 'pass',
        summary: 'Only the endpoint.',
        criteria: [{ index: 0, pass: true, note: '200 seen.' }]
      })
    ).rejects.toThrow('A pass needs every acceptance criterion passing: missing/failing #1.')
    expect(tasks[0].test).toBeUndefined()

    await run('office_test_report', {
      task_id: 't1',
      verdict: 'pass',
      summary: 'Both held.',
      criteria: [
        { index: 0, pass: true, note: ' 200 seen. ' },
        { index: 1, pass: true, note: 'Request logged.' }
      ],
      commands: [{ command: ' npm test ', exitCode: 0 }]
    })

    expect(tasks[0].test?.criteria).toEqual([
      { index: 0, pass: true, note: '200 seen.' },
      { index: 1, pass: true, note: 'Request logged.' }
    ])
    expect(tasks[0].test?.commands).toEqual([{ command: 'npm test', exitCode: 0 }])
  })

  it('D120: a fail verdict needs no criteria', async () => {
    const { run, addTask, tasks } = setup('tester')
    addTask({ id: 't1', status: 'review', developerSession: 'dev-1', acceptance: ['Answers 200', 'Logs the request'] })

    await run('office_test_report', { task_id: 't1', verdict: 'fail', summary: 'The endpoint returns 500.' })

    expect(tasks[0].test).toMatchObject({ verdict: 'fail' })
    expect(tasks[0].test?.criteria).toBeUndefined()
    expect(tasks[0].test?.commands).toBeUndefined()
  })
})
