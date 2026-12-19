// Office mode (D123): the PM's round and the idle Office sessions it removes.

import { describe, expect, it } from 'vitest'

import {
  CONFIG_PATH,
  PM_ROUND_MS,
  USER_DATA,
  join,
  readTasks,
  runtime,
  session,
  settingsText,
  setup,
  storedTask,
  tick,
  writeTasks
} from './testHelpers'

describe('createOfficeWiring D123 PM round and idle Office sessions', () => {
  const pm = session({ id: 'pm-1', name: 'Project Manager', officeRole: 'pm' })
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })

  it('sends the PM one board prompt after 15 minutes while a task is open', async () => {
    const harness = setup({ sessions: [pm] })
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', ownerRole: 'techlead' })
    ])
    await harness.wiring.start()

    await harness.fireTimers(PM_ROUND_MS)

    const sends = harness.toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sends).toHaveLength(1)
    expect(sends[0]?.args.session).toBe('pm-1')
    expect(String(sends[0]?.args.text)).toContain('[Office] PM round (every 15 min):')
    expect(String(sends[0]?.args.text)).toContain('t-1')
    expect(String(sends[0]?.args.text)).toContain('owner techlead')
  })

  it('sends nothing when no task is open', async () => {
    const harness = setup({ sessions: [pm] })
    writeTasks(harness.files, [
      storedTask({ id: 't-done', title: 'Done', status: 'done' }),
      storedTask({ id: 't-backlog', title: 'Later', status: 'backlog' })
    ])
    await harness.wiring.start()

    await harness.fireTimers(PM_ROUND_MS)

    expect(harness.toolCalls.filter((call) => call.name === 'send_prompt')).toEqual([])
  })

  it('skips the next round when nothing the PM can act on changed (D143)', async () => {
    const harness = setup({ sessions: [pm] })
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', ownerRole: 'techlead' }),
      storedTask({ id: 't-2', title: 'Waits for you', status: 'pending-question', heldFrom: 'in-progress' })
    ])
    await harness.wiring.start()
    const rounds = (): number =>
      harness.toolCalls.filter((call) => String(call.args.text).includes('[Office] PM round')).length

    await harness.fireTimers(PM_ROUND_MS)
    expect(rounds()).toBe(1)
    await harness.fireTimers(PM_ROUND_MS)
    expect(rounds()).toBe(1)

    // A status change is news: the next round goes out.
    const [first, second] = readTasks(harness.files)
    if (first === undefined || second === undefined) throw new Error('tasks missing')
    writeTasks(harness.files, [{ ...storedTask(first), status: 'review' }, storedTask(second)])
    await harness.fireTimers(PM_ROUND_MS)
    expect(rounds()).toBe(2)
  })

  it('sends no round for a board where every open task waits for the person or is paused (D143)', async () => {
    const harness = setup({ sessions: [pm] })
    harness.files.set(CONFIG_PATH, settingsText({ recovery: { autoContinueAfterRestart: false } }))
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Waits', status: 'pending-question', heldFrom: 'in-progress' }),
      storedTask({ id: 't-2', title: 'Paused', status: 'in-progress', paused: { reason: 'budget', at: 1 } })
    ])
    await harness.wiring.start()

    await harness.fireTimers(PM_ROUND_MS)

    expect(harness.toolCalls.filter((call) => String(call.args.text).includes('[Office] PM round'))).toEqual([])
  })

  it('sends every round when the quiet PM round is switched off (D143)', async () => {
    const harness = setup({ sessions: [pm] })
    harness.files.set(CONFIG_PATH, settingsText({ recovery: { quietPmRound: false } }))
    writeTasks(harness.files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', ownerRole: 'techlead' })])
    await harness.wiring.start()

    await harness.fireTimers(PM_ROUND_MS)
    await harness.fireTimers(PM_ROUND_MS)

    expect(harness.toolCalls.filter((call) => String(call.args.text).includes('[Office] PM round'))).toHaveLength(2)
  })

  it('never interrupts a working PM: that round is skipped', async () => {
    const harness = setup({ sessions: [pm] })
    writeTasks(harness.files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress' })])
    harness.setRuntime('pm-1', { ...runtime('pm-1'), activity: 'working' })
    await harness.wiring.start()

    await harness.fireTimers(PM_ROUND_MS)

    expect(harness.toolCalls.filter((call) => call.name === 'send_prompt')).toEqual([])
  })

  it('removes an Office developer whose last activity is 4h+ old and logs it', async () => {
    const developer = session({
      id: 'dev-1',
      name: 'Ada',
      officeRole: 'developer',
      createdAt: -20 * 60 * 60_000
    })
    const harness = setup({ sessions: [developer] })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'done',
        developerSession: 'dev-1',
        landed: { at: 1, message: 'Merged into main.' }
      })
    ])
    await harness.wiring.start()

    await harness.fireTimers(PM_ROUND_MS)
    await tick(5)

    expect(harness.removedSessions).toEqual(['dev-1'])
    expect(harness.files.get(join(USER_DATA, 'office', 'activity', 'office.jsonl'))).toContain(
      'Removed Ada: no activity for 4h+'
    )
  })

  it('lets the PM nudge a task owner and appends its message', async () => {
    const harness = setup({ sessions: [pm, techLead] })
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', ownerRole: 'techlead' })
    ])
    await harness.wiring.start()

    const result = await harness.callTool('pm', 'pm-1', 'office_nudge', {
      task_id: 't-1',
      message: 'Any news on the theme?'
    })

    expect(result).toContain('t-1')
    const sends = harness.toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sends).toHaveLength(1)
    expect(sends[0]?.args.session).toBe('tl-1')
    expect(String(sends[0]?.args.text)).toContain('Any news on the theme?')
    expect(readTasks(harness.files)[0]?.lastStep).toMatchObject({ label: 'Nudge', sessionId: 'tl-1' })
  })

  it('stops the 15-minute round with the Office', async () => {
    const harness = setup({ sessions: [pm] })
    writeTasks(harness.files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress' })])
    await harness.wiring.start()
    expect(harness.timerCount(PM_ROUND_MS)).toBe(1)

    await harness.wiring.stop()
    await harness.fireTimers(PM_ROUND_MS)

    // The stopped round never schedules itself again.
    expect(harness.timerCount(PM_ROUND_MS)).toBe(1)
  })
})
