// Office mode (D121): the person's own flow — the PM compiles it and the task follows it.

import { describe, expect, it } from 'vitest'

import {
  CONFIG_PATH,
  IPC,
  QUESTIONS_PATH,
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
  OfficeFlowRoute
} from './testHelpers'

describe("createOfficeWiring D121 the person's own flow", () => {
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
  const ba = session({ id: 'ba-1', name: 'Business Analyst', officeRole: 'ba' })
  const tester = session({ id: 'tester-1', name: 'Tester · t-1', officeRole: 'tester' })

  function plan(routes: readonly OfficeFlowRoute[], defaultRouteId = ''): OfficeFlowPlan {
    return { prompt: 'My own flow.', routes, defaultRouteId, compiledAt: 1 }
  }

  // develop -> review(SA) -> approve -> land(PR): the route the approve tests follow.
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

  /** The Git/gh fakes a review diff and a PR open need. */
  function reviewAndPr(options: { readonly pr?: boolean } = {}) {
    return {
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      git: (_cwd: string, args: readonly string[]) => {
        if (args[0] === 'diff') return 'diff --git a/a b/a\n+line\n'
        if (options.pr !== false && args[0] === 'push') return ''
        return null
      },
      ...(options.pr === false
        ? {}
        : {
            gh: (_cwd: string, args: readonly string[]) => {
              if (args[0] !== 'pr') return '[]'
              if (args[1] === 'create') return 'https://github.com/o/r/pull/7'
              return JSON.stringify({
                url: 'https://github.com/o/r/pull/7',
                number: 7,
                state: 'OPEN',
                statusCheckRollup: []
              })
            }
          })
    }
  }

  it('compileFlow returns the plan the PM wrote, keeping the prompt and validating the routes', async () => {
    const answer = [
      '```json',
      JSON.stringify({
        prompt: 'the PM rewrote my words',
        routes: [
          {
            id: 'feature',
            name: 'Feature',
            match: { intent: 'build', keywords: ['Crash'] },
            steps: [{ kind: 'develop' }, { kind: 'review', role: 'sa' }]
          }
        ],
        defaultRouteId: 'feature'
      }),
      '```'
    ].join('\n')
    const harness = setup({ sessions: [pm], lastAnswer: answer })
    await harness.wiring.start()

    const compiled = (await invoke(
      IPC.officeCompileFlow,
      'bugs: just a developer; features: developer then SA'
    )) as OfficeFlowPlan

    // The person's words are kept (the PM's copy of them is overwritten) and the routes are normalized.
    expect(compiled.prompt).toBe('bugs: just a developer; features: developer then SA')
    expect(compiled.routes.map((route) => route.id)).toEqual(['feature'])
    expect(compiled.routes[0]?.match).toEqual({ intent: 'build', keywords: ['crash'] })
    expect(compiled.routes[0]?.steps).toEqual([{ kind: 'develop' }, { kind: 'review', role: 'sa' }])
    expect(compiled.defaultRouteId).toBe('feature')
    expect(compiled.compiledAt).toBe(1_000)
    const sent = String(
      harness.toolCalls.find((call) => call.name === 'send_prompt' && call.args.session === 'pm-1')?.args.text
    )
    expect(sent).toContain('bugs: just a developer; features: developer then SA')
    expect(sent).toContain('Answer with ONLY the JSON object')
  })

  it('compileFlow refuses an empty prompt and an answer that is not JSON', async () => {
    const harness = setup({ sessions: [pm], lastAnswer: '{ this is not json }' })
    await harness.wiring.start()

    await expect(invoke(IPC.officeCompileFlow, '   ')).rejects.toThrow('Write the flow first.')
    await expect(invoke(IPC.officeCompileFlow, 'bugs: just a developer')).rejects.toThrow(
      /The PM's flow is not valid: .*Write it more plainly and compile again/
    )
  })

  it('gives a submitted task the route its words match, or the plan default', async () => {
    // One harness per submit: the fixture's newId is a constant, so two tasks in one store would share an id.
    const matched = setup({ sessions: [pm] })
    matched.files.set(
      CONFIG_PATH,
      settingsText({
        flowPlan: plan(
          [
            { id: 'bug', name: 'Bug fix', match: { keywords: ['crash'] }, steps: [{ kind: 'develop' }] },
            { id: 'feature', name: 'Feature', match: { keywords: ['feature'] }, steps: [{ kind: 'develop' }] }
          ],
          'feature'
        )
      })
    )
    await matched.wiring.start()
    await matched.wiring.submitTask({ title: 'Crash on login', description: 'The app crashes.' })
    expect(readTasks(matched.files)[0]?.flowRouteId).toBe('bug')

    const fallback = setup({ sessions: [pm] })
    fallback.files.set(
      CONFIG_PATH,
      settingsText({
        flowPlan: plan(
          [
            { id: 'bug', name: 'Bug fix', match: { keywords: ['crash'] }, steps: [{ kind: 'develop' }] },
            { id: 'feature', name: 'Feature', match: { keywords: ['feature'] }, steps: [{ kind: 'develop' }] }
          ],
          'feature'
        )
      })
    )
    await fallback.wiring.start()
    // No keyword fits: the plan's default route is written instead.
    await fallback.wiring.submitTask({ title: 'Add dark mode', description: 'Follow the system theme.' })
    expect(readTasks(fallback.files)[0]?.flowRouteId).toBe('feature')
  })

  it('leaves flowRouteId off a submitted task when no flow is saved', async () => {
    const harness = setup({ sessions: [pm] })
    await harness.wiring.start()

    await harness.wiring.submitTask({ title: 'Add dark mode', description: 'Follow the system theme.' })

    expect(readTasks(harness.files)[0]?.flowRouteId).toBeUndefined()
  })

  /** A task held at the route's 'approve' step by a real SA approval: the Question hub holds the confirm. */
  async function approvalHeld() {
    const harness = setup({ sessions: [techLead, developer, sa], ...reviewAndPr() })
    harness.files.set(CONFIG_PATH, settingsText({ flowPlan: plan([ship], 'ship') }))
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'review',
        developerSession: 'dev-1',
        flowRouteId: 'ship',
        flowStep: 1
      })
    ])
    await harness.wiring.start()

    const reviewed = await harness.callTool('sa', 'sa-1', 'office_review_report', {
      task_id: 't-1',
      verdict: 'approve',
      summary: 'Looks right.'
    })
    const question = (
      JSON.parse(harness.files.get(QUESTIONS_PATH) ?? '{"questions":[]}') as {
        questions: { id: string; task: string; text: string; context: string }[]
      }
    ).questions[0]
    return { harness, reviewed, question }
  }

  it('advances a route from develop to the SA review with the review brief', async () => {
    const harness = setup({ sessions: [techLead, developer, sa], ...reviewAndPr() })
    harness.files.set(CONFIG_PATH, settingsText({ flowPlan: plan([ship], 'ship') }))
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1', flowRouteId: 'ship' })
    ])
    await harness.wiring.start()

    const answer = await harness.callTool('developer', 'dev-1', 'office_report', {
      task_id: 't-1',
      status: 'done',
      message: 'Built it.'
    })

    expect(answer).toContain('The app sent it to Solution Architect for review.')
    const task = readTasks(harness.files)[0]
    expect(task?.flowStep).toBe(1)
    expect(task?.status).toBe('review')
    const brief = String(
      harness.toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === 'sa-1').at(-1)?.args.text
    )
    expect(brief).toContain('Read the diff at')
    expect(brief).toContain('t-1.diff')
  })

  it('asks ONE Question-hub approval after the review, then lands with the PR on a yes', async () => {
    const { harness, reviewed, question } = await approvalHeld()

    expect(reviewed).toContain('The app asked you to approve it.')
    expect(question?.task).toBe('t-1')
    // The confirm carries the flow's own note and the hub marker applyAnswers keys on.
    expect(question?.context.startsWith('[flow approval]')).toBe(true)
    expect(question?.text).toContain('Ready to ship?')
    const held = readTasks(harness.files)[0]
    expect(held?.status).toBe('pending-question')
    expect(held?.flowStep).toBe(2)

    await invoke(IPC.officeAnswerQuestions, [{ questionId: question?.id ?? '', selected: ['yes'], text: '' }])
    await tick(20)

    const task = readTasks(harness.files)[0]
    expect(task?.status).toBe('done')
    expect(task?.flowStep).toBe(3)
    expect(task?.pr).toMatchObject({ number: 7, state: 'open' })
    expect(harness.ghCalls.some((call) => call.args[0] === 'pr' && call.args[1] === 'create')).toBe(true)
    expect(harness.mergedWorktrees).toEqual([])
  })

  it('sends the developer the reason on a no at the approval step', async () => {
    const { harness, question } = await approvalHeld()

    await invoke(IPC.officeAnswerQuestions, [
      { questionId: question?.id ?? '', selected: ['no'], text: 'The header is wrong.' }
    ])
    await tick(20)

    const task = readTasks(harness.files)[0]
    expect(task?.status).toBe('in-progress')
    expect(task?.flowStep).toBe(0)
    expect(task?.attempt).toBe(1)
    const brief = String(
      harness.toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === 'dev-1').at(-1)?.args.text
    )
    expect(brief).toContain('Reviewer found problems on t-1 (attempt 1)')
    expect(brief).toContain('The header is wrong.')
    expect(harness.ghCalls.some((call) => call.args[0] === 'pr' && call.args[1] === 'create')).toBe(false)
  })

  it('sends a test pass on a route to the BA review step', async () => {
    const route: OfficeFlowRoute = {
      id: 'bugfix',
      name: 'Bug fix',
      match: { intent: 'build' },
      steps: [{ kind: 'develop' }, { kind: 'test' }, { kind: 'review', role: 'ba' }]
    }
    const harness = setup({ sessions: [techLead, developer, ba, tester], ...reviewAndPr() })
    harness.files.set(CONFIG_PATH, settingsText({ flowPlan: plan([route], 'bugfix') }))
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'review',
        developerSession: 'dev-1',
        testerSession: 'tester-1',
        flowRouteId: 'bugfix',
        flowStep: 1
      })
    ])
    await harness.wiring.start()

    const answer = await harness.callTool('tester', 'tester-1', 'office_test_report', {
      task_id: 't-1',
      verdict: 'pass',
      summary: 'All green.'
    })

    expect(answer).toContain('The app sent it to Business Analyst for review.')
    expect(readTasks(harness.files)[0]?.flowStep).toBe(2)
    const brief = String(
      harness.toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === 'ba-1').at(-1)?.args.text
    )
    expect(brief).toContain('Read the diff at')
  })

  it('refuses an SA review while the route waits for the BA', async () => {
    const route: OfficeFlowRoute = {
      id: 'two-reviews',
      name: 'Two reviews',
      match: {},
      steps: [
        { kind: 'develop' },
        { kind: 'review', role: 'ba' },
        { kind: 'review', role: 'sa' }
      ]
    }
    const harness = setup({ sessions: [techLead, developer, sa, ba], ...reviewAndPr() })
    harness.files.set(CONFIG_PATH, settingsText({ flowPlan: plan([route]) }))
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'review',
        developerSession: 'dev-1',
        flowRouteId: 'two-reviews',
        flowStep: 1
      })
    ])
    await harness.wiring.start()

    await expect(
      harness.callTool('sa', 'sa-1', 'office_review_report', {
        task_id: 't-1',
        verdict: 'approve',
        summary: 'Fine by me.'
      })
    ).rejects.toThrow(/waits for Business Analyst's review, not yours/)
  })

  it('keeps the D114/D120 test-only behaviour when the flow has no route for the task', async () => {
    const harness = setup({ sessions: [tester] })
    // A build-only route with no default: a test-only task is left to the built-in logic (the flowEvent guard).
    harness.files.set(CONFIG_PATH, settingsText({ flowPlan: plan([ship]) }))
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'QA the fix',
        status: 'review',
        intent: 'test',
        ownerRole: 'tester',
        testerSession: 'tester-1'
      })
    ])
    await harness.wiring.start()

    await harness.callTool('tester', 'tester-1', 'office_test_report', {
      task_id: 't-1',
      verdict: 'pass',
      summary: 'All green.'
    })

    const task = readTasks(harness.files)[0]
    expect(task?.status).toBe('done')
    expect(task?.flowStep).toBeUndefined()
    expect(task?.notes).toContain('Closed: test-only PASS, report in the Reports inbox')
  })
})
