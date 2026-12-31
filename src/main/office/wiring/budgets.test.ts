// Office mode (D105): the budget caps — the pause, the warning and the day raise with Continue (D120).

import { describe, expect, it } from 'vitest'

import {
  BUDGET_STATE_PATH,
  CONFIG_PATH,
  IPC,
  invoke,
  readTasks,
  runtime,
  session,
  settingsText,
  setup,
  storedTask,
  turn,
  writeTasks
} from './testHelpers'

describe('createOfficeWiring D105 continue and budget', () => {
  const developer = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer' })
  const STEP = { sessionId: 'dev-1', label: 'Assignment to Ada', prompt: 'Build the theme switch.', at: 5 }

  it('continues a paused task: the pause is cleared and the last step resent', async () => {
    const { wiring, files, toolCalls, revived } = setup({ sessions: [developer] })
    files.set(CONFIG_PATH, settingsText({ recovery: { autoContinueAfterRestart: false } }))
    writeTasks(files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        developerSession: 'dev-1',
        lastStep: STEP,
        paused: { reason: 'restart', at: 3 }
      })
    ])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'continue')

    const task = readTasks(files)[0]
    expect(task?.paused).toBeUndefined()
    expect(task?.notes).toContain('Continued by the user')
    expect(revived).toContain('dev-1')
    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sent).toHaveLength(1)
    expect(String(sent[0]?.args.text)).toBe('[Office] Retry of the last step: Build the theme switch.')
    expect(task?.lastStep).toEqual(STEP)
  })

  it('raises a budget-paused task cap to its spend plus one more per-task budget', async () => {
    const { wiring, files } = setup({
      sessions: [developer],
      turns: { 'dev-1': [turn('dev-1', 5, 0.15)] }
    })
    files.set(CONFIG_PATH, settingsText({ budget: { perTaskUsd: 0.1, perDayUsd: 0 } }))
    writeTasks(files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        developerSession: 'dev-1',
        lastStep: STEP,
        paused: { reason: 'budget', at: 3 }
      })
    ])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'continue')

    const task = readTasks(files)[0]
    expect(task?.paused).toBeUndefined()
    // 0.15 spent + 0.10 of new room.
    expect(task?.budgetUsd).toBeCloseTo(0.25)
  })

  it('refuses to continue a task that is not paused', async () => {
    const { wiring, files } = setup({ sessions: [developer] })
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'Live', status: 'in-progress' }),
      storedTask({ id: 't-2', title: 'Paused, no step', status: 'in-progress', paused: { reason: 'restart', at: 2 } })
    ])
    await wiring.start()

    await expect(invoke(IPC.officeTaskAction, 't-1', 'continue')).rejects.toThrow('Task t-1 is not paused.')
    // A pause with nothing to resend is not cleared: the task must not look active again.
    await expect(invoke(IPC.officeTaskAction, 't-2', 'continue')).rejects.toThrow('Nothing to resume yet for this task.')
    expect(readTasks(files).find((task) => task.id === 't-2')?.paused).toEqual({ reason: 'restart', at: 2 })
  })

  it('pauses the task and its active sub-tasks at the task cap, stops the developers and announces it', async () => {
    const second = session({ id: 'dev-2', name: 'Grace', officeRole: 'developer' })
    const { wiring, files, notices, sounds, toolCalls, fireTimers } = setup({
      sessions: [developer, second],
      turns: { 'dev-1': [turn('dev-1', 5, 0.15)] }
    })
    files.set(CONFIG_PATH, settingsText({ budget: { perTaskUsd: 0.1, perDayUsd: 0 } }))
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1' }),
      storedTask({ id: 'c-1', title: 'Theme switch', status: 'assigned', parentId: 't-1', developerSession: 'dev-2' }),
      storedTask({ id: 'c-done', title: 'Finished part', status: 'done', parentId: 't-1' })
    ])
    await wiring.start()

    await fireTimers(30_000)

    const byId = new Map(readTasks(files).map((task) => [task.id, task]))
    expect(byId.get('t-1')?.paused).toEqual({ reason: 'budget', at: 1_000, scope: 'task' })
    expect(byId.get('c-1')?.paused).toEqual({ reason: 'budget', at: 1_000, scope: 'task' })
    expect(byId.get('c-done')?.paused).toBeUndefined()
    // Esc stops each developer whose task the budget stopped.
    expect(toolCalls.filter((call) => call.name === 'press_keys').map((call) => call.args.session)).toEqual([
      'dev-1',
      'dev-2'
    ])
    expect(notices).toContainEqual({
      title: 'Office: budget reached',
      body: 'Dark mode — $0.15 / $0.10'
    })
    expect(sounds).toEqual(['office-question'])

    // A second check never pauses the same task again.
    await fireTimers(30_000)
    expect(readTasks(files).find((task) => task.id === 't-1')?.notes.filter((note) => note === 'Paused: the budget was reached')).toHaveLength(1)
  })

  it('continues past a day cap for the rest of the local day', async () => {
    const { wiring, files, fireTimers } = setup({
      sessions: [developer],
      runtimes: { 'dev-1': { ...runtime('dev-1'), activity: 'working' } },
      turns: { 'dev-1': [turn('dev-1', 5, 0.2)] }
    })
    files.set(CONFIG_PATH, settingsText({ budget: { perTaskUsd: 0, perDayUsd: 0.1 } }))
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1', lastStep: STEP })
    ])
    await wiring.start()

    await fireTimers(30_000)
    expect(readTasks(files)[0]?.paused).toEqual({ reason: 'budget', at: 1_000, scope: 'day' })

    await invoke(IPC.officeTaskAction, 't-1', 'continue')
    expect(readTasks(files)[0]?.paused).toBeUndefined()

    // The day is still over its cap, but the person allowed it: today is not paused again.
    await fireTimers(30_000)
    expect(readTasks(files)[0]?.paused).toBeUndefined()
  })
})

