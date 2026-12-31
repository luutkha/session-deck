// The Office Question hub tools (D102, D116, D121, D145): raising the questions for the real person and resuming the task.

import { afterEach, describe, expect, it } from 'vitest'
import { setAskWaitMs } from '../officeTools'
import { setup } from './testHelpers'

afterEach(() => {
  setAskWaitMs()
})

describe('office_raise_question and office_resume_task', () => {
  it('raises the old single question shape as one text question, pends the task, then resumes it', async () => {
    const { run, addTask, questions, tasks, logs, answerQuestion } = setup('techlead')
    addTask({ id: 't1', title: 'Build API', description: 'Add a /health endpoint.' })

    const raised = await run('office_raise_question', {
      task_id: 't1',
      question: ' Which currency? ',
      context: ' BA, SA and DBA could not answer. '
    })

    expect(raised).toBe('Question q1 raised to the Question hub; task t1 is pending until the real person answers.')
    expect(questions).toEqual([
      expect.objectContaining({
        id: 'q1',
        task: 't1',
        askedBy: 'techlead',
        text: 'Which currency?',
        context: 'BA, SA and DBA could not answer.',
        status: 'open',
        kind: 'text'
      })
    ])
    expect(tasks[0].status).toBe('pending-question')
    expect(tasks[0].notes).toEqual(['Question q1 raised to the Question hub: Which currency?'])

    await expect(run('office_resume_task', { task_id: 't1' })).rejects.toThrow(
      "Task t1 still has an open question; it stays pending the real person's answer."
    )

    answerQuestion('q1', 'EUR')

    const resumed = await run('office_resume_task', { task_id: 't1' })
    expect(resumed).toBe('Task t1 is back in progress. Latest answer for it: EUR')
    expect(tasks[0].status).toBe('in-progress')
    expect(logs.map((entry) => entry.tool)).toEqual(['office_raise_question', 'office_resume_task'])
  })

  it('raises a structured batch, pends the task and stops its developer', async () => {
    const { run, addTask, questions, tasks, prompts } = setup('techlead')
    addTask({ id: 't1', developerSession: 'dev-1' })

    const raised = await run('office_raise_question', {
      task_id: 't1',
      context: 'SA and DBA could not decide.',
      questions: [
        {
          text: 'Which database?',
          kind: 'single',
          options: [
            { id: 'pg', label: 'PostgreSQL', description: 'The proven choice.' },
            { id: 'my', label: 'MySQL' }
          ],
          recommended: 'pg',
          allow_other: true
        },
        { text: 'Which regions?', kind: 'multi', options: [{ id: 'eu', label: 'Europe' }, { id: 'us', label: 'US' }] },
        { text: 'Is the API public?', kind: 'confirm' },
        { text: 'Anything else?', kind: 'text' }
      ]
    })

    expect(raised).toBe('Questions q1, q2, q3, q4 raised to the Question hub; task t1 is pending until the real person answers.')
    expect(questions).toHaveLength(4)
    expect(questions[0]).toMatchObject({
      task: 't1',
      askedBy: 'techlead',
      text: 'Which database?',
      kind: 'single',
      recommended: 'pg',
      allowOther: true,
      options: [
        { id: 'pg', label: 'PostgreSQL', description: 'The proven choice.' },
        { id: 'my', label: 'MySQL' }
      ]
    })
    expect(questions[1]).toMatchObject({ kind: 'multi' })
    expect(questions[2]).toMatchObject({ kind: 'confirm' })
    expect(questions[3]).toMatchObject({ kind: 'text' })
    expect(new Set(questions.map((question) => question.batchId)).size).toBe(1)
    expect(tasks[0].status).toBe('pending-question')
    expect(tasks[0].notes).toEqual(['Questions q1, q2, q3, q4 raised to the Question hub: Which database?'])
    expect(prompts).toEqual([
      {
        sessionId: 'dev-1',
        text: '[Office] Task t1 is on hold until the real person answers. Stop working on it and wait; the office will tell you when to continue.'
      }
    ])
  })

  it('lets a Tester raise a Question hub question for its ticket task', async () => {
    const { run, addTask, questions, tasks } = setup('tester', { sessionId: 'sess-tester' })
    addTask({
      id: 't9',
      status: 'in-progress',
      intent: 'test',
      testerSession: 'sess-tester'
    })

    const raised = await run('office_raise_question', {
      task_id: 't9',
      context: 'Acceptance criteria unclear after asking BA.',
      questions: [{ text: 'Which environments must pass?', kind: 'text' }]
    })

    expect(raised).toContain('raised to the Question hub')
    expect(questions[0]?.askedBy).toBe('tester')
    expect(tasks[0]?.status).toBe('pending-question')
  })

  it('D116: lets BA raise missing requirement decisions to the Question hub', async () => {
    const { run, addTask, questions, tasks } = setup('ba')
    addTask({ id: 't1', origin: 'user', status: 'planning' })

    const raised = await run('office_raise_question', {
      task_id: 't1',
      context: 'Task text does not name the primary user or success metric.',
      questions: [
        { text: 'Who is the primary user?', kind: 'text' },
        { text: 'What counts as done?', kind: 'text' }
      ]
    })

    expect(raised).toContain('raised to the Question hub')
    expect(questions.map((question) => question.askedBy)).toEqual(['ba', 'ba'])
    expect(tasks[0].status).toBe('pending-question')
  })

  it('holds the parent task too, unless it is done, cancelled or already pending', async () => {
    const { run, addTask, tasks } = setup('techlead')
    addTask({ id: 'p1', origin: 'user', status: 'assigned' })
    addTask({ id: 't1', parentId: 'p1', status: 'in-progress' })

    await run('office_raise_question', {
      task_id: 't1',
      context: 'No role could answer.',
      questions: [{ text: 'Which port?', kind: 'text' }]
    })

    expect(tasks[0]).toMatchObject({
      status: 'pending-question',
      notes: ['On hold: sub-task t1 waits for your answers']
    })
    expect(tasks[1].status).toBe('pending-question')
  })

  it('does not re-hold a parent that is done or already pending', async () => {
    const done = setup('techlead')
    done.addTask({ id: 'p1', origin: 'user', status: 'done' })
    done.addTask({ id: 't1', parentId: 'p1' })
    await done.run('office_raise_question', {
      task_id: 't1',
      context: 'No role could answer.',
      questions: [{ text: 'Which port?', kind: 'text' }]
    })
    expect(done.tasks[0]).toMatchObject({ status: 'done', notes: [] })

    const pending = setup('techlead')
    pending.addTask({ id: 'p1', origin: 'user', status: 'pending-question' })
    pending.addTask({ id: 't1', parentId: 'p1' })
    await pending.run('office_raise_question', {
      task_id: 't1',
      context: 'No role could answer.',
      questions: [{ text: 'Which port?', kind: 'text' }]
    })
    expect(pending.tasks[0]).toMatchObject({ status: 'pending-question', notes: [] })
  })

  it('keeps the hold when the developer session cannot be told', async () => {
    const { run, addTask, tasks, prompts } = setup('techlead', { sendPromptFails: true })
    addTask({ id: 't1', developerSession: 'dev-1' })

    const raised = await run('office_raise_question', {
      task_id: 't1',
      context: 'No role could answer.',
      questions: [{ text: 'Which port?', kind: 'text' }]
    })

    expect(raised).toContain('pending until the real person answers')
    expect(tasks[0].status).toBe('pending-question')
    expect(prompts).toEqual([])
  })

  it('rejects a bad batch before raising anything', async () => {
    const { run, addTask, questions, tasks } = setup('techlead')
    addTask({ id: 't1' })

    await expect(
      run('office_raise_question', {
        task_id: 't1',
        context: 'None knew.',
        questions: [{ text: 'Which port?', kind: 'single' }]
      })
    ).rejects.toThrow('kind "single" needs options')
    await expect(
      run('office_raise_question', {
        task_id: 't1',
        context: 'None knew.',
        questions: [{ text: 'Which port?', kind: 'choice' }]
      })
    ).rejects.toThrow('"kind" must be one of single, multi, text, confirm')
    await expect(
      run('office_raise_question', {
        task_id: 't1',
        context: 'None knew.',
        questions: [{ text: 'Which port?', kind: 'single', options: [{ id: 'a', label: 'A' }], recommended: 'b' }]
      })
    ).rejects.toThrow('"recommended" must be one of its option ids')
    await expect(
      run('office_raise_question', {
        task_id: 't1',
        context: 'None knew.',
        questions: Array.from({ length: 11 }, (_, index) => ({ text: `Question ${index}?`, kind: 'text' }))
      })
    ).rejects.toThrow('between 1 and 10 questions')
    expect(questions).toEqual([])
    expect(tasks[0].status).toBe('planning')
  })

  it('resumes a task that never had a question and says no answer was found', async () => {
    const { run, addTask, tasks, tools } = setup('techlead')
    addTask({ id: 't1' })

    const resume = tools.find((tool) => tool.name === 'office_resume_task')
    expect(resume?.description).toContain('automatically')

    expect(await run('office_resume_task', { task_id: 't1' })).toBe(
      'Task t1 is back in progress. No answered question was found for it.'
    )
    expect(tasks[0].status).toBe('in-progress')
  })

  it('does not raise a question for an unknown task', async () => {
    const { run, questions } = setup('techlead')
    await expect(
      run('office_raise_question', {
        task_id: 't9',
        context: 'No role could answer.',
        questions: [{ text: 'Why?', kind: 'text' }]
      })
    ).rejects.toThrow('No task with id t9.')
    expect(questions).toEqual([])
  })

  it('lists open and answered questions, with the answer when answered', async () => {
    const { run, deps, answerQuestion } = setup('techlead')
    await deps.questions.raise({ task: 't1', askedBy: 'techlead', text: 'Which currency?', context: 'None knew.' })
    await deps.questions.raise({ task: 't2', askedBy: 'techlead', text: 'Which port?', context: 'None knew.' })
    answerQuestion('q1', 'use 8080')

    expect(await run('office_list_questions')).toBe(
      '- q1: answered, task t1, "Which currency?", answer: use 8080\n- q2: open, task t2, "Which port?"'
    )
  })
})
