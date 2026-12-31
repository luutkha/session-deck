// Office mode (D120): the app's own next move — the review before the merge and the work that runs
// in parallel (D122).

import { describe, expect, it } from 'vitest'

import {
  CONFIG_PATH,
  IPC,
  defaultOfficeSettingsFile,
  invoke,
  readTasks,
  repo,
  scopeBlockersFor,
  session,
  sessionOverrideFor,
  settingsText,
  setup,
  storedTask,
  tick,
  turn,
  worktree,
  writeTasks
} from './testHelpers'
import type {
  OfficeFlowRoute,
  OfficeTask
} from './testHelpers'

describe('createOfficeWiring D105 review before merge', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const developer = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer', worktreeId: 'wt-1' })

  function reviewHarness() {
    const harness = setup({ sessions: [techLead, developer], worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\one')] })
    harness.files.set(
      CONFIG_PATH,
      settingsText({ workflow: { ...defaultOfficeSettingsFile().workflow, reviewBeforeLand: true } })
    )
    writeTasks(harness.files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'review', developerSession: 'dev-1' })])
    return harness
  }

  it('refuses a merge until the person marked the changes reviewed', async () => {
    const { wiring, mergedWorktrees } = reviewHarness()
    await wiring.start()

    await expect(invoke(IPC.officeTaskAction, 't-1', 'land')).rejects.toThrow(
      'Mark the changes reviewed before merging.'
    )
    expect(mergedWorktrees).toEqual([])
  })

  it('records the review and then lands', async () => {
    const { wiring, files, mergedWorktrees } = reviewHarness()
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'mark-reviewed')
    const reviewed = readTasks(files)[0]
    expect(reviewed?.reviewed).toEqual({ at: 1_000 })
    expect(reviewed?.notes).toContain('Changes reviewed by the user')

    await invoke(IPC.officeTaskAction, 't-1', 'land')
    expect(mergedWorktrees).toEqual(['wt-1'])
  })

  it('refuses to mark a task without a developer worktree reviewed', async () => {
    const { wiring, files } = setup({ sessions: [techLead] })
    writeTasks(files, [storedTask({ id: 't-1', title: 'No developer', status: 'review' })])
    await wiring.start()

    await expect(invoke(IPC.officeTaskAction, 't-1', 'mark-reviewed')).rejects.toThrow(
      'This task has no developer worktree to review.'
    )
  })
})

