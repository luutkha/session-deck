// The Office ask, handoff and nudge tools (D102, D119, D120, D123): the adviser's answer, the ownership transfer and the PM's status check.

import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_OFFICE_TEMPLATES } from '../../../shared/officeTemplates'
import type { OfficeRoleTemplate } from '../../../shared/officeTypes'
import { setAskWaitMs } from '../officeTools'
import { setup, deferredAnswer, flush } from './testHelpers'

afterEach(() => {
  setAskWaitMs()
})

describe('office_handoff', () => {
  it('records owner and sends a brief to Tech Lead', async () => {
    const { run, addTask, steps, tasks } = setup('pm', {
      advisorRoles: ['pm', 'techlead', 'ba', 'sa', 'dba', 'tester']
    })
    addTask({ id: 't1', status: 'planning', origin: 'user' })

    const result = await run('office_handoff', {
      task_id: 't1',
      role: 'techlead',
      expected: 'Ship the API',
      constraints: 'No schema change'
    })

    expect(result).toContain('Tech Lead')
    expect(tasks[0]?.ownerRole).toBe('techlead')
    expect(steps).toEqual([
      {
        taskId: 't1',
        sessionId: 'techlead-session',
        label: 'Handoff to Tech Lead',
        text: 'Handoff t1 -> techlead: Ship the API [No schema change]'
      }
    ])
  })

  it('hands tester ownership to the ticket-bound Tester session', async () => {
    const { run, addTask, steps, tasks } = setup('pm', {
      advisorRoles: ['pm', 'techlead', 'tester']
    })
    addTask({ id: 't2', status: 'planning', origin: 'user', intent: 'build' })

    const result = await run('office_handoff', {
      task_id: 't2',
      role: 'tester',
      expected: 'Verify SHGHL-1'
    })

    expect(result).toContain('Tester')
    expect(tasks[0]?.ownerRole).toBe('tester')
    expect(tasks[0]?.intent).toBe('test')
    expect(tasks[0]?.testerSession).toBe('tester-1')
    expect(steps[0]?.sessionId).toBe('tester-1')
    expect(steps[0]?.label).toBe('Handoff to Tester')
  })

  it('refuses handoff from non-PM roles', async () => {
    const { run, addTask } = setup('ba', { advisorRoles: ['pm', 'ba', 'techlead'] })
    addTask({ id: 't3' })
    await expect(
      run('office_handoff', { task_id: 't3', role: 'techlead', expected: 'Plan it' })
    ).rejects.toThrow('No tool office_handoff')
  })

  it('D119: refuses a task on hold for the real person', async () => {
    const { run, deps, addTask, tasks, steps } = setup('pm', {
      advisorRoles: ['pm', 'techlead', 'ba']
    })
    addTask({ id: 't1' })
    await deps.questions.raise({ task: 't1', askedBy: 'techlead', text: 'Which port?' })

    await expect(
      run('office_handoff', { task_id: 't1', role: 'techlead', expected: 'Ship it' })
    ).rejects.toThrow('Task t1 is on hold until the real person answers; hand it off after the answers.')
    expect(tasks[0].ownerRole).toBeUndefined()
    expect(steps).toEqual([])
  })

  it('D119: refuses a sub-task whose parent is on hold', async () => {
    const { run, deps, addTask, tasks, steps } = setup('pm', {
      advisorRoles: ['pm', 'techlead', 'ba']
    })
    addTask({ id: 'p1', origin: 'user' })
    addTask({ id: 't1', parentId: 'p1' })
    await deps.questions.raise({ task: 'p1', askedBy: 'techlead', text: 'Which port?' })

    await expect(
      run('office_handoff', { task_id: 't1', role: 'ba', expected: 'Write the requirements' })
    ).rejects.toThrow('on hold until the real person answers')
    expect(tasks[1].ownerRole).toBeUndefined()
    expect(steps).toEqual([])
  })

  it('D119: refuses a paused task, or a sub-task of a paused one', async () => {
    const { run, addTask, tasks, steps } = setup('pm', {
      advisorRoles: ['pm', 'techlead', 'ba']
    })
    addTask({ id: 't1', paused: { reason: 'quota', at: 5 } })
    addTask({ id: 'p2', origin: 'user', paused: { reason: 'budget', at: 5 } })
    addTask({ id: 't2', parentId: 'p2' })

    await expect(
      run('office_handoff', { task_id: 't1', role: 'techlead', expected: 'Ship it' })
    ).rejects.toThrow('Task t1 is paused (quota): the person must press Continue first.')
    await expect(
      run('office_handoff', { task_id: 't2', role: 'techlead', expected: 'Ship it' })
    ).rejects.toThrow('Task p2 is paused (budget): the person must press Continue first.')
    expect(tasks.every((task) => task.ownerRole === undefined)).toBe(true)
    expect(steps).toEqual([])
  })
})

