// Office mode (D119): the one cancel path — Esc first, then the status, the questions and the sub-tasks.

import { describe, expect, it } from 'vitest'

import {
  IPC,
  QUESTIONS_PATH,
  invoke,
  readTasks,
  session,
  setup,
  storedTask,
  writeQuestions,
  writeTasks
} from './testHelpers'

describe('createOfficeWiring D119 one cancel path', () => {
  const pm = session({ id: 'pm-1', name: 'Project Manager', officeRole: 'pm' })
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })

  it('notes the calling role when a tool cancels, and tells the owner once', async () => {
    const harness = setup({ sessions: [pm, techLead] })
    writeTasks(harness.files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', ownerRole: 'pm' })
    ])
    await harness.wiring.start()

    await harness.callTool('techlead', 'tl-1', 'office_set_task_status', { task_id: 't-1', status: 'cancelled' })

    expect(readTasks(harness.files)[0]?.notes).toContain('Cancelled by techlead')
    const sent = harness.toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sent.map((call) => call.args.session)).toEqual(['pm-1'])
  })

  it('cancels active sub-tasks recursively and withdraws their questions', async () => {
    const harness = setup({ sessions: [pm] })
    writeTasks(harness.files, [
      storedTask({ id: 'p-1', title: 'Dark mode', status: 'in-progress' }),
      storedTask({ id: 'c-1', title: 'Theme', status: 'in-progress', parentId: 'p-1' }),
      storedTask({ id: 'g-1', title: 'Colours', status: 'assigned', parentId: 'c-1' }),
      storedTask({ id: 'done-1', title: 'Finished', status: 'done', parentId: 'p-1' })
    ])
    writeQuestions(harness.files, [
      { id: 'q1', task: 'c-1', text: 'Which theme?' },
      { id: 'q2', task: 'g-1', text: 'Which colours?' }
    ])
    await harness.wiring.start()

    await invoke(IPC.officeTaskAction, 'p-1', 'cancel')

    const byId = new Map(readTasks(harness.files).map((task) => [task.id, task]))
    expect(byId.get('p-1')?.status).toBe('cancelled')
    expect(byId.get('c-1')?.status).toBe('cancelled')
    expect(byId.get('g-1')?.status).toBe('cancelled')
    expect(byId.get('done-1')?.status).toBe('done')
    const questions = (
      JSON.parse(harness.files.get(QUESTIONS_PATH) ?? '{}') as { questions: { id: string; status: string }[] }
    ).questions
    expect(questions.map((question) => question.status)).toEqual(['withdrawn', 'withdrawn'])
  })

  it('never sends "continue the task" for an answer that arrives after the cancel', async () => {
    const dev = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer' })
    const harness = setup({ sessions: [pm, dev] })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'cancelled',
        developerSession: 'dev-1',
        lastStep: { sessionId: 'dev-1', label: 'Assignment', prompt: 'Go.', at: 1 }
      })
    ])
    writeQuestions(harness.files, [{ id: 'q1', task: 't-1', text: 'Which theme?' }])
    await harness.wiring.start()

    await invoke(IPC.officeAnswerQuestion, 'q1', 'Dark')

    const sends = harness.toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sends).toEqual([])
    expect(readTasks(harness.files)[0]?.status).toBe('cancelled')
  })
})
