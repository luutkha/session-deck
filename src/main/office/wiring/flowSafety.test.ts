// Office mode (D122): the flow safety — the scope wait, the risk gate and the answers that move nothing.

import { describe, expect, it } from 'vitest'

import {
  CONFIG_PATH,
  IPC,
  QUESTIONS_PATH,
  defaultOfficeSettingsFile,
  invoke,
  readTasks,
  session,
  settingsText,
  setup,
  storedTask,
  tick,
  worktree,
  writeTasks
} from './testHelpers'
import type {
  OfficeFlowPlan,
  OfficeFlowRoute,
  OfficeSettingsFile,
  StoredTask
} from './testHelpers'

describe('createOfficeWiring D122 flow safety', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const pm = session({ id: 'pm-1', name: 'Project Manager', officeRole: 'pm' })
  const developer = session({
    id: 'dev-1',
    name: 'Ada',
    officeRole: 'developer',
    cwd: 'C:\\wt\\ada',
    worktreeId: 'wt-1'
  })
  const sa = session({ id: 'sa-1', name: 'Solution Architect', officeRole: 'sa' })

  function plan(routes: readonly OfficeFlowRoute[], defaultRouteId = ''): OfficeFlowPlan {
    return { prompt: 'My own flow.', routes, defaultRouteId, compiledAt: 1 }
  }

  /** The window's side of a settings save: the settings themselves, without the file's version field. */
  function settingsPayload(overrides: Partial<OfficeSettingsFile> = {}): Record<string, unknown> {
    const parsed = JSON.parse(settingsText(overrides)) as Record<string, unknown>
    delete parsed.version
    return parsed
  }

  function savedPlanVersion(files: ReadonlyMap<string, string>): number | undefined {
    const parsed = JSON.parse(files.get(CONFIG_PATH) ?? '{}') as { flowPlan?: { version?: number } }
    return parsed.flowPlan?.version
  }

  interface StoredQuestion {
    readonly id: string
    readonly task: string
    readonly askedBy: string
    readonly text: string
    readonly context: string
    readonly status: string
    readonly flow?: { readonly taskId: string; readonly step: number; readonly attempt: number }
    readonly expiresAt?: number
  }

  function readQuestions(files: ReadonlyMap<string, string>): StoredQuestion[] {
    return (JSON.parse(files.get(QUESTIONS_PATH) ?? '{"questions":[]}') as { questions: StoredQuestion[] }).questions
  }

  /** Changes one field of the first stored question: a test raises it for another attempt or with an expiry. */
  function rewriteQuestion(files: Map<string, string>, change: Partial<StoredQuestion>): void {
    const parsed = JSON.parse(files.get(QUESTIONS_PATH) ?? '{"questions":[]}') as { questions: StoredQuestion[] }
    parsed.questions = parsed.questions.map((question, index) => (index === 0 ? { ...question, ...change } : question))
    files.set(QUESTIONS_PATH, JSON.stringify(parsed))
  }

  function lastPrompt(harness: Pick<Awaited<ReturnType<typeof setup>>, 'toolCalls'>, sessionId: string): string {
    return String(
      harness.toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === sessionId).at(-1)?.args.text
    )
  }

  // develop -> SA review -> approve (every time) -> land(PR): the route the approval tests follow.
  const ship: OfficeFlowRoute = {
    id: 'ship',
    name: 'Ship it',
    match: { intent: 'build' },
    steps: [
      { kind: 'develop' },
      { kind: 'review', role: 'sa' },
      { kind: 'approve', when: 'always', note: 'Ready to ship?' },
      { kind: 'land', landMode: 'pr' }
    ]
  }

  /** The worktree, git and gh fakes a risk check and a PR open need. */
  function prFakes(numstat = '3\t1\tsrc/a.ts') {
    return {
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      git: (_cwd: string, args: readonly string[]) => {
        if (args[0] === 'diff') return numstat
        if (args[0] === 'push') return ''
        return null
      },
      gh: (_cwd: string, args: readonly string[]) => {
        if (args[0] !== 'pr') return '[]'
        if (args[1] === 'create') return 'https://github.com/o/r/pull/7'
        return JSON.stringify({ url: 'https://github.com/o/r/pull/7', number: 7, state: 'OPEN', statusCheckRollup: [] })
      }
    }
  }

  /** A task held at the route's approve step by a real SA review: the Question hub holds the confirm. */
  async function approvalHeld(extra: Partial<StoredTask> = {}) {
    const harness = setup({ sessions: [techLead, developer, sa], ...prFakes() })
    harness.files.set(CONFIG_PATH, settingsText({ flowPlan: plan([ship], 'ship') }))
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'review',
        developerSession: 'dev-1',
        flowRouteId: 'ship',
        flowStep: 1,
        attempt: 2,
        ...extra
      })
    ])
    await harness.wiring.start()

    await harness.callTool('sa', 'sa-1', 'office_review_report', {
      task_id: 't-1',
      verdict: 'approve',
      summary: 'Looks right.'
    })
    return { harness, question: readQuestions(harness.files)[0] }
  }

  it("keeps a task's copied route after the plan is saved again with other steps for the same route id", async () => {
    const copied: OfficeFlowRoute = {
      id: 'ship',
      name: 'Ship it',
      match: { intent: 'build' },
      steps: [{ kind: 'develop' }, { kind: 'land', landMode: 'merge' }]
    }
    const harness = setup({
      sessions: [techLead, developer],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')]
    })
    harness.files.set(CONFIG_PATH, settingsText({ flowPlan: plan([copied], 'ship') }))
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        developerSession: 'dev-1',
        flowRouteId: 'ship',
        flowRoute: copied
      })
    ])
    await harness.wiring.start()

    // The plan is recompiled: the same route id now has a Tester step the task never copied.
    const changed: OfficeFlowRoute = { ...copied, steps: [{ kind: 'develop' }, { kind: 'test' }, { kind: 'land' }] }
    await invoke(IPC.officeSetSettings, settingsPayload({ flowPlan: plan([changed], 'ship') }))

    await harness.callTool('developer', 'dev-1', 'office_report', {
      task_id: 't-1',
      status: 'done',
      message: 'Built it.'
    })
    await tick(20)

    // The copied route landed directly; the new plan's Tester step never ran.
    expect(harness.mergedWorktrees).toEqual(['wt-1'])
    expect(harness.toolCalls.some((call) => call.name === 'send_prompt' && call.args.session === 'tester-1')).toBe(false)
    expect(readTasks(harness.files)[0]?.status).toBe('done')
  })

  it('submitting a task stores flowRoute and flowVersion', async () => {
    const route: OfficeFlowRoute = {
      id: 'bug',
      name: 'Bug fix',
      match: { keywords: ['crash'] },
      steps: [{ kind: 'develop' }, { kind: 'land', landMode: 'merge' }]
    }
    const harness = setup({ sessions: [pm] })
    harness.files.set(CONFIG_PATH, settingsText({ flowPlan: { ...plan([route], 'bug'), version: 7 } }))
    await harness.wiring.start()

    await harness.wiring.submitTask({ title: 'Crash on login', description: 'The app crashes.' })

    const task = readTasks(harness.files)[0]
    expect(task?.flowRouteId).toBe('bug')
    expect(task?.flowRoute).toEqual(route)
    expect(task?.flowVersion).toBe(7)
  })

  it('bumps the plan version on a changed save and keeps it on an identical one', async () => {
    const first: OfficeFlowRoute = {
      id: 'bug',
      name: 'Bug fix',
      match: {},
      steps: [{ kind: 'develop' }, { kind: 'land' }]
    }
    const harness = setup()
    harness.files.set(CONFIG_PATH, settingsText({ flowPlan: { ...plan([first]), version: 2 } }))
    await harness.wiring.start()

    await invoke(IPC.officeSetSettings, settingsPayload({ flowPlan: { ...plan([first]), version: 2 } }))
    expect(savedPlanVersion(harness.files)).toBe(2)

    const changed: OfficeFlowRoute = { ...first, steps: [{ kind: 'develop' }, { kind: 'test' }, { kind: 'land' }] }
    await invoke(IPC.officeSetSettings, settingsPayload({ flowPlan: { ...plan([changed]), version: 2 } }))
    expect(savedPlanVersion(harness.files)).toBe(3)

    // A save with no change is not a new plan.
    await invoke(IPC.officeSetSettings, settingsPayload({ flowPlan: { ...plan([changed]), version: 3 } }))
    expect(savedPlanVersion(harness.files)).toBe(3)
  })

  it('lists a flow warning for a review step naming a switched-off adviser', async () => {
    const route: OfficeFlowRoute = {
      id: 'ship',
      name: 'Feature',
      match: {},
      steps: [{ kind: 'develop' }, { kind: 'review', role: 'sa' }]
    }
    const harness = setup()
    harness.files.set(
      CONFIG_PATH,
      settingsText({
        flowPlan: plan([route]),
        workflow: { ...defaultOfficeSettingsFile().workflow, disabledRoles: ['sa'] }
      })
    )
    await harness.wiring.start()

    const snapshot = await harness.wiring.snapshot()

    expect(snapshot.flowWarnings).toContainEqual({
      routeId: 'ship',
      text: 'Route "Feature" step 2: the Solution Architect is switched off.'
    })
  })

  it("ties an approval question to its task, step and attempt and asks it as the task's owner", async () => {
    const { question } = await approvalHeld({ ownerRole: 'pm' })

    expect(question?.askedBy).toBe('pm')
    expect(question?.flow).toEqual({ taskId: 't-1', step: 2, attempt: 2 })
    expect(question?.context.startsWith('[flow approval]')).toBe(true)
    expect(question?.text).toContain('Ready to ship?')
  })

  it('records an answer for an older attempt without moving the flow', async () => {
    const { harness, question } = await approvalHeld()
    // The person answers the approval the app raised at attempt 1, while the task is on attempt 2.
    rewriteQuestion(harness.files, { flow: { taskId: 't-1', step: 2, attempt: 1 } })

    await invoke(IPC.officeAnswerQuestions, [{ questionId: question?.id ?? '', selected: ['yes'], text: '' }])
    await tick(20)

    const task = readTasks(harness.files)[0]
    expect(task?.flowStep).toBe(2)
    // The hold ends and the task goes back to where it was; the stale answer moves nothing.
    expect(task?.status).toBe('review')
    expect(task?.notes).toContain('An answer for an older step was recorded; nothing moved.')
    expect(harness.mergedWorktrees).toEqual([])
    expect(harness.ghCalls.some((call) => call.args[0] === 'pr' && call.args[1] === 'create')).toBe(false)
  })

  it('answers an expired approval as yes on the periodic tick and the flow continues', async () => {
    const { harness, question } = await approvalHeld()
    rewriteQuestion(harness.files, { expiresAt: 900 })

    await harness.fireTimers(30_000)
    await tick(20)

    const task = readTasks(harness.files)[0]
    expect(task?.status).toBe('done')
    expect(task?.flowStep).toBe(3)
    expect(task?.pr).toMatchObject({ number: 7, state: 'open' })
    expect(readQuestions(harness.files)[0]?.status).toBe('answered')
    expect(readQuestions(harness.files)[0]?.id).toBe(question?.id)
  })

  it('skips an approve step without when for a small diff and asks for a migration change', async () => {
    const route: OfficeFlowRoute = {
      id: 'risky-ship',
      name: 'Risky ship',
      match: {},
      steps: [{ kind: 'develop' }, { kind: 'review', role: 'sa' }, { kind: 'approve' }, { kind: 'land' }]
    }
    const small = setup({
      sessions: [techLead, developer, sa],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      git: (_cwd, args) => (args[0] === 'diff' ? '3\t1\tsrc/a.ts' : null)
    })
    small.files.set(CONFIG_PATH, settingsText({ flowPlan: plan([route], 'risky-ship') }))
    writeTasks(small.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'review',
        developerSession: 'dev-1',
        flowRouteId: 'risky-ship',
        flowStep: 1
      })
    ])
    await small.wiring.start()
    await small.callTool('sa', 'sa-1', 'office_review_report', {
      task_id: 't-1',
      verdict: 'approve',
      summary: 'Looks right.'
    })
    await tick(20)

    expect(readQuestions(small.files)).toEqual([])
    expect(small.mergedWorktrees).toEqual(['wt-1'])
    expect(readTasks(small.files)[0]?.notes).toContain('Approve step skipped: not risky.')

    const risky = setup({
      sessions: [techLead, developer, sa],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      git: (_cwd, args) => (args[0] === 'diff' ? '3\t1\tdb/migrations/001.sql' : null)
    })
    risky.files.set(CONFIG_PATH, settingsText({ flowPlan: plan([route], 'risky-ship') }))
    writeTasks(risky.files, [
      storedTask({
        id: 't-1',
        title: 'Add the audit table',
        status: 'review',
        developerSession: 'dev-1',
        flowRouteId: 'risky-ship',
        flowStep: 1
      })
    ])
    await risky.wiring.start()
    await risky.callTool('sa', 'sa-1', 'office_review_report', {
      task_id: 't-1',
      verdict: 'approve',
      summary: 'Looks right.'
    })
    await tick(20)

    const question = readQuestions(risky.files)[0]
    expect(question?.context.startsWith('[flow approval]')).toBe(true)
    expect(question?.context).toContain('touches db/migrations/001.sql')
    expect(readTasks(risky.files)[0]?.status).toBe('pending-question')
    expect(risky.mergedWorktrees).toEqual([])
  })

  /** Built-in auto-land with the files the fake git reports as changed (the risk check reads --numstat). */
  function autoLandHarness(numstat: string) {
    const harness = setup({
      sessions: [developer],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      git: (_cwd, args) => {
        if (args[0] === 'diff') return numstat
        return null
      }
    })
    harness.files.set(
      CONFIG_PATH,
      settingsText({
        workflow: {
          ...defaultOfficeSettingsFile().workflow,
          autoLand: true,
          testBeforeDone: false,
          reviewer: '',
          reviewBeforeLand: false
        }
      })
    )
    // A sub-task closes (and auto-lands) on its developer's done; a user task would ask for its report first.
    writeTasks(harness.files, [
      storedTask({ id: 'p-1', title: 'Audit log', status: 'in-progress', origin: 'user' }),
      storedTask({
        id: 't-1',
        title: 'Add the audit table',
        status: 'in-progress',
        origin: 'techlead',
        parentId: 'p-1',
        developerSession: 'dev-1',
        repoId: 'r1'
      })
    ])
    return harness
  }

  it('holds a risky auto-land in a [risk approval] question and lands it on a yes', async () => {
    const harness = autoLandHarness('3\t1\tdb/migrations/001.sql')
    await harness.wiring.start()

    await harness.callTool('developer', 'dev-1', 'office_report', {
      task_id: 't-1',
      status: 'done',
      message: 'Built it.'
    })
    await tick(20)

    const question = readQuestions(harness.files)[0]
    expect(question?.context.startsWith('[risk approval]')).toBe(true)
    expect(readTasks(harness.files).find((task) => task.id === 't-1')?.status).toBe('pending-question')
    expect(harness.mergedWorktrees).toEqual([])

    await invoke(IPC.officeAnswerQuestions, [{ questionId: question?.id ?? '', selected: ['yes'], text: '' }])
    await tick(20)

    expect(readTasks(harness.files).find((task) => task.id === 't-1')?.status).toBe('done')
    expect(harness.mergedWorktrees).toEqual(['wt-1'])
  })

  it('sends the developer the risk reasons on a no to landing', async () => {
    const harness = autoLandHarness('3\t1\tdb/migrations/001.sql')
    await harness.wiring.start()

    await harness.callTool('developer', 'dev-1', 'office_report', {
      task_id: 't-1',
      status: 'done',
      message: 'Built it.'
    })
    await tick(20)
    const question = readQuestions(harness.files)[0]

    await invoke(IPC.officeAnswerQuestions, [
      { questionId: question?.id ?? '', selected: ['no'], text: 'The migration is too risky.' }
    ])
    await tick(20)

    const task = readTasks(harness.files).find((task) => task.id === 't-1')
    expect(task?.status).toBe('in-progress')
    expect(task?.attempt).toBe(1)
    expect(harness.mergedWorktrees).toEqual([])
    expect(lastPrompt(harness, 'dev-1')).toContain('touches db/migrations/001.sql')
  })

  it('gives the reviewer the worktree only while reviewerRunsCode is on', async () => {
    const route: OfficeFlowRoute = {
      id: 'review-only',
      name: 'Review it',
      match: {},
      steps: [{ kind: 'develop' }, { kind: 'review', role: 'sa' }]
    }
    const withCode = setup({
      sessions: [techLead, developer, sa],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      git: (_cwd, args) => (args[0] === 'diff' ? 'diff --git a/a b/a\n+line\n' : null)
    })
    withCode.files.set(CONFIG_PATH, settingsText({ flowPlan: plan([route], 'review-only') }))
    writeTasks(withCode.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        developerSession: 'dev-1',
        flowRouteId: 'review-only'
      })
    ])
    await withCode.wiring.start()
    await withCode.callTool('developer', 'dev-1', 'office_report', {
      task_id: 't-1',
      status: 'done',
      message: 'Built it.'
    })

    const withCodeBrief = lastPrompt(withCode, 'sa-1')
    expect(withCodeBrief).toContain('then work in C:\\wt\\ada')

    const diffOnly = setup({
      sessions: [techLead, developer, sa],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      git: (_cwd, args) => (args[0] === 'diff' ? 'diff --git a/a b/a\n+line\n' : null)
    })
    diffOnly.files.set(
      CONFIG_PATH,
      settingsText({
        flowPlan: plan([route], 'review-only'),
        workflow: { ...defaultOfficeSettingsFile().workflow, reviewerRunsCode: false }
      })
    )
    writeTasks(diffOnly.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        developerSession: 'dev-1',
        flowRouteId: 'review-only'
      })
    ])
    await diffOnly.wiring.start()
    await diffOnly.callTool('developer', 'dev-1', 'office_report', {
      task_id: 't-1',
      status: 'done',
      message: 'Built it.'
    })

    const diffOnlyBrief = lastPrompt(diffOnly, 'sa-1')
    expect(diffOnlyBrief).toContain('review only the diff file')
    expect(diffOnlyBrief).not.toContain('then work in C:\\wt\\ada')
  })

  it('officeMetrics returns the days it covered and refuses days 0', async () => {
    const harness = setup()
    await harness.wiring.start()

    const metrics = (await invoke(IPC.officeMetrics, 7)) as { days: number }
    expect(metrics.days).toBe(7)

    await expect(invoke(IPC.officeMetrics, 0)).rejects.toThrow('days must be a whole number from 1 to 365.')
  })
})
