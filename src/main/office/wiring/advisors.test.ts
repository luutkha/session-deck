// Office mode (D105): the adviser sessions — the cleanup of a finished developer and a fresh
// conversation for an adviser (D120).

import { describe, expect, it } from 'vitest'

import {
  CONFIG_PATH,
  DEVELOPERS_PATH,
  IPC,
  USER_DATA,
  defaultOfficeSettingsFile,
  invoke,
  join,
  session,
  settingsText,
  setup,
  storedTask,
  tick,
  worktree,
  writeTasks
} from './testHelpers'

describe('createOfficeWiring D105 cleanup', () => {
  const developer = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer', worktreeId: 'wt-1' })
  const plain = session({ id: 'dev-2', name: 'Grace', officeRole: 'developer' })

  function landedDone(id: string): Record<string, unknown> {
    return storedTask({
      id,
      title: 'Done work',
      status: 'done',
      developerSession: 'dev-1',
      landed: { at: 5, message: 'Merged into main.' }
    })
  }

  it('closes a clean developer, forgets its worktree and removes its override', async () => {
    const { wiring, files, removedWorktrees, closedSessions } = setup({
      sessions: [developer],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\one')]
    })
    files.set(CONFIG_PATH, settingsText({ cleanupDevelopers: false }))
    files.set(DEVELOPERS_PATH, JSON.stringify({ version: 1, developers: { 'dev-1': { model: 'opus', extraInstructions: '' } } }))
    writeTasks(files, [landedDone('t-1')])
    await wiring.start()

    await invoke(IPC.officeCleanupDeveloper, 'dev-1')

    expect(removedWorktrees).toEqual(['wt-1'])
    expect(closedSessions).toEqual([])
    expect(JSON.parse(files.get(DEVELOPERS_PATH) ?? '{}')).toEqual({ version: 1, developers: {} })
  })

  it('removes the session of a developer without a worktree (its card goes away)', async () => {
    const { wiring, files, removedWorktrees, closedSessions, removedSessions } = setup({ sessions: [plain] })
    files.set(CONFIG_PATH, settingsText({ cleanupDevelopers: false }))
    writeTasks(files, [storedTask({ id: 't-1', title: 'Done', status: 'done', developerSession: 'dev-2' })])
    await wiring.start()

    await invoke(IPC.officeCleanupDeveloper, 'dev-2')

    expect(removedSessions).toEqual(['dev-2'])
    expect(closedSessions).toEqual([])
    expect(removedWorktrees).toEqual([])
  })

  it('refuses a developer that still has work', async () => {
    const { wiring, files, removedWorktrees } = setup({
      sessions: [developer],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\one')]
    })
    files.set(CONFIG_PATH, settingsText({ cleanupDevelopers: false }))
    writeTasks(files, [storedTask({ id: 't-1', title: 'Live', status: 'in-progress', developerSession: 'dev-1' })])
    await wiring.start()

    await expect(invoke(IPC.officeCleanupDeveloper, 'dev-1')).rejects.toThrow(
      'This developer still has work: finish or cancel its tasks, and merge its done work first.'
    )
    expect(removedWorktrees).toEqual([])
  })

  it('D110: sleeps a developer when its task is cancelled and removes nothing', async () => {
    const { wiring, files, removedWorktrees, closedSessions, removedSessions, sleeping } = setup({
      sessions: [developer],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\one')]
    })
    files.set(CONFIG_PATH, settingsText({ cleanupDevelopers: true }))
    writeTasks(files, [storedTask({ id: 't-1', title: 'Live', status: 'in-progress', developerSession: 'dev-1' })])
    await wiring.start()
    expect(removedWorktrees).toEqual([])

    await invoke(IPC.officeTaskAction, 't-1', 'cancel')
    await tick(20)

    // D110: the ticket-bound session is parked (sleep), and auto-cleanup no longer removes it or its worktree.
    expect(sleeping()).toContain('dev-1')
    expect(removedWorktrees).toEqual([])
    expect(removedSessions).toEqual([])
    expect(closedSessions).toEqual([])
  })

  it('shows the cleanable flag on the developer card', async () => {
    const { wiring, files } = setup({ sessions: [developer], worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\one')] })
    files.set(CONFIG_PATH, settingsText({ cleanupDevelopers: false }))
    writeTasks(files, [landedDone('t-1')])
    await wiring.start()

    const snapshot = await wiring.snapshot()
    expect(snapshot.developers[0]?.cleanable).toBe(true)
  })
})

describe('createOfficeWiring D105 fresh adviser', () => {
  const architect = session({ id: 'sa-1', name: 'Architect', officeRole: 'sa' })

  it('forgets the adviser session and starts a new one from the same hub', async () => {
    const { wiring, files, removedSessions, created } = setup({ sessions: [architect] })
    await wiring.start()

    await invoke(IPC.officeFreshAdvisor, 'sa')

    expect(removedSessions).toEqual(['sa-1'])
    expect(created.at(-1)).toMatchObject({ officeRole: 'sa', name: 'Solution Architect' })
    const snapshot = await wiring.snapshot()
    expect(snapshot.advisors.find((advisor) => advisor.role === 'sa')?.session?.sessionId).toBe('created-1')
    // The knowledge hub and the project memory are not touched.
    expect(files.has(join(USER_DATA, 'office', 'hubs', 'sa', 'project-memory.md'))).toBe(false)
  })

  it('refuses a role that is not an active adviser', async () => {
    const { wiring, files } = setup({ sessions: [architect] })
    files.set(
      CONFIG_PATH,
      settingsText({ workflow: { ...defaultOfficeSettingsFile().workflow, disabledRoles: ['sa'] } })
    )
    await wiring.start()

    await expect(invoke(IPC.officeFreshAdvisor, 'sa')).rejects.toThrow('That role is not an active adviser.')
    await expect(invoke(IPC.officeFreshAdvisor, 'developer')).rejects.toThrow('That role is not an active adviser.')
  })

  it('reports a new session that could not start in the banner', async () => {
    const { wiring, errors } = setup({ sessions: [architect], failCreateSession: 'claude is missing' })
    await wiring.start()

    await expect(invoke(IPC.officeFreshAdvisor, 'sa')).rejects.toThrow('claude is missing')
    expect(errors.join('\n')).toMatch(/Fresh adviser/)
  })
})
