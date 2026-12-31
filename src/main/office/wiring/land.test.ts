// Office mode (D120): landing — the merge, the pull request and the links the task card opens.

import { describe, expect, it } from 'vitest'

import {
  CONFIG_PATH,
  IPC,
  REPORTS_DIR,
  defaultOfficeSettingsFile,
  invoke,
  join,
  readTasks,
  repo,
  session,
  settingsText,
  setup,
  storedTask,
  tick,
  worktree,
  writeTasks
} from './testHelpers'
import type {
  OfficeSettingsFile
} from './testHelpers'

describe('createOfficeWiring D119 needs merge', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const developer = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer', cwd: 'C:\\wt\\ada', worktreeId: 'wt-1' })

  it('notifies once when a task is done but its developer worktree is not landed', async () => {
    const harness = setup({ sessions: [techLead, developer] })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'review',
        origin: 'techlead',
        developerSession: 'dev-1',
        test: { verdict: 'pass', summary: 'ok', at: 1 }
      })
    ])
    await harness.wiring.start()

    await harness.callTool('techlead', 'tl-1', 'office_set_task_status', { task_id: 't-1', status: 'done' })
    await harness.wiring.jarvis.setPriority('t-1', 1)

    expect(harness.notices.filter((notice) => notice.title === 'Office: merge needed')).toEqual([
      { title: 'Office: merge needed', body: 'Dark mode' }
    ])
  })

  it('writes the merge result into the report file after a land', async () => {
    const reportPath = join(REPORTS_DIR, 't-1.md')
    const harness = setup({
      sessions: [techLead, developer],
      repos: [repo('r1', 'shop', 'C:\\src\\shop')],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')]
    })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'review',
        origin: 'techlead',
        developerSession: 'dev-1',
        report: { summary: 'All good.', at: 1, read: false }
      })
    ])
    harness.files.set(reportPath, '# Dark mode\n\nAll good.\n')
    await harness.wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'land')

    expect(harness.files.get(reportPath)).toBe('# Dark mode\n\nAll good.\nMerge: Merged wt-1 into main.\n')
  })

  it('writes a failed merge into the report file too', async () => {
    const reportPath = join(REPORTS_DIR, 't-1.md')
    const harness = setup({
      sessions: [techLead, developer],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      failMerge: 'the worktree has uncommitted changes'
    })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'review',
        origin: 'techlead',
        developerSession: 'dev-1',
        report: { summary: 'All good.', at: 1, read: false }
      })
    ])
    harness.files.set(reportPath, '# Dark mode\n\nAll good.\n')
    await harness.wiring.start()

    await expect(invoke(IPC.officeTaskAction, 't-1', 'land')).rejects.toThrow('uncommitted changes')

    expect(harness.files.get(reportPath)).toBe(
      '# Dark mode\n\nAll good.\nMerge: failed (the worktree has uncommitted changes)\n'
    )
  })
})

