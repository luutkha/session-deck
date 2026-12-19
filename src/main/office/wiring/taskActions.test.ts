// Office mode (D104): the task actions of the window and Jarvis — retry, nudge, reroute and the
// backlog task the person starts.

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
  writeQuestions,
  writeTasks
} from './testHelpers'

describe('createOfficeWiring task actions', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const developer = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer' })
  // D111: cancel and reopen notices go through the PM now, not the Tech Lead.
  const pm = session({ id: 'pm-1', name: 'Project Manager', officeRole: 'pm' })

  const STEP = { sessionId: 'dev-1', label: 'Assignment to Ada', prompt: 'Build the theme switch.', at: 5 }

  it('retries the last step in its own session, waking it first, and keeps that step for the next retry', async () => {
    const { wiring, files, toolCalls, revived } = setup({ sessions: [techLead, developer] })
    // D143: auto-continue after a restart is on by default; off here so only the Retry types.
    files.set(CONFIG_PATH, settingsText({ recovery: { autoContinueAfterRestart: false } }))
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'assigned', lastStep: STEP })])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'retry')

    expect(revived).toContain('dev-1')
    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sent).toHaveLength(1)
    expect(sent[0]?.args.session).toBe('dev-1')
    expect(String(sent[0]?.args.text)).toBe('[Office] Retry of the last step: Build the theme switch.')
    expect(readTasks(files)[0]?.lastStep).toEqual(STEP)
  })

  it('refuses a retry with no step yet, and one while the task waits for the person', async () => {
    const { wiring, files } = setup({ sessions: [techLead] })
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'No step', status: 'assigned' }),
      storedTask({
        id: 't-2',
        title: 'On hold',
        status: 'pending-question',
        heldFrom: 'assigned',
        lastStep: STEP
      })
    ])
    await wiring.start()

    await expect(invoke(IPC.officeTaskAction, 't-1', 'retry')).rejects.toThrow('Nothing to retry yet for this task.')
    await expect(invoke(IPC.officeTaskAction, 't-2', 'retry')).rejects.toThrow(/waiting for the real person/)
  })

  it('nudges the developer of assigned, in-progress and review work', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [techLead, developer] })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1' })])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'nudge')

    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sent).toHaveLength(1)
    expect(sent[0]?.args.session).toBe('dev-1')
    expect(String(sent[0]?.args.text)).toBe(
      '[Office] Status check on task t-1: report where you are with office_report and continue.'
    )
    expect(readTasks(files)[0]?.lastStep).toMatchObject({ label: 'Nudge', sessionId: 'dev-1' })
  })

  it('keeps the real last step after a nudge, so Retry still resends the work', async () => {
    const { wiring, files } = setup({ sessions: [techLead, developer] })
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1', lastStep: STEP })
    ])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'nudge')

    expect(readTasks(files)[0]?.lastStep).toEqual(STEP)
  })

  it('nudges the Tech Lead when no developer owns the next step', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [techLead, developer] })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'planning' })])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'nudge')

    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sent).toHaveLength(1)
    expect(sent[0]?.args.session).toBe('tl-1')
    expect(String(sent[0]?.args.text)).toBe(
      '[Office] Status check on task t-1 (planning): continue it or tell me what blocks it.'
    )
  })

  it('cancels the task, notes who did it and tells the owner (PM), never the developer', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [pm, techLead, developer] })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1' })])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'cancel')

    const task = readTasks(files)[0]
    expect(task?.status).toBe('cancelled')
    expect(task?.notes).toContain('Cancelled by the user')
    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    // D119: the cancelled task's developer is only stopped (Esc), the owner hears about the cancel once.
    expect(sent.map((call) => call.args.session)).toEqual(['pm-1'])
    expect(String(sent[0]?.args.text)).toContain('cancelled by the user')
  })

  it('keeps the cancel when a notice cannot be sent', async () => {
    const { wiring, files, errors } = setup({ sessions: [pm, techLead], failSendPrompt: 'session is gone' })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'planning' })])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'cancel')

    expect(readTasks(files)[0]?.status).toBe('cancelled')
    expect(errors.join('\n')).toMatch(/cancel notice/)
  })

  it('cancels pressing Esc in the developer session before the one owner notice is sent', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [pm, techLead, developer] })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1' })])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'cancel')

    const calls = toolCalls.filter((call) => call.name === 'press_keys' || call.name === 'send_prompt')
    expect(calls[0]?.name).toBe('press_keys')
    expect(calls[0]?.args.session).toBe('dev-1')
    expect(calls[0]?.args.keys).toEqual(['esc'])
    expect(calls.filter((call) => call.name === 'send_prompt')).toHaveLength(1)
    expect(calls[1]?.args.session).toBe('pm-1')
  })

  it('withdraws the open questions of the cancelled task and of its sub-tasks', async () => {
    const { wiring, files } = setup({ sessions: [techLead] })
    writeTasks(files, [
      storedTask({ id: 'p-1', title: 'Dark mode', status: 'pending-question', heldFrom: 'in-progress' }),
      storedTask({ id: 'c-1', title: 'Theme', status: 'pending-question', heldFrom: 'assigned', parentId: 'p-1' }),
      storedTask({ id: 'other', title: 'Other', status: 'pending-question', heldFrom: 'assigned' })
    ])
    writeQuestions(files, [
      { id: 'q1', task: 'p-1', text: 'Which theme?' },
      { id: 'q2', task: 'c-1', text: 'Which default?' },
      { id: 'q3', task: 'other', text: 'A question for another task' }
    ])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 'p-1', 'cancel')

    const questions = (JSON.parse(files.get(QUESTIONS_PATH) ?? '{}') as {
      questions: { id: string; status: string; answer?: string }[]
    }).questions
    const byId = new Map(questions.map((question) => [question.id, question]))
    expect(byId.get('q1')?.status).toBe('withdrawn')
    expect(byId.get('q2')?.status).toBe('withdrawn')
    expect(byId.get('q1')?.answer).toBe('Withdrawn: the task was cancelled')
    // Another task's question is not the cancelled task's to close.
    expect(byId.get('q3')?.status).toBe('open')
  })

  it('refuses an unknown action and an unknown task', async () => {
    const { wiring, files } = setup()
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode' })])
    await wiring.start()

    await expect(invoke(IPC.officeTaskAction, 't-1', 'delete')).rejects.toThrow(/retry/)
    await expect(invoke(IPC.officeTaskAction, 'nope', 'nudge')).rejects.toThrow('No task with id nope.')
  })
})