describe('office_nudge (D123)', () => {
  it('lets the PM nudge the task owner and carries its message', async () => {
    const { run, addTask, nudges, logs } = setup('pm', { advisorRoles: ['pm', 'techlead'] })
    addTask({ id: 't1', title: 'Dark mode', status: 'in-progress', ownerRole: 'techlead' })

    const result = await run('office_nudge', { task_id: 't1', message: ' Any news on the theme?' })

    expect(nudges).toEqual([{ taskId: 't1', message: 'Any news on the theme?' }])
    expect(result).toContain('task t1')
    expect(result).toContain('techlead')
    expect(logs.filter((entry) => entry.tool === 'office_nudge')).toHaveLength(1)
  })

  it('sends no message when the PM gives none', async () => {
    const { run, addTask, nudges } = setup('pm', { advisorRoles: ['pm'] })
    addTask({ id: 't1', status: 'in-progress' })

    await run('office_nudge', { task_id: 't1' })

    expect(nudges).toEqual([{ taskId: 't1' }])
  })

  it('is PM-only', async () => {
    const { run, addTask } = setup('techlead', { advisorRoles: ['pm', 'techlead'] })
    addTask({ id: 't1', status: 'in-progress' })

    await expect(run('office_nudge', { task_id: 't1' })).rejects.toThrow('No tool office_nudge')
  })

  it('refuses an unknown task and a finished one', async () => {
    const { run, addTask, nudges } = setup('pm', { advisorRoles: ['pm'] })

    await expect(run('office_nudge', { task_id: 'gone' })).rejects.toThrow('No task with id gone.')

    addTask({ id: 'done-1', status: 'done' })
    await expect(run('office_nudge', { task_id: 'done-1' })).rejects.toThrow('Task done-1 is done')
    expect(nudges).toEqual([])
  })

  it('surfaces the wiring error when there is no owner to nudge', async () => {
    const { run, addTask } = setup('pm', {
      advisorRoles: ['pm'],
      nudgeFails: 'There is no one to nudge for this task yet.'
    })
    addTask({ id: 't1', status: 'planning' })

    await expect(run('office_nudge', { task_id: 't1' })).rejects.toThrow('There is no one to nudge')
  })
})

