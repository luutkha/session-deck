// Office mode (D102): the answers — a held task is released and its owner told what the person said.

import { describe, expect, it } from 'vitest'

import {
  IPC,
  invoke,
  readTasks,
  session,
  setup,
  storedTask,
  writeQuestions,
  writeTasks
} from './testHelpers'

describe('createOfficeWiring answers', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })

  function heldOffice() {
    const harness = setup({ sessions: [techLead] })
    writeTasks(harness.files, [
      storedTask({ id: 'p-1', title: 'Dark mode', status: 'pending-question', heldFrom: 'in-progress' }),
      storedTask({
        id: 'c-1',
        title: 'Theme preference',
        status: 'pending-question',
        heldFrom: 'assigned',
        parentId: 'p-1',
        developerSession: 'dev-1'
      })
    ])
    writeQuestions(harness.files, [
      { id: 'q1', task: 'c-1', text: 'Which theme wins on startup?' },
      { id: 'q2', task: 'c-1', text: 'Should the old setting migrate?' }
    ])
    return harness
  }

  it('keeps the task and its parent on hold while any question is open, and sends nothing', async () => {
    const { wiring, files, toolCalls } = heldOffice()
    await wiring.start()

    await invoke(IPC.officeAnswerQuestions, [{ questionId: 'q1', selected: [], text: 'Follow the OS theme.' }])

    const tasks = readTasks(files)
    expect(tasks.find((task) => task.id === 'c-1')?.status).toBe('pending-question')
    expect(tasks.find((task) => task.id === 'p-1')?.status).toBe('pending-question')
    expect(toolCalls.filter((call) => call.name === 'send_prompt')).toHaveLength(0)
  })

  it('releases the task and its parent and sends ONE message with every answer when the last one arrives', async () => {
    const { wiring, files, toolCalls } = heldOffice()
    await wiring.start()

    await invoke(IPC.officeAnswerQuestions, [{ questionId: 'q1', selected: [], text: 'Follow the OS theme.' }])
    await invoke(IPC.officeAnswerQuestions, [{ questionId: 'q2', selected: [], text: 'Yes, migrate it.' }])

    const tasks = readTasks(files)
    const child = tasks.find((task) => task.id === 'c-1')
    expect(child?.status).toBe('assigned')
    expect(child?.heldFrom).toBeUndefined()
    expect(child?.notes).toContain('All questions answered')
    const parent = tasks.find((task) => task.id === 'p-1')
    expect(parent?.status).toBe('in-progress')
    expect(parent?.notes).toContain('All questions answered')

    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sent).toHaveLength(1)
    expect(sent[0]?.args.session).toBe('tl-1')
    const text = String(sent[0]?.args.text)
    // Both the answer given earlier (while on hold) and the last one are in the message.
    expect(text).toContain('Q: Which theme wins on startup?')
    expect(text).toContain('A: Follow the OS theme.')
    expect(text).toContain('Q: Should the old setting migrate?')
    expect(text).toContain('A: Yes, migrate it.')
    expect(text.endsWith('All questions for task c-1 are answered; continue the task now.')).toBe(true)
    expect(child?.lastStep).toMatchObject({ sessionId: 'tl-1', label: 'Answers to the Tech Lead' })
  })

  it('keeps the parent on hold while a sibling task still waits for the person', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [techLead] })
    writeTasks(files, [
      storedTask({ id: 'p-1', title: 'Dark mode', status: 'pending-question', heldFrom: 'in-progress' }),
      storedTask({ id: 'c-1', title: 'Theme', status: 'pending-question', heldFrom: 'assigned', parentId: 'p-1' }),
      storedTask({ id: 'c-2', title: 'Toolbar', status: 'pending-question', heldFrom: 'assigned', parentId: 'p-1' })
    ])
    writeQuestions(files, [
      { id: 'q1', task: 'c-1', text: 'Which theme?' },
      { id: 'q2', task: 'c-2', text: 'Which toolbar?' }
    ])
    await wiring.start()

    await invoke(IPC.officeAnswerQuestions, [{ questionId: 'q1', selected: [], text: 'Dark.' }])

    const tasks = readTasks(files)
    expect(tasks.find((task) => task.id === 'c-1')?.status).toBe('assigned')
    expect(tasks.find((task) => task.id === 'p-1')?.status).toBe('pending-question')
    expect(toolCalls.filter((call) => call.name === 'send_prompt')).toHaveLength(1)
  })

  it('the old one-answer channel takes the same path and releases the hold', async () => {
    const { wiring, files } = heldOffice()
    await wiring.start()

    await invoke(IPC.officeAnswerQuestion, 'q1', 'Follow the OS theme.')
    // q2 is still open: nothing released yet.
    expect(readTasks(files).find((task) => task.id === 'c-1')?.status).toBe('pending-question')

    await invoke(IPC.officeAnswerQuestion, 'q2', 'Yes, migrate it.')
    expect(readTasks(files).find((task) => task.id === 'c-1')?.status).toBe('assigned')
  })

  it('notes a failed Tech Lead send on the task instead of throwing (the answers are saved)', async () => {
    const { wiring, files } = setup({ sessions: [techLead], failSendPrompt: 'session is closed' })
    writeTasks(files, [
      storedTask({ id: 'c-1', title: 'Theme', status: 'pending-question', heldFrom: 'assigned', developerSession: 'dev-1' })
    ])
    writeQuestions(files, [{ id: 'q1', task: 'c-1', text: 'Which theme?' }])
    await wiring.start()

    await expect(invoke(IPC.officeAnswerQuestions, [{ questionId: 'q1', selected: [], text: 'Dark.' }])).resolves.toBeDefined()

    const task = readTasks(files).find((candidate) => candidate.id === 'c-1')
    expect(task?.status).toBe('assigned')
    expect(task?.notes.some((note) => note.startsWith('Could not tell the Tech Lead the answers:'))).toBe(true)
  })

  it('refuses an answer list that does not match the contract', async () => {
    const { wiring } = setup()
    await wiring.start()
    await expect(invoke(IPC.officeAnswerQuestions, [])).rejects.toThrow(/between 1 and 50/)
    await expect(invoke(IPC.officeAnswerQuestions, 'nope')).rejects.toThrow(/must be a list/)
  })
})