describe('createOfficeWiring D104 task actions', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const developer = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer', worktreeId: 'wt-1' })
  // D111: a reopen goes back through the PM, which picks one owner again.
  const pm = session({ id: 'pm-1', name: 'Project Manager', officeRole: 'pm' })

  it('reopens a cancelled user task to planning and sends the brief to the PM again', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [pm, techLead] })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'cancelled' })])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'reopen')

    const task = readTasks(files)[0]
    expect(task?.status).toBe('planning')
    expect(task?.notes).toContain('Reopened by the user')
    expect(task?.notes).toContain('Sent to PM')
    expect(task?.events?.some((event) => event.text === 'Reopened: cancelled → planning')).toBe(true)
    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sent).toHaveLength(1)
    expect(sent[0]?.args.session).toBe('pm-1')
    const text = String(sent[0]?.args.text)
    expect(text).toContain('[Office] New task from the user (id t-1): Dark mode')
    expect(task?.lastStep).toMatchObject({ sessionId: 'pm-1', label: 'Brief to PM' })
  })

  it('asks the PM to route a reopened sub-task again', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [pm, techLead] })
    writeTasks(files, [
      storedTask({
        id: 'c-1',
        title: 'Theme switcher',
        status: 'cancelled',
        origin: 'techlead',
        parentId: 'p-1'
      })
    ])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 'c-1', 'reopen')

    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sent[0]?.args.session).toBe('pm-1')
    expect(String(sent[0]?.args.text)).toBe(
      '[Office] The user reopened task c-1 (Theme switcher); choose one owner again with office_handoff.'
    )
  })

  it('refuses to reopen a task that is not cancelled', async () => {
    const { wiring, files } = setup({ sessions: [techLead] })
    writeTasks(files, [
      storedTask({ id: 'done', title: 'Done', status: 'done', origin: 'techlead' }),
      storedTask({ id: 'live', title: 'Live', status: 'in-progress' })
    ])
    await wiring.start()

    await expect(invoke(IPC.officeTaskAction, 'done', 'reopen')).rejects.toThrow(/only a cancelled task/)
    await expect(invoke(IPC.officeTaskAction, 'live', 'reopen')).rejects.toThrow(/only a cancelled task/)
  })

  it('releases a hold without answers: the questions are withdrawn and the Tech Lead decides', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [techLead] })
    writeTasks(files, [
      storedTask({ id: 'p-1', title: 'Dark mode', status: 'pending-question', heldFrom: 'in-progress' }),
      storedTask({ id: 'c-1', title: 'Theme', status: 'pending-question', heldFrom: 'assigned', parentId: 'p-1' })
    ])
    writeQuestions(files, [
      { id: 'q1', task: 'p-1', text: 'Which theme wins?' },
      { id: 'q2', task: 'c-1', text: 'Should the old setting migrate?' }
    ])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 'p-1', 'release')

    const parent = readTasks(files).find((task) => task.id === 'p-1')
    expect(parent?.status).toBe('in-progress')
    expect(parent?.heldFrom).toBeUndefined()
    expect(parent?.notes).toContain('Hold released by the user')

    const questions = (JSON.parse(files.get(QUESTIONS_PATH) ?? '{}') as {
      questions: { id: string; status: string; answer?: string }[]
    }).questions
    for (const question of questions) {
      expect(question.status).toBe('withdrawn')
      expect(question.answer).toBe('Withdrawn: the person released the hold without answering')
    }

    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sent[0]?.args.session).toBe('tl-1')
    const text = String(sent[0]?.args.text)
    expect(text.startsWith('[Office] The person released the hold on task p-1 without answering:')).toBe(true)
    expect(text).toContain('- Which theme wins?')
    expect(text).toContain('- Should the old setting migrate?')
    expect(text).toContain('Decide with your best assumption, say which assumption in the task notes and the report, and continue.')
    expect(parent?.lastStep).toMatchObject({ label: 'Hold released' })
  })

  it('refuses to release a task that is not on hold', async () => {
    const { wiring, files } = setup({ sessions: [techLead] })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress' })])
    await wiring.start()

    await expect(invoke(IPC.officeTaskAction, 't-1', 'release')).rejects.toThrow(/only a task on hold/)
  })

  it('approves a waiting plan and tells the Tech Lead to start the developers', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [techLead] })
    writeTasks(files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'planning',
        plan: { text: '# Plan', at: 5, status: 'waiting' }
      })
    ])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'approve-plan')

    const task = readTasks(files)[0]
    expect(task?.plan).toEqual({ text: '# Plan', at: 5, status: 'approved' })
    expect(task?.notes).toContain('Plan approved by the user')
    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    expect(String(sent[0]?.args.text)).toBe(
      '[Office] The person approved your plan for task t-1. Continue: create and assign the developers.'
    )
    expect(task?.lastStep).toMatchObject({ label: 'Plan approved' })
  })

  it("sends the person's changes back to the Tech Lead", async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [techLead] })
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'planning', plan: { text: '# Plan', at: 5, status: 'waiting' } })
    ])
    await wiring.start()

    await invoke(IPC.officePlanFeedback, 't-1', '  Use Postgres, not SQLite.  ')

    const task = readTasks(files)[0]
    expect(task?.plan).toEqual({ text: '# Plan', at: 5, status: 'changes-requested', feedback: 'Use Postgres, not SQLite.' })
    expect(task?.notes).toContain('Plan changes requested')
    const text = String(toolCalls.find((call) => call.name === 'send_prompt')?.args.text)
    expect(text).toContain('[Office] The person asks for changes to your plan for task t-1:\nUse Postgres, not SQLite.')
    expect(text.endsWith('Revise the plan and send it again with office_submit_plan.')).toBe(true)
  })

  it('refuses plan feedback without a waiting plan, an empty text and an unknown task', async () => {
    const { wiring, files } = setup({ sessions: [techLead] })
    writeTasks(files, [
      storedTask({ id: 'no-plan', title: 'No plan', status: 'planning' }),
      storedTask({ id: 'approved', title: 'Approved', status: 'planning', plan: { text: '# P', at: 5, status: 'approved' } })
    ])
    await wiring.start()

    await expect(invoke(IPC.officePlanFeedback, 'no-plan', 'Change it.')).rejects.toThrow(/no plan waiting/)
    await expect(invoke(IPC.officePlanFeedback, 'approved', 'Change it.')).rejects.toThrow(/no plan waiting/)
    await expect(invoke(IPC.officePlanFeedback, 'nope', 'Change it.')).rejects.toThrow('No task with id nope.')
    await expect(invoke(IPC.officePlanFeedback, 'no-plan', '   ')).rejects.toThrow(/plan feedback/)
  })

  it('lands a review task through the developer worktree and records the merge', async () => {
    const { wiring, files, mergedWorktrees } = setup({
      sessions: [techLead, developer],
      mergeResult: { merged: true, message: 'Merged office-ada into main.' }
    })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'review', developerSession: 'dev-1' })])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'land')

    expect(mergedWorktrees).toEqual(['wt-1'])
    const task = readTasks(files)[0]
    expect(task?.landed).toEqual({ at: 1_000, message: 'Merged office-ada into main.' })
    expect(task?.notes).toContain('Landed: Merged office-ada into main.')
  })

  it('reports a conflict on the task and to the person', async () => {
    const { wiring, files } = setup({
      sessions: [techLead, developer],
      mergeResult: { merged: false, message: 'The merge was undone.', conflicts: ['src/a.ts', 'src/b.ts'] }
    })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'review', developerSession: 'dev-1' })])
    await wiring.start()

    await expect(invoke(IPC.officeTaskAction, 't-1', 'land')).rejects.toThrow(
      'The merge was undone. Conflicts: src/a.ts, src/b.ts'
    )
    const task = readTasks(files)[0]
    expect(task?.landed).toBeUndefined()
    expect(task?.notes).toContain('Land failed: The merge was undone. Conflicts: src/a.ts, src/b.ts')
  })

  it('refuses a task without a worktree, without the right status or already landed', async () => {
    const { wiring, files } = setup({
      sessions: [
        techLead,
        developer,
        session({ id: 'dev-plain', name: 'Grace', officeRole: 'developer' })
      ]
    })
    writeTasks(files, [
      storedTask({ id: 'no-dev', title: 'No developer', status: 'review' }),
      storedTask({ id: 'no-wt', title: 'No worktree', status: 'review', developerSession: 'dev-plain' }),
      storedTask({ id: 'early', title: 'Early', status: 'in-progress', developerSession: 'dev-1' }),
      storedTask({
        id: 'landed',
        title: 'Landed',
        status: 'done',
        developerSession: 'dev-1',
        landed: { at: 5, message: 'Merged before.' }
      })
    ])
    await wiring.start()

    await expect(invoke(IPC.officeTaskAction, 'no-dev', 'land')).rejects.toThrow(
      'This task has no developer worktree to merge.'
    )
    await expect(invoke(IPC.officeTaskAction, 'no-wt', 'land')).rejects.toThrow(
      'This task has no developer worktree to merge.'
    )
    await expect(invoke(IPC.officeTaskAction, 'early', 'land')).rejects.toThrow(/only work in review or done/)
    await expect(invoke(IPC.officeTaskAction, 'landed', 'land')).rejects.toThrow(/already landed/)
  })
})