describe('office_ask', () => {
  it('asks an allowed adviser and prefixes the answer with its title', async () => {
    const { run, asks, logs } = setup('developer')
    const answer = await run('office_ask', { role: 'techlead', question: ' Which port? ' })

    expect(answer).toBe('Tech Lead answers: Answer from techlead')
    expect(asks).toEqual([{ role: 'techlead', from: 'developer', question: 'Which port?' }])
    expect(logs.map((entry) => entry.tool)).toEqual(['office_ask'])
  })

  it('refuses a role the caller may not ask and lists the allowed ones', async () => {
    const { run, asks } = setup('ba')
    await expect(run('office_ask', { role: 'dba', question: 'Which index?' })).rejects.toThrow(
      'ba may not ask dba; ask techlead instead.'
    )
    expect(asks).toEqual([])
  })

  it('refuses asking yourself even when the template allows it', async () => {
    const baWithSelf: OfficeRoleTemplate = { ...DEFAULT_OFFICE_TEMPLATES.ba, mayAsk: ['ba', 'techlead'] }
    const { run, asks } = setup('ba', { templateOverrides: { ba: baWithSelf } })
    await expect(run('office_ask', { role: 'ba', question: 'What did the user mean?' })).rejects.toThrow(
      'cannot ask yourself'
    )
    expect(asks).toEqual([])
  })

  it('rejects a role that is not an adviser', async () => {
    const { run } = setup('techlead')
    await expect(run('office_ask', { role: 'developer', question: 'What now?' })).rejects.toThrow(
      '"role" must be one of ba, sa, techlead, dba.'
    )
  })

  it('offers and asks a custom adviser from the current list, with its title in the description', async () => {
    const po: OfficeRoleTemplate = {
      ...DEFAULT_OFFICE_TEMPLATES.ba,
      role: 'custom-po',
      title: 'Product Owner',
      hubFolder: 'po'
    }
    const lead: OfficeRoleTemplate = { ...DEFAULT_OFFICE_TEMPLATES.techlead, mayAsk: ['custom-po'] }
    const { run, tools, asks } = setup('techlead', {
      advisorRoles: ['techlead', 'custom-po'],
      templateOverrides: { techlead: lead, 'custom-po': po }
    })

    const ask = tools.find((tool) => tool.name === 'office_ask')
    expect(ask?.description).toContain('Product Owner (custom-po)')
    expect((ask?.inputSchema.properties as Record<string, { enum?: readonly string[] }>).role.enum).toEqual([
      'techlead',
      'custom-po'
    ])

    expect(await run('office_ask', { role: 'custom-po', question: 'Which scope?' })).toBe(
      'Product Owner answers: Answer from custom-po'
    )
    expect(asks).toEqual([{ role: 'custom-po', from: 'techlead', question: 'Which scope?' }])
  })

  it('refuses an adviser that exists by shape but is switched off now', async () => {
    const { run, asks } = setup('techlead', { advisorRoles: ['techlead', 'ba'] })
    await expect(run('office_ask', { role: 'dba', question: 'Which index?' })).rejects.toThrow(
      'dba is not an adviser now; ask techlead, ba.'
    )
    expect(asks).toEqual([])
  })

  it('records the consulted adviser and the question on the task when task_id is given', async () => {
    const { run, addTask, tasks } = setup('techlead')
    addTask({ id: 't1' })

    const answer = await run('office_ask', { role: 'sa', question: 'Which shape?', task_id: 't1' })

    expect(answer).toBe('Solution Architect answers: Answer from sa')
    expect(tasks[0].consulted).toEqual(['sa'])
    expect(tasks[0].notes).toEqual(['Consulted Solution Architect: Which shape?'])
  })

  it('records the role once, however often it is asked', async () => {
    const { run, addTask, tasks } = setup('techlead')
    addTask({ id: 't1' })

    await run('office_ask', { role: 'sa', question: 'Which shape?', task_id: 't1' })
    await run('office_ask', { role: 'sa', question: 'And which store?', task_id: 't1' })

    expect(tasks[0].consulted).toEqual(['sa'])
    expect(tasks[0].notes).toEqual(['Consulted Solution Architect: Which shape?', 'Consulted Solution Architect: And which store?'])
  })

  it('clips a long consulted question to 120 characters', async () => {
    const { run, addTask, tasks } = setup('techlead')
    addTask({ id: 't1' })
    const question = 'Why '.repeat(60).trim()

    await run('office_ask', { role: 'sa', question, task_id: 't1' })

    expect(tasks[0].notes?.[0]).toBe(`Consulted Solution Architect: ${'Why '.repeat(29)}Why…`)
    expect(tasks[0].notes?.[0].length).toBeLessThanOrEqual('Consulted Solution Architect: '.length + 120)
  })

  it('still answers when the task_id names no task, and records nothing', async () => {
    const { run, asks } = setup('techlead')

    expect(await run('office_ask', { role: 'sa', question: 'Which shape?', task_id: 't9' })).toBe(
      'Solution Architect answers: Answer from sa'
    )
    expect(asks).toHaveLength(1)
  })

  it('does not record a consulted adviser when no task_id is given', async () => {
    const { run, addTask, tasks } = setup('techlead')
    addTask({ id: 't1' })

    await run('office_ask', { role: 'sa', question: 'Which shape?' })

    expect(tasks[0].consulted).toBeUndefined()
    expect(tasks[0].notes).toEqual([])
  })

  it('D119: a timed-out ask is not retried, not rerouted, and answers busy', async () => {
    let calls = 0
    const { run, addTask, tasks } = setup('techlead', {
      askRoleImpl: async () => {
        calls += 1
        throw new Error('Office could not get an answer from sa: the adviser did not finish within 300 s')
      },
      suggestAdvisor: () => 'ba'
    })
    addTask({ id: 't1' })

    await expect(run('office_ask', { role: 'sa', question: 'Which shape?', task_id: 't1' })).resolves.toBe(
      'Solution Architect is busy and did not answer within the wait. Continue without it, ask another role, or try again later.'
    )
    expect(calls).toBe(1)
    expect(tasks[0].consulted).toBeUndefined()
    expect(tasks[0].stuck).toBeUndefined()
    expect(tasks[0].notes).toEqual([])
  })

  it('D119: an adviser cut by the usage limit is busy too, without a retry', async () => {
    let calls = 0
    const { run, addTask, tasks } = setup('techlead', {
      askRoleImpl: async () => {
        calls += 1
        throw new Error("Office could not get an answer from sa: the adviser hit Claude's usage limit")
      },
      suggestAdvisor: () => 'ba'
    })
    addTask({ id: 't1' })

    const answer = await run('office_ask', { role: 'sa', question: 'Which shape?', task_id: 't1' })

    expect(answer).toContain('is busy and did not answer within the wait')
    expect(calls).toBe(1)
    expect(tasks[0].notes).toEqual([])
  })

  it('D119: sends the task id with the question so the asked role can read it', async () => {
    const { run, addTask, asks } = setup('techlead')
    addTask({ id: 't1' })

    await run('office_ask', { role: 'sa', question: 'Which shape?', task_id: 't1' })

    expect(asks).toEqual([{ role: 'sa', from: 'techlead', question: 'Task t1: Which shape?' }])
  })

  it('D119: mentions office_get_task in the ask description', () => {
    const { tools } = setup('techlead')
    const ask = tools.find((tool) => tool.name === 'office_ask')
    expect(ask?.description).toContain('office_get_task')
  })

  it('still retries a transient ask failure that is not a timeout', async () => {
    let calls = 0
    const { run, addTask, tasks } = setup('techlead', {
      askRoleImpl: async (askedRole) => {
        calls += 1
        if (askedRole === 'sa' && calls === 1) throw new Error('temporary socket error')
        return `Answer from ${askedRole}`
      }
    })
    addTask({ id: 't1' })

    await expect(run('office_ask', { role: 'sa', question: 'Which shape?', task_id: 't1' })).resolves.toBe(
      'Solution Architect answers: Answer from sa'
    )
    expect(calls).toBe(2)
    expect(tasks[0].stuck).toBeUndefined()
  })

  it('retries once and succeeds without marking the task stuck', async () => {
    let calls = 0
    const { run, addTask, tasks } = setup('techlead', {
      askRoleImpl: async (askedRole) => {
        calls += 1
        if (askedRole === 'sa' && calls === 1) throw new Error('temporary timeout')
        return `Answer from ${askedRole}`
      }
    })
    addTask({ id: 't1' })

    await expect(run('office_ask', { role: 'sa', question: 'Which shape?', task_id: 't1' })).resolves.toBe(
      'Solution Architect answers: Answer from sa'
    )
    expect(calls).toBe(2)
    expect(tasks[0].stuck).toBeUndefined()
  })

  it('D120: a failed ask is reported, not rerouted to another adviser', async () => {
    let calls = 0
    const { run, addTask, tasks } = setup('techlead', {
      askRoleImpl: async (askedRole) => {
        calls += 1
        if (askedRole === 'sa') throw new Error('sa timeout')
        return `Answer from ${askedRole}`
      },
      suggestAdvisor: () => 'ba'
    })
    addTask({ id: 't1' })

    await expect(run('office_ask', { role: 'sa', question: 'Which shape?', task_id: 't1' })).rejects.toThrow(
      'sa timeout Ask another role with office_ask, or tell the PM.'
    )
    expect(calls).toBe(2)
    expect(tasks[0].consulted).toBeUndefined()
    expect(tasks[0].stuck).toMatchObject({ role: 'sa', count: 1 })
  })

  it('D120: after 60 s the asker carries on and the late answer is typed into its session', async () => {
    setAskWaitMs(1)
    const late = deferredAnswer()
    const { run, addTask, tasks, prompts } = setup('techlead', {
      askRoleImpl: async () => late.promise
    })
    addTask({ id: 't1' })

    const answer = await run('office_ask', { role: 'sa', question: 'Which shape?', task_id: 't1' })

    expect(answer).toBe(
      'Solution Architect is still working on it; carry on. Its answer will be typed into your session as "[Office] Answer from Solution Architect ...".'
    )
    expect(tasks[0].consulted).toBeUndefined()

    late.resolve('Use the port from settings.')
    await flush()

    expect(prompts).toEqual([
      {
        sessionId: 'techlead-1',
        text: '[Office] Answer from Solution Architect (task t1): Use the port from settings.'
      }
    ])
    expect(tasks[0].consulted).toEqual(['sa'])
    expect(tasks[0].notes).toEqual(['Consulted Solution Architect: Which shape?'])
  })

  it('D120: a late failure is typed into the asker its session and marks the task stuck', async () => {
    setAskWaitMs(1)
    const late = deferredAnswer()
    const { run, addTask, tasks, prompts } = setup('techlead', {
      askRoleImpl: async () => late.promise
    })
    addTask({ id: 't1' })

    await run('office_ask', { role: 'sa', question: 'Which shape?', task_id: 't1' })

    late.reject(new Error('the adviser crashed'))
    await flush()

    expect(prompts[0]?.text).toBe(
      '[Office] Solution Architect could not answer: the adviser crashed. Continue without it or ask another role.'
    )
    expect(tasks[0].stuck).toMatchObject({ role: 'sa', count: 1 })
    expect(tasks[0].consulted).toBeUndefined()
  })

  it('blocks broad adviser tours for test-only tasks', async () => {
    const pmTemplate: OfficeRoleTemplate = { ...DEFAULT_OFFICE_TEMPLATES.pm, mayAsk: ['sa', 'techlead'] }
    const { run, addTask } = setup('pm', {
      templateOverrides: { pm: pmTemplate },
      advisorRoles: ['pm', 'sa', 'techlead']
    })
    addTask({ id: 't1', intent: 'test' })

    await expect(run('office_ask', { role: 'sa', question: 'Any architecture input?', task_id: 't1' })).rejects.toThrow(
      'Task t1 is test-only: ask tester or techlead first, and ask sa only for a concrete blocker.'
    )
  })
})
