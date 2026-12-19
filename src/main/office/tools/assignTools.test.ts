// The Office assignment tools (D104, D105, D106, D119, D120): handing a task to a developer, with or without creating one.

import { afterEach, describe, expect, it } from 'vitest'
import { setAskWaitMs } from '../officeTools'
import { setup } from './testHelpers'

afterEach(() => {
  setAskWaitMs()
})

describe('office_assign', () => {
  it('assigns the task and records the brief as the task step', async () => {
    const { run, addTask, addDeveloper, tasks, steps, prompts, logs } = setup('techlead')
    addTask({ id: 't1', title: 'Build API', description: 'Add a /health endpoint.' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })

    const answer = await run('office_assign', {
      task_id: 't1',
      developer: 'Alice',
      instructions: 'Use Express.'
    })

    expect(answer).toBe('Assigned task t1 to Alice (session dev-1).')
    expect(tasks[0].status).toBe('assigned')
    expect(tasks[0].developerSession).toBe('dev-1')
    expect(prompts).toEqual([])
    expect(steps).toHaveLength(1)
    expect(steps[0].taskId).toBe('t1')
    expect(steps[0].sessionId).toBe('dev-1')
    expect(steps[0].label).toBe('Assignment to Alice')
    expect(steps[0].text).toContain('t1')
    expect(steps[0].text).toContain('Build API')
    expect(steps[0].text).toContain('Add a /health endpoint.')
    expect(steps[0].text).toContain('Use Express.')
    expect(steps[0].text).toContain(
      'Report progress and the result with the office_report tool; ask the Tech Lead with office_ask when blocked, never the user.'
    )
    // D105: the developer knows a pause means stop, not spend more.
    expect(steps[0].text).toContain('If the office pauses this task (budget, usage limit or an app restart), stop and wait for the person.')
    expect(logs.map((entry) => entry.tool)).toEqual(['office_assign'])
  })

  it('D120: bumps the dispatch attempt and the brief names it', async () => {
    const { run, addTask, addDeveloper, tasks, steps } = setup('techlead')
    addTask({ id: 't1', attempt: 2 })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })

    await run('office_assign', { task_id: 't1', developer: 'Alice' })

    expect(tasks[0].attempt).toBe(3)
    expect(steps[0].text).toContain('(attempt 3)')
    expect(steps[0].text).toContain('pass attempt 3 to office_report')
  })

  it('D120: logs the task id with office_assign and office_report', async () => {
    const assign = setup('techlead')
    assign.addTask({ id: 't1' })
    assign.addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })

    await assign.run('office_assign', { task_id: 't1', developer: 'Alice' })

    expect(assign.logs.find((entry) => entry.tool === 'office_assign')?.taskId).toBe('t1')

    const report = setup('developer')
    report.addTask({ id: 't2', status: 'assigned', developerSession: 'dev-1' })

    await report.run('office_report', { task_id: 't2', status: 'in-progress', message: 'Half done.' })

    expect(report.logs.find((entry) => entry.tool === 'office_report')?.taskId).toBe('t2')
  })

  it('refuses a backlog task and a paused task: the person starts and continues those', async () => {
    const { run, addTask, addDeveloper, tasks, steps } = setup('techlead')
    addTask({ id: 't1', status: 'backlog' })
    addTask({ id: 't2', paused: { reason: 'quota', at: 5 } })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })

    await expect(run('office_assign', { task_id: 't1', developer: 'Alice' })).rejects.toThrow(
      'Task t1 is in the backlog; the person starts it.'
    )
    await expect(run('office_assign', { task_id: 't2', developer: 'Alice' })).rejects.toThrow(
      'Task t2 is paused (quota): the person must press Continue first.'
    )
    expect(tasks[0].status).toBe('backlog')
    expect(tasks[1].status).toBe('planning')
    expect(steps).toEqual([])
  })

  it('refuses a sub-task whose parent is paused', async () => {
    const { run, addTask, addDeveloper, tasks, steps } = setup('techlead')
    addTask({ id: 'p1', origin: 'user', paused: { reason: 'budget', at: 5 } })
    addTask({ id: 't1', parentId: 'p1' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })

    await expect(run('office_assign', { task_id: 't1', developer: 'Alice' })).rejects.toThrow(
      'Task p1 is paused (budget): the person must press Continue first.'
    )
    expect(tasks[1].status).toBe('planning')
    expect(steps).toEqual([])
  })

  it('tells the model in the tool descriptions that the person owns the backlog and a pause', () => {
    const { tools } = setup('techlead')
    const assign = tools.find((tool) => tool.name === 'office_assign')
    const create = tools.find((tool) => tool.name === 'office_create_developer')
    const status = tools.find((tool) => tool.name === 'office_set_task_status')
    expect(assign?.description).toContain('backlog')
    expect(assign?.description).toContain('paused')
    expect(create?.description).toContain('backlog')
    expect(status?.description).toContain('only the person moves a task to the backlog')
  })

  it('refuses to assign a task whose question is pending by title', async () => {
    const { run, deps, addTask, addDeveloper, tasks, steps } = setup('techlead')
    addTask({ id: 't1', title: 'Build API' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })
    await deps.questions.raise({ task: 'Build API', askedBy: 'techlead', text: 'Which port?' })

    await expect(run('office_assign', { task_id: 't1', developer: 'Alice' })).rejects.toThrow(
      'Task t1 is pending the real person\'s answer'
    )
    expect(tasks[0].status).toBe('planning')
    expect(steps).toEqual([])
  })

  it('refuses to assign a task whose question is pending by id', async () => {
    const { run, deps, addTask, addDeveloper, tasks, steps } = setup('techlead')
    addTask({ id: 't1', title: 'Build API' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })
    await deps.questions.raise({ task: 't1', askedBy: 'techlead', text: 'Which port?' })

    await expect(run('office_assign', { task_id: 't1', developer: 'Alice' })).rejects.toThrow('pending')
    expect(tasks[0].status).toBe('planning')
    expect(steps).toEqual([])
  })

  it('refuses to assign a sub-task whose parent waits for the real person', async () => {
    const { run, deps, addTask, addDeveloper, tasks, steps } = setup('techlead')
    addTask({ id: 'p1', origin: 'user' })
    addTask({ id: 't1', parentId: 'p1' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })
    await deps.questions.raise({ task: 'p1', askedBy: 'techlead', text: 'Which port?' })

    await expect(run('office_assign', { task_id: 't1', developer: 'Alice' })).rejects.toThrow('pending')
    expect(tasks[1].status).toBe('planning')
    expect(steps).toEqual([])
  })

  it('refuses an unknown developer with a plain message', async () => {
    const { run, addTask, tasks } = setup('techlead')
    addTask({ id: 't1' })

    await expect(run('office_assign', { task_id: 't1', developer: 'Ghost' })).rejects.toThrow(
      "No single developer matches 'Ghost'."
    )
    expect(tasks[0].status).toBe('planning')
  })

  it('refuses to assign a task blocked by unfinished dependencies', async () => {
    const { run, addTask, addDeveloper, tasks, steps } = setup('techlead')
    addTask({ id: 't1', dependsOn: ['t0', 't2'] })
    addTask({ id: 't0', status: 'done' })
    addTask({ id: 't2', status: 'review' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })

    await expect(run('office_assign', { task_id: 't1', developer: 'Alice' })).rejects.toThrow(
      'Task t1 is blocked by t2: finish those first.'
    )
    expect(tasks[0].status).toBe('planning')
    expect(steps).toEqual([])
  })

  it('assigns a task whose dependencies are all done', async () => {
    const { run, addTask, addDeveloper, tasks } = setup('techlead')
    addTask({ id: 't1', dependsOn: ['t0'] })
    addTask({ id: 't0', status: 'done' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })

    await run('office_assign', { task_id: 't1', developer: 'Alice' })

    expect(tasks[0].status).toBe('assigned')
  })

  it('refuses to assign while the plan has not been approved, when plan approval is on', async () => {
    const { run, addTask, addDeveloper, tasks, steps } = setup('techlead', { approvePlan: true })
    addTask({ id: 't1' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })

    await expect(run('office_assign', { task_id: 't1', developer: 'Alice' })).rejects.toThrow(
      "Task t1 waits for the person's approval of the plan: send it with office_submit_plan and wait."
    )
    expect(tasks[0].status).toBe('planning')
    expect(steps).toEqual([])
  })

  it('assigns without an approved plan when plan approval is off', async () => {
    const { run, addTask, addDeveloper, tasks } = setup('techlead')
    addTask({ id: 't1' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })

    await run('office_assign', { task_id: 't1', developer: 'Alice' })

    expect(tasks[0].status).toBe('assigned')
  })

  it('refuses a sub-task when neither it nor its parent has an approved plan', async () => {
    const { run, addTask, addDeveloper, tasks } = setup('techlead', { approvePlan: true })
    addTask({ id: 'p1', origin: 'user', plan: { text: 'Parent plan.', at: 1, status: 'waiting' } })
    addTask({ id: 't1', parentId: 'p1' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })

    await expect(run('office_assign', { task_id: 't1', developer: 'Alice' })).rejects.toThrow(
      "Task t1 waits for the person's approval of the plan"
    )
    expect(tasks[1].status).toBe('planning')
  })

  it('assigns a sub-task with no plan of its own once the parent plan is approved', async () => {
    const { run, addTask, addDeveloper, tasks } = setup('techlead', { approvePlan: true })
    addTask({ id: 'p1', origin: 'user', plan: { text: 'Parent plan.', at: 1, status: 'approved' } })
    addTask({ id: 't1', parentId: 'p1' })
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'idle' })

    await run('office_assign', { task_id: 't1', developer: 'Alice' })

    expect(tasks[1].status).toBe('assigned')
  })
})