describe('createOfficeWiring D105 backlog', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const pm = session({ id: 'pm-1', name: 'Project Manager', officeRole: 'pm' })

  it('saves a backlog task without sending anything', async () => {
    const { wiring, files, toolCalls, created } = setup()
    // D145: auto-start is on by default; this D105 test covers the off switch (Auto-start backlog).
    files.set(CONFIG_PATH, settingsText({ workflow: { ...defaultOfficeSettingsFile().workflow, autoStartBacklog: false } }))
    await wiring.start()

    await invoke(IPC.officeSubmitTask, 'Later idea', 'Try it next week.', null, { backlog: true, priority: 2 })

    const [task] = readTasks(files)
    expect(task?.status).toBe('backlog')
    expect(task?.origin).toBe('user')
    expect(task?.priority).toBe(2)
    expect(task?.events?.map((event) => event.text)).toEqual(['Added to the backlog'])
    // Not even the team is started for a task nobody works on yet.
    expect(toolCalls).toEqual([])
    expect(created).toEqual([])
  })

  it('starts a backlog task: planning, then the brief to the PM', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [pm, techLead] })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Later idea', status: 'backlog' })])
    await wiring.start()

    await invoke(IPC.officeTaskAction, 't-1', 'start')

    const task = readTasks(files)[0]
    expect(task?.status).toBe('planning')
    expect(task?.notes).toContain('Started by the user')
    expect(task?.notes).toContain('Sent to PM')
    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sent).toHaveLength(1)
    expect(sent[0]?.args.session).toBe('pm-1')
    expect(String(sent[0]?.args.text)).toContain('[Office] New task from the user (id t-1): Later idea')
  })

  it('refuses start on a task that is not in the backlog, and bad submit options', async () => {
    const { wiring, files } = setup({ sessions: [techLead] })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Live', status: 'in-progress' })])
    await wiring.start()

    await expect(invoke(IPC.officeTaskAction, 't-1', 'start')).rejects.toThrow('only a backlog task can be started')
    await expect(invoke(IPC.officeSubmitTask, 'T', 'D', null, { priority: 4 })).rejects.toThrow(/priority/)
    await expect(invoke(IPC.officeSubmitTask, 'T', 'D', null, { backlog: 'yes' })).rejects.toThrow(/backlog option/)
    await expect(invoke(IPC.officeSubmitTask, 'T', 'D', null, 'later')).rejects.toThrow(/object/)
  })

  it('sets a task priority and refuses a value outside 0..3', async () => {
    const { wiring, files } = setup()
    writeTasks(files, [storedTask({ id: 't-1', title: 'Prioritise me', status: 'planning' })])
    await wiring.start()

    await invoke(IPC.officeSetTaskPriority, 't-1', 3)
    expect(readTasks(files)[0]?.priority).toBe(3)
    await expect(invoke(IPC.officeSetTaskPriority, 't-1', 4)).rejects.toThrow('A task priority must be 0, 1, 2 or 3.')
  })
})
