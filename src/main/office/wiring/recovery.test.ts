// Office mode (D143): the stuck watchdog — the ladder for an idle owner and the missing owner.

import { describe, expect, it } from 'vitest'

import {
  CONFIG_PATH,
  defaultOfficeSettingsFile,
  readTasks,
  runtime,
  session,
  settingsText,
  setup,
  storedTask,
  writeQuestions,
  writeTasks
} from './testHelpers'
import type {
  OfficeSettingsFile
} from './testHelpers'

describe('createOfficeWiring D119 stuck watchdog', () => {
  const pm = session({ id: 'pm-1', name: 'Project Manager', officeRole: 'pm' })
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const tester = session({ id: 'tester-1', name: 'Tester · SHGHL-9 · genera', officeRole: 'tester' })

  function staleStep(sessionId: string, at = -400_000): { sessionId: string; label: string; prompt: string; at: number } {
    return { sessionId, label: 'Hand-off', prompt: 'Do it.', at }
  }

  it('nudges the ticket Tester of tester-owned work, not an adviser', async () => {
    const harness = setup({ sessions: [pm, techLead, tester] })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'QA the fix',
        status: 'in-progress',
        intent: 'test',
        ownerRole: 'tester',
        testerSession: 'tester-1',
        lastStep: staleStep('tester-1')
      })
    ])
    harness.setRuntime('tester-1', { ...runtime('tester-1'), activity: 'working' })
    await harness.wiring.start()
    // The app opened while it was working; now it went quiet and the watchdog must notice.
    harness.setRuntime('tester-1', undefined)

    await harness.fireTimers(60_000)

    const sends = harness.toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sends.map((call) => call.args.session)).toEqual(['tester-1'])
    expect(readTasks(harness.files)[0]?.stuck?.message).toContain('nudged the owner')
  })

  /** D143: moves the stored stuck marker back in time, as if `ms` had passed since the ladder's last move. */
  function ageStuck(files: Map<string, string>, ms: number): void {
    const stored = readTasks(files)[0]
    if (stored?.stuck === undefined) throw new Error('no stuck marker to age')
    writeTasks(files, [{ ...storedTask(stored), stuck: { ...stored.stuck, at: 1_000 - ms } }])
  }

  it('climbs the ladder for a PM-owned task: resend the last step, then the person, then slow checks, never a reroute', async () => {
    const harness = setup({ sessions: [pm] })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        ownerRole: 'pm',
        lastStep: staleStep('pm-1', -1_200_000),
        stuck: { role: 'pm', message: 'No progress; nudged the owner', at: -400_000, count: 1 }
      })
    ])
    harness.setRuntime('pm-1', { ...runtime('pm-1'), activity: 'working' })
    await harness.wiring.start()
    harness.setRuntime('pm-1', undefined)
    const sends = (): readonly string[] =>
      harness.toolCalls.filter((call) => call.name === 'send_prompt').map((call) => String(call.args.text))

    // 5 minutes after the nudge: the real last step goes again, and stays the task's last step.
    await harness.fireTimers(60_000)
    let task = readTasks(harness.files)[0]
    expect(sends()).toEqual(['[Office] Retry of the last step: Do it.'])
    expect(task?.stuck?.count).toBe(2)
    expect(task?.lastStep?.prompt).toBe('Do it.')

    // Too soon for the next move: nothing.
    await harness.fireTimers(60_000)
    expect(sends()).toHaveLength(1)

    // 5 more quiet minutes: left for the person (told once), nothing typed, the PM keeps it.
    ageStuck(harness.files, 300_000)
    await harness.fireTimers(60_000)
    task = readTasks(harness.files)[0]
    expect(sends()).toHaveLength(1)
    expect(task?.notes.join('\n')).toContain('waiting for the person')
    expect(task?.ownerRole).toBe('pm')
    expect(harness.notices.map((notice) => notice.title)).toEqual(['Office: Dark mode is stuck'])

    // Every 30 minutes after that: one cheap nudge, 3 at most; the card still says the person is needed.
    for (let check = 1; check <= 4; check += 1) {
      ageStuck(harness.files, 1_800_000)
      await harness.fireTimers(60_000)
    }
    task = readTasks(harness.files)[0]
    expect(sends()).toHaveLength(4)
    expect(sends()[1]).toContain('Status check on task t-1')
    expect(task?.stuck?.message).toContain('slow check 3/3; left for the person')
    expect(task?.notes.join('\n')).not.toContain('handed to the PM')
  })

  it('hands a quiet non-PM owner to the PM after the nudge and the resend', async () => {
    const ba = session({ id: 'ba-1', name: 'Business Analyst', officeRole: 'ba' })
    const harness = setup({ sessions: [pm, techLead, ba] })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'planning',
        ownerRole: 'ba',
        lastStep: staleStep('ba-1', -1_200_000),
        stuck: { role: 'ba', message: 'No progress; resent the last step', at: -400_000, count: 2 }
      })
    ])
    harness.setRuntime('ba-1', { ...runtime('ba-1'), activity: 'working' })
    await harness.wiring.start()
    harness.setRuntime('ba-1', undefined)

    await harness.fireTimers(60_000)

    const task = readTasks(harness.files)[0]
    expect(task?.ownerRole).toBeUndefined()
    expect(task?.notes.join('\n')).toContain('handed to the PM')
    // The PM's own ladder starts again from the beginning.
    expect(task?.stuck).toBeUndefined()
    expect(harness.toolCalls.filter((call) => call.name === 'send_prompt').map((call) => call.args.session)).toContain('pm-1')
  })

  it('retries a turn that ended on a temporary API error after 1, 3 and 10 minutes, then the ladder takes over', async () => {
    let clock = 1_000
    const harness = setup({ sessions: [pm, techLead, tester], io: { now: () => clock } })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'QA the fix',
        status: 'in-progress',
        intent: 'test',
        ownerRole: 'tester',
        testerSession: 'tester-1',
        lastStep: staleStep('tester-1', -100_000)
      })
    ])
    harness.setRuntime('tester-1', { ...runtime('tester-1'), activity: 'working' })
    await harness.wiring.start()
    harness.setRuntime('tester-1', undefined)
    const retries = (): number =>
      harness.toolCalls.filter((call) => String(call.args.text).includes('temporary error')).length

    harness.wiring.onAgentError('tester-1', 'API Error: 529 overloaded_error')
    // Within the first wait (1 minute): nothing typed, and the stuck ladder holds off too.
    clock += 30_000
    await harness.fireTimers(60_000)
    expect(retries()).toBe(0)
    expect(harness.toolCalls.filter((call) => call.name === 'send_prompt')).toEqual([])
    clock += 30_000
    await harness.fireTimers(60_000)
    expect(retries()).toBe(1)
    expect(String(harness.toolCalls.at(-1)?.args.text)).toContain('Automatic retry 1 of 3')
    expect(readTasks(harness.files)[0]?.notes.join('\n')).toContain('retry 1/3 after a temporary error')

    // The same error again: the second wait is 3 minutes, the third 10; then the ladder takes over.
    harness.wiring.onAgentError('tester-1', 'API Error: 529 overloaded_error')
    clock += 120_000
    await harness.fireTimers(60_000)
    expect(retries()).toBe(1)
    clock += 60_000
    await harness.fireTimers(60_000)
    expect(retries()).toBe(2)
    harness.wiring.onAgentError('tester-1', 'API Error: 529 overloaded_error')
    clock += 600_000
    await harness.fireTimers(60_000)
    expect(retries()).toBe(3)
    harness.wiring.onAgentError('tester-1', 'API Error: 529 overloaded_error')
    clock += 600_000
    await harness.fireTimers(60_000)
    expect(retries()).toBe(3)
    expect(harness.toolCalls.filter((call) => String(call.args.text).includes('Status check'))).toHaveLength(1)
  })

  it('never retries a non-Office session and skips retries when the switch is off', async () => {
    const harness = setup({ sessions: [pm, techLead, tester] })
    harness.files.set(CONFIG_PATH, settingsText({ recovery: { retryApiErrors: false } }))
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'QA the fix',
        status: 'in-progress',
        intent: 'test',
        ownerRole: 'tester',
        testerSession: 'tester-1',
        lastStep: staleStep('tester-1', -100_000)
      })
    ])
    harness.setRuntime('tester-1', { ...runtime('tester-1'), activity: 'working' })
    await harness.wiring.start()
    harness.setRuntime('tester-1', undefined)

    harness.wiring.onAgentError('tester-1', 'API Error: 500')
    harness.wiring.onAgentError('not-office', 'API Error: 500')
    await harness.fireTimers(60_000)

    expect(harness.toolCalls.filter((call) => String(call.args.text).includes('temporary error'))).toHaveLength(0)
  })

  it('interrupts a working owner whose screen stayed quiet 10 minutes, once, then leaves it for the person', async () => {
    const harness = setup({ sessions: [pm, techLead, tester], lastOutputAt: { 'tester-1': -700_000 } })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'QA the fix',
        status: 'in-progress',
        intent: 'test',
        ownerRole: 'tester',
        testerSession: 'tester-1',
        lastStep: staleStep('tester-1', -800_000)
      })
    ])
    harness.setRuntime('tester-1', { ...runtime('tester-1'), activity: 'working', activityAt: -800_000 })
    await harness.wiring.start()

    await harness.fireTimers(60_000)
    const keys = harness.toolCalls.filter((call) => call.name === 'press_keys')
    expect(keys.map((call) => call.args.keys)).toEqual([['esc']])
    const now = harness.toolCalls.filter((call) => call.name === 'send_prompt')
    expect(now.map((call) => call.args.when)).toEqual(['now'])
    expect(readTasks(harness.files)[0]?.notes.join('\n')).toContain('interrupted it and asked it to continue')

    // Still quiet on the next minute: no second Esc (the person is told only after another 10 minutes).
    await harness.fireTimers(60_000)
    expect(harness.toolCalls.filter((call) => call.name === 'press_keys')).toHaveLength(1)
    expect(harness.notices).toEqual([])
  })

  it('does not treat a working owner as hung while its screen keeps changing', async () => {
    const harness = setup({ sessions: [pm, techLead, tester], lastOutputAt: { 'tester-1': 500 } })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'QA the fix',
        status: 'in-progress',
        intent: 'test',
        ownerRole: 'tester',
        testerSession: 'tester-1',
        lastStep: staleStep('tester-1', -3_600_000)
      })
    ])
    harness.setRuntime('tester-1', { ...runtime('tester-1'), activity: 'working', activityAt: -3_600_000 })
    await harness.wiring.start()

    await harness.fireTimers(60_000)

    expect(harness.toolCalls.filter((call) => call.name === 'press_keys')).toEqual([])
    expect(harness.toolCalls.filter((call) => call.name === 'send_prompt')).toEqual([])
  })

  it('never types into an owner that waits for input: the person is told once', async () => {
    const harness = setup({ sessions: [pm, techLead, tester] })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'QA the fix',
        status: 'in-progress',
        intent: 'test',
        ownerRole: 'tester',
        testerSession: 'tester-1',
        lastStep: staleStep('tester-1', -800_000)
      })
    ])
    harness.setRuntime('tester-1', { ...runtime('tester-1'), activity: 'working' })
    await harness.wiring.start()
    harness.setRuntime('tester-1', { ...runtime('tester-1'), activity: 'needs-input', activityAt: -400_000 })

    await harness.fireTimers(60_000)
    await harness.fireTimers(60_000)

    expect(harness.toolCalls.filter((call) => call.name === 'send_prompt')).toEqual([])
    expect(harness.notices.map((notice) => notice.title)).toEqual(['Office: QA the fix needs you'])
    expect(readTasks(harness.files)[0]?.notes.join('\n')).toContain('waiting for input in its terminal')
  })

  it('continues a quota-paused task once a new Claude window started, even with reset notices off', async () => {
    const developer = session({ id: 'dev-1', name: 'Developer', officeRole: 'developer' })
    // The window that cut the turn ended; the poll already shows the next one (it resets in 5 hours from now-ish).
    const harness = setup({ sessions: [developer], claudeResetAt: 1_000 + 5 * 60 * 60_000 - 120_000 })
    harness.files.set(CONFIG_PATH, settingsText({ recovery: { autoContinueAfterRestart: false } }))
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        developerSession: 'dev-1',
        paused: { reason: 'quota', at: -3_000_000 },
        lastStep: staleStep('dev-1', -3_000_000)
      })
    ])
    await harness.wiring.start()

    await harness.fireTimers(60_000)

    expect(readTasks(harness.files)[0]?.paused).toBeUndefined()
    expect(harness.toolCalls.filter((call) => call.name === 'send_prompt').map((call) => call.args.session)).toEqual([
      'dev-1'
    ])
  })

  it('reports a quota resume that fails once; the stuck ladder then takes the task over', async () => {
    const developer = session({ id: 'dev-1', name: 'Developer', officeRole: 'developer' })
    const harness = setup({ sessions: [developer], claudeResetAt: null, failSendPrompt: 'the session is gone' })
    harness.files.set(CONFIG_PATH, settingsText({ recovery: { autoContinueAfterRestart: false } }))
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        developerSession: 'dev-1',
        paused: { reason: 'quota', at: -6 * 60 * 60_000 },
        lastStep: staleStep('dev-1', -6 * 60 * 60_000)
      })
    ])
    await harness.wiring.start()

    await harness.fireTimers(60_000)
    await harness.fireTimers(60_000)

    const sent = harness.toolCalls.filter((call) => call.name === 'send_prompt').map((call) => String(call.args.text))
    expect(sent[0]).toContain('[Office] Retry of the last step')
    // Continue cleared the pause, so the next minute is the ladder's nudge, not a second resume.
    expect(sent[1]).toContain('Status check on task t-1')
    expect(readTasks(harness.files)[0]?.paused).toBeUndefined()
    expect(harness.errors.filter((entry) => entry.includes('Office quota continue'))).toHaveLength(1)
  })

  it('continues a day-budget pause on the next local day, never a per-task cap pause (D144)', async () => {
    const developer = session({ id: 'dev-1', name: 'Developer', officeRole: 'developer' })
    const harness = setup({ sessions: [developer] })
    harness.files.set(CONFIG_PATH, settingsText({ recovery: { autoContinueAfterRestart: false } }))
    const yesterday = 1_000 - 24 * 60 * 60_000
    writeTasks(harness.files, [
      storedTask({
        id: 't-day',
        title: 'Day paused',
        status: 'in-progress',
        developerSession: 'dev-1',
        paused: { reason: 'budget', at: yesterday, scope: 'day' },
        lastStep: staleStep('dev-1', yesterday)
      }),
      storedTask({
        id: 't-cap',
        title: 'Cap paused',
        status: 'in-progress',
        developerSession: 'dev-1',
        paused: { reason: 'budget', at: yesterday, scope: 'task' },
        lastStep: staleStep('dev-1', yesterday)
      })
    ])
    await harness.wiring.start()

    await harness.fireTimers(60_000)

    const tasks = readTasks(harness.files)
    expect(tasks.find((task) => task.id === 't-day')?.paused).toBeUndefined()
    expect(tasks.find((task) => task.id === 't-cap')?.paused?.reason).toBe('budget')
  })

  it('reminds the person once at 1 hour of open questions, and does not answer for them (D144)', async () => {
    let clock = 1_000
    const harness = setup({ sessions: [pm, techLead], io: { now: () => clock } })
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Pricing page', status: 'pending-question', heldFrom: 'in-progress' })
    ])
    writeQuestions(harness.files, [
      { id: 'q-1', task: 't-1', text: 'Monthly or yearly first?' },
      { id: 'q-2', task: 't-1', text: 'Which currency?' }
    ])
    await harness.wiring.start()

    clock = 1 + 30 * 60_000
    await harness.fireTimers(60_000)
    expect(harness.notices).toEqual([])
    clock = 1 + 61 * 60_000
    await harness.fireTimers(60_000)
    await harness.fireTimers(60_000)
    expect(harness.notices.map((notice) => notice.title)).toEqual(['Office: Pricing page waits for you'])
    expect(harness.notices[0]?.body).toContain('2 questions wait for your answer (1h)')
    clock = 1 + 4 * 60 * 60_000
    await harness.fireTimers(60_000)
    expect(harness.notices).toHaveLength(2)
    expect(readTasks(harness.files)[0]?.status).toBe('pending-question')
    expect(harness.toolCalls.filter((call) => call.name === 'send_prompt')).toEqual([])
  })

  it('tells the person once when queued work waits behind tasks that cannot move (D144)', async () => {
    const busyDeveloper = session({ id: 'dev-9', name: 'Developer', officeRole: 'developer' })
    const harness = setup({ sessions: [pm, techLead, busyDeveloper] })
    // One slot, held by a task that waits for the person's answers: the queue cannot start anything by itself.
    harness.files.set(
      CONFIG_PATH,
      settingsText({
        recovery: { autoContinueAfterRestart: false },
        workflow: { ...defaultOfficeSettingsFile().workflow, maxParallelDevelopers: 1 }
      })
    )
    writeTasks(harness.files, [
      storedTask({ id: 't-held', title: 'Held work', status: 'pending-question', heldFrom: 'in-progress', developerSession: 'dev-9' }),
      storedTask({ id: 't-queued', title: 'Queued work', status: 'planning', queuedDeveloper: { name: 'Q', at: 1 } })
    ])
    await harness.wiring.start()

    await harness.fireTimers(60_000)
    await harness.fireTimers(60_000)

    expect(harness.notices.map((notice) => notice.title)).toEqual(['Office: Queued work is waiting'])
    const queued = readTasks(harness.files).find((task) => task.id === 't-queued')
    expect(queued?.notes.join('\n')).toContain('"Held work" cannot move by itself')
  })

  it('starts a brand-new office from the given settings, and leaves an existing one alone (D144)', async () => {
    const economy = (): OfficeSettingsFile => ({ ...defaultOfficeSettingsFile(), templates: { pm: { model: 'haiku', effort: 'low' } } })
    const fresh = setup({ sessions: [], newOfficeSettings: economy })
    await fresh.wiring.start()
    expect(JSON.parse(fresh.files.get(CONFIG_PATH) ?? '{}').templates).toEqual({ pm: { model: 'haiku', effort: 'low' } })

    const existing = setup({ sessions: [], newOfficeSettings: economy })
    writeTasks(existing.files, [storedTask({ id: 't-1', title: 'Old work', status: 'done' })])
    await existing.wiring.start()
    expect(existing.files.has(CONFIG_PATH)).toBe(false)
  })

  it('keeps a quota pause while the window that cut it is still running', async () => {
    const developer = session({ id: 'dev-1', name: 'Developer', officeRole: 'developer' })
    const harness = setup({ sessions: [developer], claudeResetAt: 1_000 + 60 * 60_000 })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        developerSession: 'dev-1',
        paused: { reason: 'quota', at: -60_000 },
        lastStep: staleStep('dev-1', -60_000)
      })
    ])
    await harness.wiring.start()

    await harness.fireTimers(60_000)

    expect(readTasks(harness.files)[0]?.paused?.reason).toBe('quota')
    expect(harness.toolCalls.filter((call) => call.name === 'send_prompt')).toEqual([])
  })

  it('reroutes a task whose owner session is gone to the PM once', async () => {
    const harness = setup({ sessions: [] })
    await harness.wiring.start()
    // Written after start: start recovery only sees what existed when the app opened.
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        developerSession: 'gone-1',
        lastStep: staleStep('gone-1', -600_000)
      })
    ])

    await harness.fireTimers(60_000)

    expect(harness.created.map((input) => input.officeRole)).toEqual(['pm'])
    const sends = harness.toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sends).toHaveLength(1)
    expect(sends[0]?.args.session).toBe('created-1')
    const task = readTasks(harness.files)[0]
    expect(task?.notes.join('\n')).toContain('was missing; rerouted to PM')
    expect(task?.ownerRole).toBeUndefined()
  })

  it('recreates the ticket Tester of a test task whose owner session is gone', async () => {
    const harness = setup({ sessions: [] })
    await harness.wiring.start()
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'QA the fix',
        status: 'in-progress',
        intent: 'test',
        ownerRole: 'tester',
        testerSession: 'gone-1',
        ticketId: 'SHGHL-9',
        lastStep: staleStep('gone-1', -600_000)
      })
    ])

    await harness.fireTimers(60_000)

    expect(harness.created.map((input) => input.officeRole)).toEqual(['tester'])
    expect(harness.created[0]?.name).toBe('Tester · SHGHL-9 · t-1')
    const task = readTasks(harness.files)[0]
    expect(task?.testerSession).toBe('created-1')
    expect(task?.notes.join('\n')).toContain('recreated the missing Tester')
    expect(harness.toolCalls.filter((call) => call.name === 'send_prompt')).toHaveLength(1)
  })

  it('reports a recovery that keeps failing once, not every minute', async () => {
    const harness = setup({ sessions: [], failCreateSession: 'the folder is gone' })
    await harness.wiring.start()
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'QA the fix',
        status: 'in-progress',
        intent: 'test',
        ownerRole: 'tester',
        testerSession: 'gone-1',
        lastStep: staleStep('gone-1', -600_000)
      })
    ])

    await harness.fireTimers(60_000)
    await harness.fireTimers(60_000)

    expect(harness.errors.filter((entry) => entry.startsWith('office stuck owner:'))).toHaveLength(1)
  })
})
