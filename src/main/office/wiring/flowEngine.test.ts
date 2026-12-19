// Office mode (D120): the flow engine — the app's own moves, the developer slots and the activity log.

import { describe, expect, it } from 'vitest'

import {
  CONFIG_PATH,
  IPC,
  USER_DATA,
  defaultOfficeSettingsFile,
  invoke,
  join,
  readTasks,
  session,
  settingsText,
  setup,
  storedTask,
  tick,
  turn,
  worktree,
  writeTasks
} from './testHelpers'
import type {
  OfficeSettingsFile
} from './testHelpers'

describe('createOfficeWiring D120 flow, slots and activity', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const developer = session({
    id: 'dev-1',
    name: 'Ada',
    officeRole: 'developer',
    cwd: 'C:\wt\ada',
    worktreeId: 'wt-1'
  })
  const tester = session({ id: 'tester-1', name: 'Tester · t-1', officeRole: 'tester' })

  /** The default workflow with the switches a flow test needs changed. */
  function workflow(patch: Partial<OfficeSettingsFile['workflow']> = {}): OfficeSettingsFile['workflow'] {
    return { ...defaultOfficeSettingsFile().workflow, ...patch }
  }

  it('sends a developer done to the Tester with the acceptance criteria, attempt and the repo commands', async () => {
    const harness = setup({ sessions: [techLead, developer] })
    harness.files.set(
      CONFIG_PATH,
      settingsText({
        workflow: workflow({ testBeforeDone: true }),
        repoCommands: { r1: { test: 'npm test', build: 'npm run build', setup: '', copyFiles: [] } }
      })
    )
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        developerSession: 'dev-1',
        repoId: 'r1',
        acceptance: ['The toggle works']
      })
    ])
    await harness.wiring.start()

    const answer = await harness.callTool('developer', 'dev-1', 'office_report', {
      task_id: 't-1',
      status: 'done',
      message: 'Built it.'
    })

    expect(answer).toContain('The app sent it to the Tester.')
    const task = readTasks(harness.files)[0]
    expect(task?.status).toBe('review')
    expect(task?.attempt).toBe(1)
    expect(task?.notes).toContain('Office sent it to the Tester')
    expect(harness.created[0]?.name).toBe('Tester · t-1')
    const brief = String(
      harness.toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === 'created-1').at(-1)
        ?.args.text
    )
    expect(brief).toContain('[Office] Test task t-1')
    expect(brief).toContain('The toggle works')
    expect(brief).toContain('Run: npm test')
    expect(brief).toContain('Run: npm run build')
    expect(brief).toContain('This is attempt 1')
  })

  it('sends a Tester fail straight back to the developer with a new attempt', async () => {
    const harness = setup({ sessions: [techLead, developer, tester] })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'review',
        developerSession: 'dev-1',
        testerSession: 'tester-1'
      })
    ])
    await harness.wiring.start()

    const answer = await harness.callTool('tester', 'tester-1', 'office_test_report', {
      task_id: 't-1',
      verdict: 'fail',
      summary: 'Suite red.'
    })

    expect(answer).toContain('The app sent it back to the developer.')
    const task = readTasks(harness.files)[0]
    expect(task?.status).toBe('in-progress')
    expect(task?.attempt).toBe(1)
    const brief = String(
      harness.toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === 'dev-1').at(-1)
        ?.args.text
    )
    expect(brief).toContain('Tester found problems on t-1 (attempt 1)')
    expect(brief).toContain('Suite red.')
  })

  it('closes a sub-task and asks the Tech Lead for the parent report', async () => {
    const harness = setup({ sessions: [techLead, developer] })
    writeTasks(harness.files, [
      storedTask({ id: 'p-1', title: 'Big feature', status: 'in-progress', origin: 'user' }),
      storedTask({
        id: 't-1',
        title: 'Part one',
        status: 'in-progress',
        origin: 'techlead',
        parentId: 'p-1',
        developerSession: 'dev-1'
      })
    ])
    await harness.wiring.start()

    const answer = await harness.callTool('developer', 'dev-1', 'office_report', {
      task_id: 't-1',
      status: 'done',
      message: 'Part done.'
    })

    expect(answer).toContain('The app closed the task.')
    const tasks = readTasks(harness.files)
    expect(tasks.find((task) => task.id === 't-1')?.status).toBe('done')
    expect(tasks.find((task) => task.id === 't-1')?.notes).toContain('Closed by Office: tested/reviewed')
    const brief = String(
      harness.toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === 'tl-1').at(-1)?.args
        .text
    )
    expect(brief).toContain('[Office] Every sub-task of p-1')
    expect(brief).toContain('t-1')

    // D120: the app's own move is in the task's activity.
    const entries = (await invoke(IPC.officeTaskActivity, 't-1')) as { readonly kind: string }[]
    expect(entries.some((entry) => entry.kind === 'flow')).toBe(true)
  })

  it('asks the Tech Lead for the report of a user task that has none', async () => {
    const harness = setup({ sessions: [techLead, developer] })
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1' })
    ])
    await harness.wiring.start()

    const answer = await harness.callTool('developer', 'dev-1', 'office_report', {
      task_id: 't-1',
      status: 'done',
      message: 'Built it.'
    })

    expect(answer).toContain('The app asked the Tech Lead for the report.')
    expect(readTasks(harness.files)[0]?.status).toBe('review')
    const brief = String(
      harness.toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === 'tl-1').at(-1)?.args
        .text
    )
    expect(brief).toContain('Write the completion report')
  })

  it('leaves the Tech Lead path alone when autoFlow is off', async () => {
    const harness = setup({ sessions: [techLead, developer] })
    harness.files.set(CONFIG_PATH, settingsText({ workflow: workflow({ autoFlow: false }) }))
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1' })
    ])
    await harness.wiring.start()

    const answer = await harness.callTool('developer', 'dev-1', 'office_report', {
      task_id: 't-1',
      status: 'done',
      message: 'Built it.'
    })

    expect(answer).not.toContain('The app')
    expect(readTasks(harness.files)[0]?.status).toBe('review')
    const brief = String(
      harness.toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === 'tl-1').at(-1)?.args
        .text
    )
    expect(brief).toContain('reported on t-1')
  })

  it('writes the developer branch diff and sends it to the reviewer', async () => {
    const reviewer = session({ id: 'sa-1', name: 'Solution Architect', officeRole: 'sa' })
    const harness = setup({
      sessions: [techLead, developer, reviewer],
      worktrees: [worktree('wt-1', 'r1', 'C:\\wt\\ada')],
      git: (_cwd, args) => (args[0] === 'diff' ? 'diff --git a/a b/a\n+line\n' : null)
    })
    harness.files.set(CONFIG_PATH, settingsText({ workflow: workflow({ reviewer: 'sa' }) }))
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1' })
    ])
    await harness.wiring.start()

    const answer = await harness.callTool('developer', 'dev-1', 'office_report', {
      task_id: 't-1',
      status: 'done',
      message: 'Built it.'
    })

    expect(answer).toContain('The app sent it to Solution Architect for review.')
    expect(harness.files.get(join(USER_DATA, 'office', 'reviews', 't-1.diff'))).toContain('diff --git')
    expect(readTasks(harness.files)[0]?.notes).toContain('Office sent it to Solution Architect for review')
    const brief = String(
      harness.toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === 'sa-1').at(-1)?.args
        .text
    )
    expect(brief).toContain('Read the diff at')
    expect(brief).toContain('t-1.diff')
  })

  it('drains the developer queue when a task closes and a slot frees', async () => {
    const harness = setup({ sessions: [techLead, developer] })
    harness.files.set(CONFIG_PATH, settingsText({ workflow: workflow({ maxParallelDevelopers: 1 }) }))
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'First', status: 'in-progress', developerSession: 'dev-1' }),
      storedTask({ id: 't-2', title: 'Second', status: 'planning' })
    ])
    await harness.wiring.start()

    const queued = await harness.callTool('techlead', 'tl-1', 'office_assign_developer', {
      task_id: 't-2',
      name: 'Bob'
    })
    expect(queued).toContain('is queued')
    expect(readTasks(harness.files).find((task) => task.id === 't-2')?.queuedDeveloper).toMatchObject({
      name: 'Bob'
    })
    // D120: the screen sees the slot state and the queue.
    expect((await harness.wiring.snapshot()).developerSlots).toEqual({ running: 1, max: 1, queued: 1 })

    await harness.wiring.jarvis.taskAction('t-1', 'cancel')
    await tick(10)

    const second = readTasks(harness.files).find((task) => task.id === 't-2')
    expect(second?.status).toBe('assigned')
    expect(second?.developerSession).toBe('created-1')
    expect(second?.queuedDeveloper).toBeUndefined()
    expect(second?.attempt).toBe(1)
    expect(harness.created[0]?.name).toBe('Bob')
    const brief = String(
      harness.toolCalls.filter((call) => call.name === 'send_prompt' && call.args.session === 'created-1').at(-1)?.args
        .text
    )
    expect(brief).toContain('Task t-2')
  })

  it('lists a tool call in the task activity and adds its sessions turns with their cost', async () => {
    const harness = setup({ sessions: [techLead], turns: { 'dev-1': [turn('dev-1', 500, 0.25)] } })
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1' })
    ])
    await harness.wiring.start()

    await harness.callTool('techlead', 'tl-1', 'office_get_task', { task_id: 't-1' })
    const entries = (await invoke(IPC.officeTaskActivity, 't-1')) as {
      readonly kind: string
      readonly actor: string
      readonly text: string
      readonly costUsd?: number
    }[]

    const toolEntry = entries.find((entry) => entry.kind === 'tool')
    expect(toolEntry?.actor).toBe('Tech Lead')
    expect(toolEntry?.text).toContain('office_get_task:')
    expect(entries.find((entry) => entry.kind === 'turn')?.costUsd).toBe(0.25)
    await expect(invoke(IPC.officeTaskActivity, 'missing')).rejects.toThrow(/No task with id missing/)
  })
})