describe('createOfficeWiring D120 budget warnings and the day override', () => {
  const developer = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer' })
  const working = { 'dev-1': { ...runtime('dev-1'), activity: 'working' as const } }
  const STEP = { sessionId: 'dev-1', label: 'Assignment to Ada', prompt: 'Build it.', at: 5 }

  it('warns once when a task reaches 80% of its cap', async () => {
    const harness = setup({
      sessions: [developer],
      turns: { 'dev-1': [turn('dev-1', 500, 0.85)] }
    })
    harness.files.set(CONFIG_PATH, settingsText({ budget: { perTaskUsd: 1, perDayUsd: 0 } }))
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1' })
    ])
    await harness.wiring.start()

    await harness.fireTimers(30_000)
    await harness.fireTimers(30_000)

    expect(harness.notices.filter((notice) => notice.body === 'Dark mode used 80% of its budget')).toHaveLength(1)
    expect(readTasks(harness.files)[0]?.budgetWarned).toBe(true)
  })

  it('keeps the day cap Continue raised after a restart of the app', async () => {
    const first = setup({
      sessions: [developer],
      runtimes: working,
      turns: { 'dev-1': [turn('dev-1', 500, 0.2)] }
    })
    first.files.set(CONFIG_PATH, settingsText({ budget: { perTaskUsd: 0, perDayUsd: 0.1 } }))
    writeTasks(first.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1', lastStep: STEP })
    ])
    await first.wiring.start()

    await first.fireTimers(30_000)
    expect(readTasks(first.files)[0]?.paused).toMatchObject({ reason: 'budget' })

    await invoke(IPC.officeTaskAction, 't-1', 'continue')
    const saved = first.files.get(BUDGET_STATE_PATH) ?? ''
    expect(JSON.parse(saved).capUsd).toBeCloseTo(0.3)

    // A new wiring on the same folder reads the raise back and does not pause today again.
    const second = setup({
      sessions: [developer],
      runtimes: working,
      turns: { 'dev-1': [turn('dev-1', 500, 0.2)] },
      initialFiles: [[BUDGET_STATE_PATH, saved]]
    })
    second.files.set(CONFIG_PATH, settingsText({ budget: { perTaskUsd: 0, perDayUsd: 0.1 } }))
    writeTasks(second.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1', lastStep: STEP })
    ])
    await second.wiring.start()

    await second.fireTimers(30_000)

    expect(readTasks(second.files)[0]?.paused).toBeUndefined()
    expect((await second.wiring.snapshot()).todayCapUsd).toBeCloseTo(0.3)
  })
})
