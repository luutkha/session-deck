// Office mode (D105): the parallel developers — the slots, the queue and the one land at a time.

import { describe, expect, it } from 'vitest'

import {
  IPC,
  invoke,
  readTasks,
  session,
  setup,
  storedTask,
  worktree,
  writeTasks
} from './testHelpers'

describe('createOfficeWiring D105 parallel developers', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const first = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer', worktreeId: 'wt-1' })
  const second = session({ id: 'dev-2', name: 'Grace', officeRole: 'developer', worktreeId: 'wt-2' })

  function harness() {
    return setup({
      sessions: [techLead, first, second],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\one'), worktree('wt-2', 'r1', 'C:\\wt\\two')],
      mergeDelayMs: 5
    })
  }

  it('lands two tasks of one repo one at a time', async () => {
    const { wiring, files, peakMerges, mergedWorktrees } = harness()
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'One', status: 'review', developerSession: 'dev-1', repoId: 'r1' }),
      storedTask({ id: 't-2', title: 'Two', status: 'review', developerSession: 'dev-2', repoId: 'r1' })
    ])
    await wiring.start()

    await Promise.all([
      invoke(IPC.officeTaskAction, 't-1', 'land'),
      invoke(IPC.officeTaskAction, 't-2', 'land')
    ])

    expect(mergedWorktrees).toHaveLength(2)
    expect(peakMerges()).toBe(1)
  })

  it("marks the other open tests of the repo stale after a merge", async () => {
    const { wiring, files } = harness()
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'One', status: 'review', developerSession: 'dev-1', repoId: 'r1' }),
      storedTask({
        id: 't-2',
        title: 'Two',
        status: 'review',
        repoId: 'r1',
        test: { verdict: 'pass', summary: 'All green.', at: 4 }
      }),
      storedTask({ id: 'other-repo', title: 'Other', status: 'review', repoId: 'r2', test: { verdict: 'pass', summary: 'Green.', at: 4 } })
    ])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'land')

    const byId = new Map(readTasks(files).map((task) => [task.id, task]))
    expect(byId.get('t-2')?.testStale).toBe(true)
    expect(byId.get('t-2')?.notes).toContain('Test again: another branch was merged into the base')
    expect(byId.get('other-repo')?.testStale).toBeUndefined()
    expect(byId.get('t-1')?.landed).toBeDefined()
  })
})