describe('createOfficeWiring D122 parallel work and sizes', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const sa = session({ id: 'sa-1', name: 'Solution Architect', officeRole: 'sa' })
  const ada = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer', cwd: 'C:\\wt\\ada', worktreeId: 'wt-1' })
  const bob = session({ id: 'dev-2', name: 'Bob', officeRole: 'developer', cwd: 'C:\\wt\\bob', worktreeId: 'wt-2' })

  /** Only the fields the scope rule reads; the rest of a stored task does not matter to it. */
  function task(partial: Partial<OfficeTask> & Pick<OfficeTask, 'id'>): OfficeTask {
    return { title: partial.id, description: '', status: 'in-progress', repoId: 'r1', ...partial } as OfficeTask
  }

  /** The workflow with no test gate and no reviewer, so a sub-task closes on its developer's done. */
  function plainWorkflow(extra: Record<string, unknown> = {}) {
    return {
      ...defaultOfficeSettingsFile().workflow,
      testBeforeDone: false,
      reviewer: '' as const,
      reviewBeforeLand: false,
      ...extra
    }
  }

  function promptsTo(harness: Pick<Awaited<ReturnType<typeof setup>>, 'toolCalls'>, sessionId: string): string[] {
    return harness.toolCalls
      .filter((call) => call.name === 'send_prompt' && call.args.session === sessionId)
      .map((call) => String(call.args.text))
  }

  it('scopeBlockersFor: only an active same-repo task whose files overlap blocks a scoped task', () => {
    const next = task({ id: 'n', scope: ['src/a/**'] })
    const running = task({ id: 'r', developerSession: 'dev-1', scope: ['src/a/x.ts'] })
    expect(scopeBlockersFor(next, [next, running]).map((blocker) => blocker.id)).toEqual(['r'])
    // Disjoint files, another repo, a finished or landed task, a task with no developer: none of them block.
    expect(scopeBlockersFor(next, [task({ id: 'd', developerSession: 'dev-1', scope: ['src/b/**'] })])).toEqual([])
    expect(scopeBlockersFor(next, [task({ id: 'o', developerSession: 'dev-1', repoId: 'r2' })])).toEqual([])
    expect(scopeBlockersFor(next, [task({ id: 'f', developerSession: 'dev-1', status: 'done' })])).toEqual([])
    expect(scopeBlockersFor(next, [task({ id: 'l', developerSession: 'dev-1', landed: { at: 1 } as OfficeTask['landed'] })])).toEqual([])
    expect(scopeBlockersFor(next, [task({ id: 'q' })])).toEqual([])
    // An unknown scope on the running side overlaps everything.
    expect(scopeBlockersFor(next, [task({ id: 'u', developerSession: 'dev-1' })]).map((blocker) => blocker.id)).toEqual(['u'])
    // A task without a scope never waits (today's behaviour), and a waiting task never blocks another one.
    expect(scopeBlockersFor(task({ id: 'plain' }), [running])).toEqual([])
    expect(scopeBlockersFor(next, [task({ id: 'w', developerSession: 'dev-1', scopeWait: ['x'] })])).toEqual([])
  })

  async function scopedHarness(nextScope: readonly string[] | undefined) {
    const harness = setup({
      sessions: [techLead, ada],
      repos: [repo('r1', 'shop', 'C:\\src\\shop')],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')]
    })
    harness.files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'], workflow: plainWorkflow() }))
    writeTasks(harness.files, [
      storedTask({ id: 'p-1', title: 'Checkout', status: 'in-progress', origin: 'user' }),
      storedTask({
        id: 't-1',
        title: 'Cart totals',
        status: 'in-progress',
        origin: 'techlead',
        parentId: 'p-1',
        repoId: 'r1',
        developerSession: 'dev-1',
        scope: ['src/cart/totals.ts']
      }),
      storedTask({
        id: 't-2',
        title: 'Cart badge',
        status: 'planning',
        origin: 'techlead',
        parentId: 'p-1',
        repoId: 'r1',
        ...(nextScope !== undefined ? { scope: nextScope } : {})
      })
    ])
    await harness.wiring.start()
    await harness.callTool('techlead', 'tl-1', 'office_assign_developer', { task_id: 't-2', name: 'Bob' })
    await tick(20)
    return harness
  }

  it('holds an assignment whose files overlap a running task and starts it when that task finishes', async () => {
    const harness = await scopedHarness(['src/cart/**'])

    const waiting = readTasks(harness.files).find((candidate) => candidate.id === 't-2')
    expect(waiting?.scopeWait).toEqual(['t-1'])
    expect(waiting?.notes).toContain('Waits for Cart totals: their files overlap.')
    expect(promptsTo(harness, 'created-1')).toEqual([])

    await harness.callTool('developer', 'dev-1', 'office_report', { task_id: 't-1', status: 'done', message: 'Done.' })
    await tick(30)

    const started = readTasks(harness.files).find((candidate) => candidate.id === 't-2')
    expect(started?.scopeWait).toBeUndefined()
    expect(promptsTo(harness, 'created-1').some((text) => text.includes('t-2'))).toBe(true)
  })

  it('assigns a sub-task without a scope at once, as before', async () => {
    const harness = await scopedHarness(undefined)

    expect(readTasks(harness.files).find((candidate) => candidate.id === 't-2')?.scopeWait).toBeUndefined()
    expect(promptsTo(harness, 'created-1').some((text) => text.includes('t-2'))).toBe(true)
  })

  it('asks the other developers of the repo to merge the base after a land, and clears it on their done', async () => {
    const harness = setup({
      sessions: [techLead, ada, bob],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada'), worktree('wt-2', 'r1', 'C:\\wt\\bob')]
    })
    harness.files.set(CONFIG_PATH, settingsText({ workflow: plainWorkflow({ autoLand: true }) }))
    writeTasks(harness.files, [
      storedTask({ id: 'p-1', title: 'Checkout', status: 'in-progress', origin: 'user' }),
      storedTask({
        id: 't-1',
        title: 'Cart totals',
        status: 'in-progress',
        origin: 'techlead',
        parentId: 'p-1',
        repoId: 'r1',
        developerSession: 'dev-1'
      }),
      storedTask({
        id: 't-2',
        title: 'Cart badge',
        status: 'in-progress',
        origin: 'techlead',
        parentId: 'p-1',
        repoId: 'r1',
        developerSession: 'dev-2'
      })
    ])
    await harness.wiring.start()

    await harness.callTool('developer', 'dev-1', 'office_report', { task_id: 't-1', status: 'done', message: 'Done.' })
    await tick(30)

    expect(harness.mergedWorktrees).toEqual(['wt-1'])
    const brief = promptsTo(harness, 'dev-2').at(-1) ?? ''
    expect(brief).toContain('Cart totals was merged into main.')
    expect(brief).toContain('git merge main')
    expect(readTasks(harness.files).find((candidate) => candidate.id === 't-2')?.syncBase).toEqual({ at: 1_000, base: 'main' })

    await harness.callTool('developer', 'dev-2', 'office_report', { task_id: 't-2', status: 'done', message: 'Merged and done.' })
    await tick(30)

    expect(readTasks(harness.files).find((candidate) => candidate.id === 't-2')?.syncBase).toBeUndefined()
  })

  it('sessionOverrideFor: a route step wins, else a small task takes the small-task model and effort', () => {
    const workflow = { smallTaskModel: 'haiku', smallTaskEffort: 'low' as const }
    expect(sessionOverrideFor({ size: 'S' }, undefined, undefined, workflow, 'developer')).toEqual({
      model: 'haiku',
      effort: 'low'
    })
    expect(sessionOverrideFor({}, { size: 'S' }, undefined, workflow, 'tester')).toEqual({ model: 'haiku', effort: 'low' })
    expect(sessionOverrideFor({ size: 'M' }, undefined, undefined, workflow, 'developer')).toEqual({})
    expect(sessionOverrideFor({ size: 'L' }, undefined, undefined, workflow, 'developer')).toEqual({})
    expect(sessionOverrideFor({ size: 'S' }, undefined, undefined, {}, 'developer')).toEqual({})
    // D107: the small-task model is a Claude model name; an OpenCode developer keeps its own model (effort only).
    expect(sessionOverrideFor({ size: 'S' }, undefined, undefined, workflow, 'developer', 'opencode')).toEqual({
      effort: 'low'
    })
    const route: OfficeFlowRoute = {
      id: 'r',
      name: 'R',
      match: {},
      steps: [{ kind: 'develop', model: 'opus', effort: 'high' }, { kind: 'test', model: 'sonnet' }]
    }
    expect(sessionOverrideFor({ size: 'S' }, undefined, route, workflow, 'developer')).toEqual({
      model: 'opus',
      effort: 'high'
    })
    // Per field: the test step names only a model, so the small-task effort still applies.
    expect(sessionOverrideFor({ size: 'S' }, undefined, route, workflow, 'tester')).toEqual({
      model: 'sonnet',
      effort: 'low'
    })
  })

  it('starts a developer for a small task on the small-task model and effort; an existing one keeps its own', async () => {
    const harness = setup({ sessions: [techLead, ada], repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    harness.files.set(
      CONFIG_PATH,
      settingsText({ repoIds: ['r1'], workflow: plainWorkflow({ smallTaskModel: 'haiku', smallTaskEffort: 'low' }) })
    )
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Typo in footer', status: 'planning', repoId: 'r1', size: 'S' })
    ])
    await harness.wiring.start()

    await harness.callTool('techlead', 'tl-1', 'office_assign_developer', { task_id: 't-1', name: 'Bob' })
    await tick(20)

    const created = session({ id: 'created-1', name: 'Bob · t-1', officeRole: 'developer', cwd: 'C:\\wt\\new' })
    const args = harness.wiring.launchExtrasFor(created).claudeArgs ?? []
    expect(args.join(' ')).toContain('--effort low')
    expect(args.join(' ')).toContain('--model haiku')

    // Ada was not created for the small task, so she keeps her usual launch options.
    const adaArgs = (harness.wiring.launchExtrasFor(ada).claudeArgs ?? []).join(' ')
    expect(adaArgs).not.toContain('--effort low')
    expect(adaArgs).not.toContain('haiku')
  })

  it('lifts a usage-limit pause when the worker reports again and moves the flow on', async () => {
    const harness = setup({ sessions: [techLead, ada], worktrees: [worktree('wt-1', 'r1', 'C:\wt\ada')] })
    harness.files.set(CONFIG_PATH, settingsText({ workflow: plainWorkflow({ autoLand: true }) }))
    writeTasks(harness.files, [
      storedTask({ id: 'p-1', title: 'Checkout', status: 'in-progress', origin: 'user' }),
      storedTask({
        id: 't-1',
        title: 'Cart totals',
        status: 'in-progress',
        origin: 'techlead',
        parentId: 'p-1',
        repoId: 'r1',
        developerSession: 'dev-1',
        paused: { reason: 'quota', at: 2 }
      })
    ])
    await harness.wiring.start()

    await harness.callTool('developer', 'dev-1', 'office_report', { task_id: 't-1', status: 'done', message: 'Done.' })
    await tick(30)

    const task = readTasks(harness.files).find((candidate) => candidate.id === 't-1')
    expect(task?.paused).toBeUndefined()
    expect(task?.notes).toContain('Continued: its worker reported again after the usage limit')
    expect(task?.status).toBe('done')
    expect(harness.mergedWorktrees).toEqual(['wt-1'])
  })

  it("keeps a created session's small-task model after an app restart", async () => {
    const harness = setup({ sessions: [techLead], repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    harness.files.set(
      CONFIG_PATH,
      settingsText({ repoIds: ['r1'], workflow: plainWorkflow({ smallTaskModel: 'haiku', smallTaskEffort: 'low' }) })
    )
    writeTasks(harness.files, [storedTask({ id: 't-1', title: 'Typo in footer', status: 'planning', repoId: 'r1', size: 'S' })])
    await harness.wiring.start()
    await harness.callTool('techlead', 'tl-1', 'office_assign_developer', { task_id: 't-1', name: 'Bob' })
    await tick(20)

    // A new wiring over the same files is the app after a restart: the session resumes on the model it was made with.
    const restarted = setup({ sessions: [techLead], initialFiles: [...harness.files.entries()] })
    await restarted.wiring.start()
    const created = session({ id: 'created-1', name: 'Bob · t-1', officeRole: 'developer', cwd: 'C:\\wt\\new' })
    const args = (restarted.wiring.launchExtrasFor(created).claudeArgs ?? []).join(' ')
    expect(args).toContain('--model haiku')
    expect(args).toContain('--effort low')
  })

  it("adds an adviser's measured ask cost to the task it was asked for, and nothing without a task", async () => {
    const harness = setup({
      sessions: [techLead, sa],
      turns: { 'sa-1': [turn('sa-1', 1_000, 0.4)] }
    })
    writeTasks(harness.files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress' })])
    await harness.wiring.start()

    await harness.callTool('techlead', 'tl-1', 'office_ask', { role: 'sa', question: 'Which stack?', task_id: 't-1' })
    await tick(10)
    expect(readTasks(harness.files)[0]?.adviserCostUsd).toBeCloseTo(0.4)

    await harness.callTool('techlead', 'tl-1', 'office_ask', { role: 'sa', question: 'Anything else?' })
    await tick(10)
    expect(readTasks(harness.files)[0]?.adviserCostUsd).toBeCloseTo(0.4)
  })
})
