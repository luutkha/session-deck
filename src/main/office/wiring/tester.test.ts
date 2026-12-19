// Office mode (D118): the ticket-bound Tester — its name, its folder and its cleanup (D119).

import { describe, expect, it } from 'vitest'

import {
  CONFIG_PATH,
  readTasks,
  repo,
  session,
  settingsText,
  setup,
  storedTask,
  worktree,
  writeTasks
} from './testHelpers'

describe('createOfficeWiring D119 Tester placement and names', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const developer = session({
    id: 'dev-1',
    name: 'Ada',
    officeRole: 'developer',
    cwd: 'C:\\wt\\ada',
    worktreeId: 'wt-1'
  })

  it('starts the Tester in the developer worktree and creates no second worktree', async () => {
    const harness = setup({ sessions: [techLead, developer], repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    harness.files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        origin: 'techlead',
        developerSession: 'dev-1',
        repoId: 'r1'
      })
    ])
    await harness.wiring.start()

    await harness.callTool('techlead', 'tl-1', 'office_request_test', { task_id: 't-1' })

    expect(harness.created[0]?.cwd).toBe('C:\\wt\\ada')
    expect(harness.created[0]?.worktreeId).toBeUndefined()
    expect(harness.worktreesCreated).toEqual([])
    expect(harness.created[0]?.name).toBe('Tester · t-1')
  })

  it('gives a test-only task its own worktree and a ticket+id name when there is no developer', async () => {
    const harness = setup({ repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    harness.files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    await harness.wiring.start()

    await harness.wiring.submitTask({
      title: 'Test SHGHL-9',
      description: 'Run the suite.',
      repoId: 'r1',
      intent: 'test',
      options: { intent: 'test' }
    })

    expect(harness.worktreesCreated).toEqual([{ repoId: 'r1', name: 'office-tester-shghl-9' }])
    expect(harness.created[0]?.worktreeId).toBe('wt-new')
    // The task id is the fake store's fixed id: its first 6 characters name the session.
    expect(harness.created[0]?.name).toBe('Tester · SHGHL-9 · genera')
  })

  it('reuses a Tester whose name carries the ticket, so one task has one Tester', async () => {
    const oldTester = session({ id: 'tester-old', name: 'Tester · SHGHL-9', officeRole: 'tester' })
    const harness = setup({ sessions: [techLead, oldTester] })
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Test the fix', status: 'in-progress', intent: 'test', ticketId: 'SHGHL-9' })
    ])
    await harness.wiring.start()

    await harness.callTool('techlead', 'tl-1', 'office_ask', {
      role: 'tester',
      question: 'Is the fix testable?',
      task_id: 't-1'
    })

    expect(harness.created).toEqual([])
    expect(readTasks(harness.files)[0]?.testerSession).toBe('tester-old')
    expect(
      harness.toolCalls.some((call) => call.name === 'send_prompt' && call.args.session === 'tester-old')
    ).toBe(true)
  })
})

describe('createOfficeWiring D119 Tester worktree cleanup', () => {
  it('Stop team forgets a Tester worktree through Code mode instead of only the session', async () => {
    const tester = session({
      id: 'tester-1',
      name: 'Tester · SHGHL-9 · genera',
      officeRole: 'tester',
      worktreeId: 'wt-1'
    })
    const harness = setup({
      sessions: [tester],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\tester')]
    })
    await harness.wiring.start()

    await harness.wiring.jarvis.resetTeam()

    expect(harness.removedWorktrees).toEqual(['wt-1'])
    expect(harness.removedSessions).toEqual([])
  })
})