describe('createOfficeWiring D120 landing, PRs and links', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const developer = session({
    id: 'dev-1',
    name: 'Ada',
    officeRole: 'developer',
    cwd: 'C:\\wt\\ada',
    worktreeId: 'wt-1'
  })
  const second = session({
    id: 'dev-2',
    name: 'Grace',
    officeRole: 'developer',
    cwd: 'C:\\wt\\grace',
    worktreeId: 'wt-2'
  })

  function workflow(patch: Partial<OfficeSettingsFile['workflow']> = {}): OfficeSettingsFile['workflow'] {
    return { ...defaultOfficeSettingsFile().workflow, ...patch }
  }

  function prJson(number: number, state: string, rollup: readonly unknown[] = []): string {
    return JSON.stringify({
      url: `https://github.com/o/r/pull/${String(number)}`,
      number,
      state,
      statusCheckRollup: rollup
    })
  }

  function ghFor(pr: (number: number, args: readonly string[]) => string): (cwd: string, args: readonly string[]) => string {
    return (_cwd, args) => {
      if (args[0] === 'pr' && args[1] === 'create') return 'https://github.com/o/r/pull/7'
      if (args[0] === 'pr' && args[1] === 'view') return pr(Number(args[2]), args)
      return '[]'
    }
  }

  it("records the PR and its note when workflow.landMode is 'pr'", async () => {
    const harness = setup({
      sessions: [developer],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      git: (_cwd, args) => (args[0] === 'push' ? '' : null),
      gh: ghFor((number) => prJson(number, 'OPEN'))
    })
    harness.files.set(CONFIG_PATH, settingsText({ workflow: workflow({ landMode: 'pr' }) }))
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'review', developerSession: 'dev-1', repoId: 'r1' })
    ])
    await harness.wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'land')

    const task = readTasks(harness.files)[0]
    expect(task?.pr).toMatchObject({ number: 7, state: 'open', checks: 'none' })
    expect(task?.notes).toContain('Opened PR #7')
    expect(task?.landed).toBeUndefined()
    expect(harness.mergedWorktrees).toEqual([])
    expect(harness.ghCalls.some((call) => call.args[0] === 'pr' && call.args[1] === 'create')).toBe(true)
    expect(harness.gitCalls.some((call) => call.args[0] === 'push')).toBe(true)
  })

  it('polls an open PR: red checks send the developer the CI brief with a new attempt', async () => {
    const harness = setup({
      sessions: [developer],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      gh: ghFor((number) =>
        prJson(number, 'OPEN', [{ name: 'build', status: 'COMPLETED', conclusion: 'FAILURE' }])
      )
    })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'review',
        developerSession: 'dev-1',
        repoId: 'r1',
        pr: { url: 'https://github.com/o/r/pull/3', number: 3, state: 'open', checks: 'pending', checkedAt: 900 }
      })
    ])
    await harness.wiring.start()

    await harness.fireTimers(120_000)
    await tick(20)

    const task = readTasks(harness.files)[0]
    expect(task?.status).toBe('in-progress')
    expect(task?.attempt).toBe(1)
    expect(task?.pr).toMatchObject({ state: 'open', checks: 'fail' })
    const brief = String(
      harness.toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === 'dev-1').at(-1)?.args
        .text
    )
    expect(brief).toContain('CI found problems on t-1 (attempt 1)')
    expect(brief).toContain('build')
  })

  it('polls an open PR: merged marks it landed and closes the task', async () => {
    const harness = setup({
      sessions: [developer],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      gh: ghFor((number) => prJson(number, 'MERGED'))
    })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'review',
        developerSession: 'dev-1',
        repoId: 'r1',
        pr: { url: 'https://github.com/o/r/pull/2', number: 2, state: 'open', checks: 'pass', checkedAt: 900 }
      })
    ])
    await harness.wiring.start()

    await harness.fireTimers(120_000)
    await tick(20)

    const task = readTasks(harness.files)[0]
    expect(task?.status).toBe('done')
    expect(task?.landed).toEqual({ at: 1_000, message: 'Merged PR #2' })
    expect(task?.pr).toMatchObject({ state: 'merged' })
    expect(harness.sleeping()).toContain('dev-1')
  })

  it('Land all lands every done task of the repo, oldest first, through the same serial land', async () => {
    const harness = setup({
      sessions: [developer, second],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada'), worktree('wt-2', 'r1', 'C:\\wt\\grace')],
      mergeDelayMs: 1
    })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'First',
        status: 'done',
        developerSession: 'dev-1',
        repoId: 'r1',
        createdAt: 1
      }),
      storedTask({
        id: 't-2',
        title: 'Second',
        status: 'done',
        developerSession: 'dev-2',
        repoId: 'r1',
        createdAt: 2
      })
    ])
    await harness.wiring.start()

    await invoke(IPC.officeLandAll, 'r1')

    expect(harness.mergedWorktrees).toEqual(['wt-1', 'wt-2'])
    expect(readTasks(harness.files).every((task) => task.landed !== undefined)).toBe(true)
    expect(harness.peakMerges()).toBe(1)
  })

  it('auto-lands a closed flow task when workflow.autoLand is on', async () => {
    const harness = setup({ sessions: [techLead, developer], worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')] })
    harness.files.set(
      CONFIG_PATH,
      settingsText({
        workflow: workflow({ autoLand: true, testBeforeDone: false, reviewer: '', reviewBeforeLand: false })
      })
    )
    writeTasks(harness.files, [
      storedTask({ id: 'p-1', title: 'Big feature', status: 'in-progress', origin: 'user' }),
      storedTask({
        id: 't-1',
        title: 'Part one',
        status: 'in-progress',
        origin: 'techlead',
        parentId: 'p-1',
        developerSession: 'dev-1',
        repoId: 'r1'
      })
    ])
    await harness.wiring.start()

    await harness.callTool('developer', 'dev-1', 'office_report', {
      task_id: 't-1',
      status: 'done',
      message: 'Part done.'
    })
    await tick(20)

    const task = readTasks(harness.files).find((candidate) => candidate.id === 't-1')
    expect(task?.status).toBe('done')
    expect(task?.landed).toBeDefined()
    expect(harness.mergedWorktrees).toEqual(['wt-1'])
  })

  it('opens a PR on demand whatever the land mode and refreshes one already open', async () => {
    const harness = setup({
      sessions: [developer],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      git: (_cwd, args) => (args[0] === 'push' ? '' : null),
      gh: ghFor((number) => prJson(number, 'OPEN'))
    })
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'review', developerSession: 'dev-1', repoId: 'r1' })
    ])
    await harness.wiring.start()

    await invoke(IPC.officeOpenPr, 't-1')
    expect(readTasks(harness.files)[0]?.pr).toMatchObject({ number: 7, state: 'open' })

    // A second Open PR sees an open one: it refreshes (a view call, no second create).
    await invoke(IPC.officeOpenPr, 't-1')
    expect(harness.ghCalls.filter((call) => call.args[1] === 'create')).toHaveLength(1)
    expect(harness.ghCalls.filter((call) => call.args[1] === 'view')).toHaveLength(2)
  })

  it("refuses a brief outside the briefs folder and opens the PR link's http URL", async () => {
    const harness = setup({ sessions: [techLead] })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'planning',
        briefPath: 'C:\\somewhere\\else\\brief.md',
        pr: { url: 'https://github.com/o/r/pull/9', number: 9, state: 'open', checks: 'pass', checkedAt: 900 }
      })
    ])
    await harness.wiring.start()

    await expect(invoke(IPC.officeOpenTaskLink, 't-1', 'brief')).rejects.toThrow(/briefs/)
    expect(harness.openedPaths).toEqual([])

    await invoke(IPC.officeOpenTaskLink, 't-1', 'pr')
    expect(harness.openedExternal).toEqual(['https://github.com/o/r/pull/9'])
  })
})
