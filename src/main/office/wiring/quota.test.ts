// Office mode (D105): the usage limit and the app restart — the tasks that pause and continue again.

import { describe, expect, it } from 'vitest'

import {
  readTasks,
  runtime,
  session,
  setup,
  storedTask,
  tick,
  writeTasks
} from './testHelpers'

describe('createOfficeWiring D105 restart recovery', () => {
  const idle = session({ id: 'dev-idle', name: 'Idle', officeRole: 'developer' })
  const working = session({ id: 'dev-working', name: 'Working', officeRole: 'developer' })
  const STEP = (sessionId: string) => ({
    sessionId,
    label: 'Assignment',
    prompt: 'Build it.',
    at: 5
  })

  it('pauses the work nobody is doing, leaves a running turn alone and skips a task with no step', async () => {
    const { wiring, files } = setup({
      sessions: [idle, working],
      runtimes: { 'dev-working': { ...runtime('dev-working'), activity: 'working' } }
    })
    writeTasks(files, [
      storedTask({ id: 'idle', title: 'Idle task', status: 'in-progress', developerSession: 'dev-idle', lastStep: STEP('dev-idle') }),
      storedTask({ id: 'running', title: 'Running task', status: 'assigned', developerSession: 'dev-working', lastStep: STEP('dev-working') }),
      storedTask({ id: 'gone', title: 'Gone', status: 'review', developerSession: 'dev-left', lastStep: STEP('dev-left') }),
      storedTask({ id: 'no-step', title: 'No step', status: 'planning' }),
      storedTask({ id: 'done', title: 'Done', status: 'done', developerSession: 'dev-idle', lastStep: STEP('dev-idle') })
    ])
    await wiring.start()

    const byId = new Map(readTasks(files).map((task) => [task.id, task]))
    // Its session is idle: the turn is not running any more.
    expect(byId.get('idle')?.paused).toEqual({ reason: 'restart', at: 1_000 })
    expect(byId.get('idle')?.notes).toContain('Paused: the app restarted')
    // Still working, so nothing was lost.
    expect(byId.get('running')?.paused).toBeUndefined()
    // A session the store no longer knows is gone, not working.
    expect(byId.get('gone')?.paused).toEqual({ reason: 'restart', at: 1_000 })
    expect(byId.get('no-step')?.paused).toBeUndefined()
    expect(byId.get('done')?.paused).toBeUndefined()
  })

  it('pauses once per app run, not on a second start', async () => {
    const { wiring, files } = setup({ sessions: [idle] })
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'Idle task', status: 'in-progress', developerSession: 'dev-idle', lastStep: STEP('dev-idle') })
    ])
    await wiring.start()
    await wiring.start()
    const task = readTasks(files)[0]
    expect(task?.notes.filter((note) => note === 'Paused: the app restarted')).toHaveLength(1)
  })
})

describe('createOfficeWiring D105 quota', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const developer = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer' })
  const architect = session({ id: 'sa-1', name: 'Architect', officeRole: 'sa' })
  const STEP = { sessionId: 'dev-1', label: 'Assignment to Ada', prompt: 'Build it.', at: 5 }

  it("pauses the developer's task when Claude's usage limit cuts the turn", async () => {
    const { wiring, files } = setup({ sessions: [developer] })
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1' })
    ])
    await wiring.start()

    wiring.onUsageLimit('dev-1')
    await tick(10)

    const task = readTasks(files)[0]
    expect(task?.paused).toEqual({ reason: 'quota', at: 1_000 })
    expect(task?.notes).toContain("Paused: Claude's usage limit")
  })

  it('continues the quota-paused tasks in order when the window resets', async () => {
    const { wiring, files, revived, toolCalls } = setup({ sessions: [developer] })
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'One', status: 'in-progress', developerSession: 'dev-1', lastStep: STEP, paused: { reason: 'quota', at: 2 } }),
      storedTask({ id: 't-2', title: 'Two', status: 'review', developerSession: 'dev-1', lastStep: STEP, paused: { reason: 'budget', at: 3 } })
    ])
    await wiring.start()

    wiring.onQuotaReset()
    await tick(20)

    const byId = new Map(readTasks(files).map((task) => [task.id, task]))
    expect(byId.get('t-1')?.paused).toBeUndefined()
    // Only the quota pause is the window reset's to continue.
    expect(byId.get('t-2')?.paused).toEqual({ reason: 'budget', at: 3 })
    expect(revived).toEqual(['dev-1'])
    expect(toolCalls.filter((call) => call.name === 'send_prompt')).toHaveLength(1)
  })

  it('treats an ask cut by the usage limit as busy, not as a slow adviser', async () => {
    const { wiring, callTool, releaseWait } = setup({
      sessions: [techLead, architect],
      holdFirstWait: true,
      waitResult: '"Architect" is still working after 300 s. Call wait_for_session again to keep waiting.'
    })
    await wiring.start()

    const ask = callTool('techlead', 'tl-1', 'office_ask', { role: 'sa', question: 'Which stack?' })
    await tick()
    wiring.onUsageLimit('sa-1')
    releaseWait()

    // D119: the tool never retries an unanswered ask; the asker hears that the adviser is busy.
    await expect(ask).resolves.toContain('Solution Architect is busy and did not answer within the wait')
  })
})
