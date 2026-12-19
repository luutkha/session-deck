// The Tech Lead's own tools (D104, D105, D106, D119, D120, D122): the task, the developer, the repos and the status, in one suite.

import { afterEach, describe, expect, it } from 'vitest'
import { setAskWaitMs } from '../officeTools'
import { setup } from './testHelpers'

afterEach(() => {
  setAskWaitMs()
})

describe('tech lead task and developer tools', () => {
  it('creates a task in planning and returns its id', async () => {
    const { run, tasks } = setup('techlead')
    const answer = await run('office_create_task', { title: ' Build API ', description: ' Add it. ' })

    expect(answer).toBe('Created task t1 (planning).')
    expect(tasks[0]).toMatchObject({
      id: 't1',
      title: 'Build API',
      description: 'Add it.',
      status: 'planning',
      origin: 'techlead'
    })
  })

  it('creates a sub-task with its parent and the parent repo by default', async () => {
    const { run, addTask, tasks } = setup('techlead', { repos: [{ id: 'repo-a', name: 'Repo A', path: 'C:\\a' }] })
    addTask({ id: 'p1', origin: 'user', repoId: 'repo-a' })

    await run('office_create_task', { title: 'Sub', description: 'Do it.', parent_id: 'p1' })

    expect(tasks[1]).toMatchObject({ origin: 'techlead', parentId: 'p1', repoId: 'repo-a' })
  })

  it('lets an explicit repo_id win over the parent repo', async () => {
    const { run, addTask, tasks } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' }
      ]
    })
    addTask({ id: 'p1', origin: 'user', repoId: 'repo-a' })

    await run('office_create_task', { title: 'Sub', description: 'Do it.', parent_id: 'p1', repo_id: 'repo-b' })

    expect(tasks[1].repoId).toBe('repo-b')
  })

  it('saves every repo of a task that spans several, with repo_id first and no repeats', async () => {
    const { run, tasks } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' }
      ]
    })

    await run('office_create_task', {
      title: 'Big change',
      description: 'Both sides.',
      repo_id: 'repo-b',
      repo_ids: ['repo-a', 'repo-b', 'repo-b']
    })

    expect(tasks[0]).toMatchObject({ repoId: 'repo-b', repoIds: ['repo-b', 'repo-a'] })
  })

  it('takes the first repo_ids entry as the task repo when none is named', async () => {
    const { run, tasks } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' }
      ]
    })

    await run('office_create_task', { title: 'Big change', description: 'Both sides.', repo_ids: ['repo-b', 'repo-a'] })

    expect(tasks[0]).toMatchObject({ repoId: 'repo-b', repoIds: ['repo-b', 'repo-a'] })
  })

  it('rejects a repo_ids entry that is not an office repo, a bad list and a repo_id outside it', async () => {
    const { run, tasks } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' },
        { id: 'repo-c', name: 'Repo C', path: 'C:\\c' }
      ]
    })

    await expect(
      run('office_create_task', { title: 'Sub', description: 'Do it.', repo_ids: ['repo-a', 'nope'] })
    ).rejects.toThrow('No repo with id nope; choose one of repo-a, repo-b, repo-c.')
    await expect(run('office_create_task', { title: 'Sub', description: 'Do it.', repo_ids: 'repo-a' })).rejects.toThrow(
      '"repo_ids" must be a list of repo ids.'
    )
    await expect(
      run('office_create_task', { title: 'Sub', description: 'Do it.', repo_id: 'repo-c', repo_ids: ['repo-a', 'repo-b'] })
    ).rejects.toThrow('repo_id repo-c must be one of repo_ids (repo-a, repo-b).')
    expect(tasks).toEqual([])
  })

  it("inherits its parent's several repos for a sub-task", async () => {
    const { run, addTask, tasks } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' }
      ]
    })
    addTask({ id: 'p1', origin: 'user', repoId: 'repo-a', repoIds: ['repo-a', 'repo-b'] })

    await run('office_create_task', { title: 'Sub', description: 'Do it.', parent_id: 'p1' })

    expect(tasks[1]).toMatchObject({ parentId: 'p1', repoId: 'repo-a', repoIds: ['repo-a', 'repo-b'] })
  })

  it("lets explicit repo_ids win over the parent's several repos", async () => {
    const { run, addTask, tasks } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' }
      ]
    })
    addTask({ id: 'p1', origin: 'user', repoId: 'repo-a', repoIds: ['repo-a', 'repo-b'] })

    await run('office_create_task', { title: 'Sub', description: 'Do it.', parent_id: 'p1', repo_ids: ['repo-b'] })

    expect(tasks[1]).toMatchObject({ repoId: 'repo-b', repoIds: ['repo-b'] })
  })

  it('rejects an unknown parent or repo', async () => {
    const { run, tasks } = setup('techlead', { repos: [{ id: 'repo-a', name: 'Repo A', path: 'C:\\a' }] })

    await expect(run('office_create_task', { title: 'Sub', description: 'Do it.', parent_id: 't9' })).rejects.toThrow(
      'No task with id t9.'
    )
    await expect(run('office_create_task', { title: 'Sub', description: 'Do it.', repo_id: 'nope' })).rejects.toThrow(
      'No repo with id nope; choose one of repo-a.'
    )
    expect(tasks).toEqual([])
  })

  it('records the dependencies and says how many are not done', async () => {
    const { run, addTask, tasks } = setup('techlead')
    addTask({ id: 'd0', status: 'done' })
    addTask({ id: 'd1', status: 'in-progress' })

    const answer = await run('office_create_task', {
      title: 'Sub',
      description: 'Do it.',
      depends_on: ['d0', 'd1', 'd1']
    })

    expect(answer).toBe('Created task t1 (planning); blocked by 1: d1.')
    expect(tasks[2].dependsOn).toEqual(['d0', 'd1'])
  })

  it('rejects a depends_on id that names no task', async () => {
    const { run, tasks } = setup('techlead')

    await expect(
      run('office_create_task', { title: 'Sub', description: 'Do it.', depends_on: ['t9'] })
    ).rejects.toThrow('Unknown task id t9 in depends_on.')
    expect(tasks).toEqual([])
  })

  it('D120: validates acceptance criteria and trims them', async () => {
    const { run, tasks } = setup('techlead')

    await expect(
      run('office_create_task', {
        title: 'Sub',
        description: 'Do it.',
        acceptance: Array.from({ length: 21 }, (_, index) => `Criterion ${String(index)}`)
      })
    ).rejects.toThrow('"acceptance" must have at most 20 criteria.')
    await expect(
      run('office_create_task', { title: 'Sub', description: 'Do it.', acceptance: ['x'.repeat(301)] })
    ).rejects.toThrow('Each acceptance criterion must be at most 300 characters.')
    expect(tasks).toEqual([])

    await run('office_create_task', {
      title: 'Sub',
      description: 'Do it.',
      acceptance: [' Answers 200 ', '', '   ', 'Logs the request']
    })
    expect(tasks[0].acceptance).toEqual(['Answers 200', 'Logs the request'])
  })

  it('D120: refuses a new developer when all developer slots are busy', async () => {
    const { run, createdDevelopers } = setup('techlead', { developerSlotFree: () => false })

    await expect(run('office_create_developer', { name: 'Bob' })).rejects.toThrow('All developer slots are busy')
    expect(createdDevelopers).toEqual([])
  })

  it('creates a developer with an optional cwd and returns its session', async () => {
    const { run, createdDevelopers } = setup('techlead')
    const answer = await run('office_create_developer', { name: 'Bob', cwd: 'C:\\work' })

    expect(answer).toBe('Developer Bob created (session dev-1).')
    expect(createdDevelopers).toEqual([{ name: 'Bob', cwd: 'C:\\work' }])
  })

  it('gives a developer its own new worktree of the named repo', async () => {
    const { run, createdDevelopers } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' }
      ]
    })

    const answer = await run('office_create_developer', { name: 'Bob', repo_id: 'repo-b' })

    expect(createdDevelopers[0]).toEqual({ name: 'Bob', repoId: 'repo-b' })
    expect(answer).toContain('new worktree of Repo B')
    expect(answer).toContain('its own branch')
  })

  it("uses the task's repo when no repo_id is given", async () => {
    const { run, addTask, createdDevelopers } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' }
      ]
    })
    addTask({ id: 't1', repoId: 'repo-b' })

    await run('office_create_developer', { name: 'Bob', task_id: 't1' })

    expect(createdDevelopers[0]).toEqual({ name: 'Bob · t1', repoId: 'repo-b', taskId: 't1' })
  })

  it('uses the only repo of a task saved with repoIds', async () => {
    const { run, addTask, createdDevelopers } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' }
      ]
    })
    addTask({ id: 't1', repoIds: ['repo-b'] })

    await run('office_create_developer', { name: 'Bob', task_id: 't1' })

    expect(createdDevelopers[0]).toEqual({ name: 'Bob · t1', repoId: 'repo-b', taskId: 't1' })
  })

  it('refuses a developer for a task across several repos until repo_id says which one', async () => {
    const { run, addTask, createdDevelopers } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' }
      ]
    })
    addTask({ id: 't1', repoIds: ['repo-a', 'repo-b'] })

    await expect(run('office_create_developer', { name: 'Bob', task_id: 't1' })).rejects.toThrow(
      'Task t1 spans several repositories (repo-a, repo-b): pass repo_id to say which one this developer works in.'
    )
    expect(createdDevelopers).toEqual([])

    await run('office_create_developer', { name: 'Bob', task_id: 't1', repo_id: 'repo-b' })

    expect(createdDevelopers[0]).toEqual({ name: 'Bob · t1', repoId: 'repo-b', taskId: 't1' })
  })

  it("refuses a repo_id that is not one of the task's repositories", async () => {
    const { run, addTask, createdDevelopers } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' },
        { id: 'repo-c', name: 'Repo C', path: 'C:\\c' }
      ]
    })
    addTask({ id: 't1', repoIds: ['repo-a', 'repo-b'] })

    await expect(
      run('office_create_developer', { name: 'Bob', task_id: 't1', repo_id: 'repo-c' })
    ).rejects.toThrow("Repo repo-c is not one of task t1's repositories (repo-a, repo-b).")
    expect(createdDevelopers).toEqual([])
  })

  it('uses the only repo when no repo_id and no task repo are given', async () => {
    const { run, createdDevelopers } = setup('techlead', {
      repos: [{ id: 'repo-a', name: 'Repo A', path: 'C:\\a' }]
    })

    await run('office_create_developer', { name: 'Bob' })

    expect(createdDevelopers[0]).toEqual({ name: 'Bob', repoId: 'repo-a' })
  })

  it('leaves the repo unset when several exist and none is named', async () => {
    const { run, createdDevelopers } = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\b' }
      ]
    })

    const answer = await run('office_create_developer', { name: 'Bob' })

    expect(createdDevelopers[0]).toEqual({ name: 'Bob' })
    expect(answer).toBe('Developer Bob created (session dev-1).')
  })

  it('passes both repo_id and worktree_id; the existing worktree wins in the service', async () => {
    const { run, createdDevelopers } = setup('techlead', {
      repos: [{ id: 'repo-a', name: 'Repo A', path: 'C:\\a' }]
    })

    const answer = await run('office_create_developer', { name: 'Bob', repo_id: 'repo-a', worktree_id: 'wt-1' })

    expect(createdDevelopers[0]).toEqual({ name: 'Bob', worktreeId: 'wt-1', repoId: 'repo-a' })
    expect(answer).toBe('Developer Bob created (session dev-1).')
  })

  it('rejects an unknown repo or task for a developer', async () => {
    const { run, createdDevelopers } = setup('techlead', { repos: [{ id: 'repo-a', name: 'Repo A', path: 'C:\\a' }] })

    await expect(run('office_create_developer', { name: 'Bob', repo_id: 'nope' })).rejects.toThrow(
      'No repo with id nope; choose one of repo-a.'
    )
    await expect(run('office_create_developer', { name: 'Bob', task_id: 't9' })).rejects.toThrow('No task with id t9.')
    expect(createdDevelopers).toEqual([])
  })

  it('refuses to create a developer for a backlog or paused task, or a sub-task of a paused one', async () => {
    const { run, addTask, createdDevelopers } = setup('techlead')
    addTask({ id: 't1', status: 'backlog' })
    addTask({ id: 't2', paused: { reason: 'restart', at: 5 } })
    addTask({ id: 'p1', origin: 'user', paused: { reason: 'quota', at: 5 } })
    addTask({ id: 't3', parentId: 'p1' })

    await expect(run('office_create_developer', { name: 'Bob', task_id: 't1' })).rejects.toThrow(
      'Task t1 is in the backlog; the person starts it.'
    )
    await expect(run('office_create_developer', { name: 'Bob', task_id: 't2' })).rejects.toThrow(
      'Task t2 is paused (restart): the person must press Continue first.'
    )
    await expect(run('office_create_developer', { name: 'Bob', task_id: 't3' })).rejects.toThrow(
      'Task p1 is paused (quota): the person must press Continue first.'
    )
    expect(createdDevelopers).toEqual([])
  })

  it('requires task_id and an approved plan while plan approval is on', async () => {
    const { run, addTask, createdDevelopers } = setup('techlead', { approvePlan: true })
    addTask({ id: 't1' })

    await expect(run('office_create_developer', { name: 'Bob' })).rejects.toThrow(
      '"task_id" is required while the person approves plans'
    )
    await expect(run('office_create_developer', { name: 'Bob', task_id: 't1' })).rejects.toThrow(
      "Task t1 waits for the person's approval of the plan"
    )
    expect(createdDevelopers).toEqual([])

    addTask({ id: 't2', plan: { text: 'Plan.', at: 1, status: 'approved' } })
    await run('office_create_developer', { name: 'Bob', task_id: 't2' })
    expect(createdDevelopers).toHaveLength(1)
  })

  it('lists repos with id, name and path, or says there are none', async () => {
    const empty = setup('techlead')
    expect(await empty.run('office_list_repos')).toBe('No repos.')

    const filled = setup('techlead', {
      repos: [
        { id: 'repo-a', name: 'Repo A', path: 'C:\\work\\a' },
        { id: 'repo-b', name: 'Repo B', path: 'C:\\work\\b' }
      ]
    })
    expect(await filled.run('office_list_repos')).toBe(
      '- repo-a: Repo A, C:\\work\\a\n- repo-b: Repo B, C:\\work\\b'
    )
  })

  it('lists developers with state and current task', async () => {
    const { run, addDeveloper } = setup('techlead')
    addDeveloper({ sessionId: 'dev-1', name: 'Alice', state: 'working', taskId: 't1' })
    addDeveloper({ sessionId: 'dev-2', name: 'Bob', state: 'idle' })

    expect(await run('office_list_developers')).toBe('- Alice: working, task t1\n- Bob: idle, no task')
  })

  it('sets a status with a note and refuses pending-question as a hand-set status', async () => {
    const { run, addTask, tasks } = setup('techlead')
    addTask({ id: 't1' })

    expect(await run('office_set_task_status', { task_id: 't1', status: 'done', note: 'Tests pass.' })).toBe(
      'Task t1 is now done.'
    )
    expect(tasks[0].status).toBe('done')
    expect(tasks[0].notes).toEqual(['Tests pass.'])

    await expect(run('office_set_task_status', { task_id: 't1', status: 'pending-question' })).rejects.toThrow(
      '"status" must be one of planning, assigned, in-progress, review, done, cancelled.'
    )
  })

  it('never sets the backlog, and a backlog task can only be cancelled', async () => {
    const { run, addTask, tasks } = setup('techlead')
    addTask({ id: 't1' })
    addTask({ id: 't2', status: 'backlog' })

    await expect(run('office_set_task_status', { task_id: 't1', status: 'backlog' })).rejects.toThrow(
      'Only the person moves a task to the backlog.'
    )
    await expect(run('office_set_task_status', { task_id: 't2', status: 'in-progress' })).rejects.toThrow(
      'Task t2 is in the backlog; only "cancelled" can be set until the person starts it.'
    )
    expect(tasks[0].status).toBe('planning')
    expect(tasks[1].status).toBe('backlog')

    expect(await run('office_set_task_status', { task_id: 't2', status: 'cancelled' })).toBe('Task t2 is now cancelled.')
    expect(tasks[1].status).toBe('cancelled')
  })

  it('D119: cancelling goes through deps.cancelTask for the Tech Lead and the PM', async () => {
    const lead = setup('techlead')
    lead.addTask({ id: 't1', status: 'in-progress' })

    expect(await lead.run('office_set_task_status', { task_id: 't1', status: 'cancelled' })).toBe(
      'Task t1 is now cancelled.'
    )
    expect(lead.cancelled).toEqual([{ taskId: 't1', byRole: 'techlead' }])
    expect(lead.tasks[0].status).toBe('cancelled')

    const pm = setup('pm')
    pm.addTask({ id: 't2', status: 'review' })

    expect(await pm.run('office_set_task_status', { task_id: 't2', status: 'cancelled' })).toBe(
      'Task t2 is now cancelled.'
    )
    expect(pm.cancelled).toEqual([{ taskId: 't2', byRole: 'pm' }])
    expect(pm.tasks[0].status).toBe('cancelled')
  })
})