describe('office_assign_developer', () => {
  it('creates a developer and assigns the task in one call', async () => {
    const { run, addTask, tasks, steps, createdDevelopers, developers, logs } = setup('techlead')
    addTask({ id: 't1', title: 'Build API' })

    const answer = await run('office_assign_developer', {
      task_id: 't1',
      name: 'Bob',
      instructions: 'Use Express.'
    })

    expect(answer).toContain('Developer Bob · t1 created (session dev-1).')
    expect(answer).toContain('Assigned task t1 to Bob · t1.')
    expect(createdDevelopers).toEqual([{ name: 'Bob · t1', taskId: 't1' }])
    expect(developers.map((developer) => developer.name)).toEqual(['Bob · t1'])
    expect(tasks[0].status).toBe('assigned')
    expect(tasks[0].developerSession).toBe('dev-1')
    expect(steps).toHaveLength(1)
    expect(steps[0]).toMatchObject({ taskId: 't1', sessionId: 'dev-1', label: 'Assignment to Bob · t1' })
    expect(steps[0].text).toContain('Use Express.')
    expect(logs.map((entry) => entry.tool)).toEqual(['office_assign_developer', 'office_assign_developer'])
  })

  it('D120: stores acceptance criteria and bumps the attempt', async () => {
    const { run, addTask, tasks, steps } = setup('techlead')
    addTask({ id: 't1' })

    await run('office_assign_developer', {
      task_id: 't1',
      name: 'Bob',
      acceptance: [' Answers 200 ', '', 'Logs the request']
    })

    expect(tasks[0].acceptance).toEqual(['Answers 200', 'Logs the request'])
    expect(tasks[0].attempt).toBe(1)
    expect(steps[0].text).toContain('(attempt 1)')
    expect(steps[0].text).toContain('pass attempt 1 to office_report')
  })

  it('D120: refuses too many or too long acceptance criteria before creating a developer', async () => {
    const { run, addTask, createdDevelopers, tasks } = setup('techlead')
    addTask({ id: 't1' })

    await expect(
      run('office_assign_developer', {
        task_id: 't1',
        name: 'Bob',
        acceptance: Array.from({ length: 21 }, (_, index) => `Criterion ${String(index)}`)
      })
    ).rejects.toThrow('"acceptance" must have at most 20 criteria.')
    await expect(
      run('office_assign_developer', { task_id: 't1', name: 'Bob', acceptance: ['x'.repeat(301)] })
    ).rejects.toThrow('Each acceptance criterion must be at most 300 characters.')
    expect(createdDevelopers).toEqual([])
    expect(tasks[0].status).toBe('planning')
  })

  it('D120: queues the work instead of creating a developer when all slots are busy', async () => {
    const { run, addTask, tasks, steps, createdDevelopers } = setup('techlead', { developerSlotFree: () => false })
    addTask({ id: 't1' })

    const answer = await run('office_assign_developer', { task_id: 't1', name: 'Bob' })

    expect(createdDevelopers).toEqual([])
    expect(steps).toEqual([])
    expect(tasks[0].status).toBe('assigned')
    expect(tasks[0].queuedDeveloper).toMatchObject({ name: 'Bob' })
    expect(tasks[0].notes).toEqual(['Queued: waiting for a free developer slot'])
    expect(answer).toContain('is queued for Bob')
  })

  it('passes repo_id and agent to the developer', async () => {
    const { run, addTask, createdDevelopers } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' }
      ]
    })
    addTask({ id: 't1', repoId: 'repo-b' })

    await run('office_assign_developer', { task_id: 't1', name: 'Bob', repo_id: 'repo-b', agent: 'opencode' })

    expect(createdDevelopers).toEqual([{ name: 'Bob · t1', repoId: 'repo-b', agent: 'opencode', taskId: 't1' }])
  })

  it('rejects an unknown agent before creating anything', async () => {
    const { run, addTask, createdDevelopers, tasks } = setup('techlead')
    addTask({ id: 't1' })

    await expect(
      run('office_assign_developer', { task_id: 't1', name: 'Bob', agent: 'gemini' })
    ).rejects.toThrow('"agent" must be one of claude, opencode, cursor.')
    expect(createdDevelopers).toEqual([])
    expect(tasks[0].status).toBe('planning')
  })

  it('D106: refuses a task across several repos without repo_id, before creating a developer', async () => {
    const { run, addTask, createdDevelopers, tasks } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' }
      ]
    })
    addTask({ id: 't1', repoIds: ['repo-a', 'repo-b'] })

    await expect(run('office_assign_developer', { task_id: 't1', name: 'Bob' })).rejects.toThrow(
      'Task t1 spans several repositories (repo-a, repo-b): pass repo_id to say which one this developer works in.'
    )
    expect(createdDevelopers).toEqual([])
    expect(tasks[0].status).toBe('planning')
  })

  it('runs the office_assign checks before creating a developer', async () => {
    const backlog = setup('techlead')
    backlog.addTask({ id: 't1', status: 'backlog' })
    await expect(backlog.run('office_assign_developer', { task_id: 't1', name: 'Bob' })).rejects.toThrow(
      'Task t1 is in the backlog; the person starts it.'
    )
    expect(backlog.createdDevelopers).toEqual([])

    const paused = setup('techlead')
    paused.addTask({ id: 't2', paused: { reason: 'quota', at: 5 } })
    await expect(paused.run('office_assign_developer', { task_id: 't2', name: 'Bob' })).rejects.toThrow(
      'Task t2 is paused (quota): the person must press Continue first.'
    )
    expect(paused.createdDevelopers).toEqual([])

    const held = setup('techlead')
    held.addTask({ id: 't3' })
    await held.deps.questions.raise({ task: 't3', askedBy: 'techlead', text: 'Which port?' })
    await expect(held.run('office_assign_developer', { task_id: 't3', name: 'Bob' })).rejects.toThrow(
      "Task t3 is pending the real person's answer; resume it with office_resume_task before assigning it."
    )
    expect(held.createdDevelopers).toEqual([])

    const blocked = setup('techlead')
    blocked.addTask({ id: 't4', dependsOn: ['t0'] })
    blocked.addTask({ id: 't0', status: 'in-progress' })
    await expect(blocked.run('office_assign_developer', { task_id: 't4', name: 'Bob' })).rejects.toThrow(
      'Task t4 is blocked by t0: finish those first.'
    )
    expect(blocked.createdDevelopers).toEqual([])

    const plan = setup('techlead', { approvePlan: true })
    plan.addTask({ id: 't5' })
    await expect(plan.run('office_assign_developer', { task_id: 't5', name: 'Bob' })).rejects.toThrow(
      "Task t5 waits for the person's approval of the plan"
    )
    expect(plan.createdDevelopers).toEqual([])
  })

  it('says plainly that the developer was created when only the assignment failed', async () => {
    const { run, addTask, createdDevelopers, developers, tasks } = setup('techlead', { sendStepFails: true })
    addTask({ id: 't1' })

    const answer = await run('office_assign_developer', { task_id: 't1', name: 'Bob' })

    expect(answer).toContain('Developer Bob · t1 (session dev-1) was created')
    expect(answer).toContain('assigning task t1 failed: session is closed')
    expect(answer).toContain('Use office_assign with "Bob · t1" to finish it.')
    expect(createdDevelopers).toHaveLength(1)
    expect(developers.map((developer) => developer.name)).toEqual(['Bob · t1'])
    // The task is assigned in the store, but the developer never got its brief: the Tech Lead must finish it.
    expect(tasks[0].status).toBe('assigned')
  })

  it('is Tech Lead only', async () => {
    const { run, addTask } = setup('ba')
    addTask({ id: 't1' })
    await expect(run('office_assign_developer', { task_id: 't1', name: 'Bob' })).rejects.toThrow(
      'No tool office_assign_developer'
    )
  })
})
