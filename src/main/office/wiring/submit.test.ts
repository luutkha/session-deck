// Office mode (D102): a task submitted to the Office — the PM brief, the backlog path (D105) and the
// brief files the long prompts leave behind (D120).

import { describe, expect, it } from 'vitest'

import {
  CONFIG_PATH,
  IPC,
  USER_DATA,
  handOffToTechLead,
  invoke,
  join,
  readTasks,
  repo,
  runtime,
  session,
  settingsText,
  setup,
  storedTask,
  techLeadPrompt,
  tick,
  writeTasks
} from './testHelpers'

describe('createOfficeWiring submitTask', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  // D110: every new task goes to the PM first; the PM routes it on.
  const pm = session({ id: 'pm-1', name: 'Project Manager', officeRole: 'pm' })

  it('stores the task in planning and sends the prompt to the PM', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [pm, techLead] })
    await wiring.start()

    const snapshot = await wiring.submitTask({ title: 'Add dark mode', description: 'Follow the operating system theme.' })

    const [task] = readTasks(files)
    expect(task?.title).toBe('Add dark mode')
    expect(task?.status).toBe('planning')
    expect(task?.origin).toBe('user')
    expect(task?.notes).toContain('Sent to PM')
    expect(snapshot.tasks.map((view) => view.id)).toContain(task?.id)

    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sent).toHaveLength(1)
    expect(sent[0]?.args.session).toBe('pm-1')
    expect(sent[0]?.args.when).toBe('auto')
    expect(String(sent[0]?.args.text)).toContain('Add dark mode')
    // The send is recorded as the task's last step, so Retry can send the brief again.
    expect(task?.lastStep).toMatchObject({ sessionId: 'pm-1', label: 'Brief to PM' })
  })

  it('follows the workflow in the brief: every adviser with its hints, the always-consult list and the reviewer', async () => {
    const harness = setup({ sessions: [pm, techLead] })
    const { wiring, files } = harness
    files.set(
      CONFIG_PATH,
      settingsText({
        workflow: {
          intake: ['ba', 'dba'],
          testBeforeDone: false,
          disabledRoles: [],
          routing: [{ role: 'dba', keywords: ['sql'] }],
          reviewer: 'sa',
          approvePlan: false,
          reviewBeforeLand: false
        },
        templates: { ba: { title: 'Product Owner' } }
      })
    )
    await wiring.start()

    await wiring.submitTask({ title: 'Add dark mode', description: 'Follow the system theme.' })
    await handOffToTechLead(harness, readTasks(files)[0]?.id ?? '')

    const prompt = techLeadPrompt(harness)
    // Every active adviser is a possible consult, with its own title and the keywords that point at it.
    expect(prompt).toContain('Product Owner (ba): Turns the task into clear requirements')
    expect(prompt).toContain('Solution Architect (sa): Owns architecture')
    expect(prompt).toContain('Database Administrator (dba): Owns the schema, migrations, queries and data safety. [hints: sql]')
    expect(prompt).toContain('Tester (tester): Owns quality')
    // The Tech Lead decides; only the workflow's intake is always consulted, in its order.
    expect(prompt).toContain('Always consult first, in this order, with office_ask and task_id')
    expect(prompt).toContain('Product Owner (ba), Database Administrator (dba)')
    expect(prompt).toContain('office_request_test')
    expect(prompt).toContain('ask the Solution Architect with office_ask to review')
    expect(readTasks(files)[0]?.lastStep).toBeDefined()
  })

  it('consults nobody automatically by default and still lists every adviser with its hints', async () => {
    const harness = setup({ sessions: [pm, techLead] })
    const { wiring, files } = harness
    await wiring.start()

    await wiring.submitTask({ title: 'Add dark mode', description: 'Follow the system theme.' })
    await handOffToTechLead(harness, readTasks(files)[0]?.id ?? '')

    const prompt = techLeadPrompt(harness)
    expect(prompt).toContain('[hints: database, db, sql')
    expect(prompt).toContain('Tester (tester)')
    // D103: the old fixed intake is gone; an empty always-consult list adds no step at all.
    expect(prompt).not.toContain('Always consult first')
  })

  it('drops the test gate while the Tester is switched off', async () => {
    const harness = setup({ sessions: [pm, techLead] })
    const { wiring, files } = harness
    files.set(
      CONFIG_PATH,
      settingsText({
        workflow: {
          intake: [],
          testBeforeDone: true,
          disabledRoles: ['tester'],
          routing: [],
          reviewer: '',
          approvePlan: false,
          reviewBeforeLand: false
        }
      })
    )
    await wiring.start()

    await wiring.submitTask({ title: 'Add dark mode', description: 'Follow the system theme.' })
    await handOffToTechLead(harness, readTasks(files)[0]?.id ?? '')

    const prompt = techLeadPrompt(harness)
    expect(prompt).not.toContain('Tester (tester)')
    expect(prompt).not.toContain('office_request_test')
    expect(prompt).not.toContain('A passing verdict is required')
  })

  it('stores the repo on the task and names it in the brief', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [techLead], repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    await wiring.start()

    await invoke(IPC.officeSubmitTask, 'Add dark mode', 'Follow the system theme.', 'r1')

    const [task] = readTasks(files)
    expect(task?.repoId).toBe('r1')
    expect(String(toolCalls.find((call) => call.name === 'send_prompt')?.args.text)).toContain(
      'Repository: shop at C:\\src\\shop (id r1)'
    )
  })

  it('refuses a repo that is not one of the office repos, before storing anything', async () => {
    const { wiring, files, toolCalls } = setup({
      sessions: [techLead],
      repos: [repo('r1', 'shop', 'C:\\src\\shop'), repo('r2', 'blog', 'C:\\src\\blog')]
    })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    await wiring.start()

    await expect(invoke(IPC.officeSubmitTask, 'Add dark mode', 'Follow the system theme.', 'r2')).rejects.toThrow(
      'That repository is not one of the office repos.'
    )
    expect(readTasks(files)).toEqual([])
    expect(toolCalls.filter((call) => call.name === 'send_prompt')).toHaveLength(0)
  })

  it('treats a null repo as no repo', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [techLead] })
    await wiring.start()

    await invoke(IPC.officeSubmitTask, 'Add dark mode', 'Follow the system theme.', null)

    expect(readTasks(files)[0]?.repoId).toBeUndefined()
    expect(String(toolCalls.find((call) => call.name === 'send_prompt')?.args.text)).toContain('No repository is set')
  })

  it('uses the workflow prompt from the settings, with its placeholders filled', async () => {
    const harness = setup({ sessions: [pm, techLead], repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    const { wiring, files } = harness
    files.set(
      CONFIG_PATH,
      settingsText({
        repoIds: ['r1'],
        workflowPrompt: 'Custom flow for {{TASK_TITLE}} in {{REPOS}}\nTask {{TASK_ID}}.'
      })
    )
    await wiring.start()

    await wiring.submitTask({ title: 'Add dark mode', description: 'Follow the system theme.', repoId: 'r1' })
    await handOffToTechLead(harness, readTasks(files)[0]?.id ?? '')

    // D106: the person's own flow is the Tech Lead's whole message, not a wrapper around the built-in steps.
    const prompt = techLeadPrompt(harness)
    expect(prompt).toContain('Custom flow for Add dark mode in Repository: shop at C:\\src\\shop (id r1)')
    expect(prompt).toContain('Task generated-id.')
    expect(prompt).not.toContain('You own this task and the team.')
  })

  it('stores every repo of a task that spans several, the repoId argument first, and names them all in the brief', async () => {
    const { wiring, files, toolCalls } = setup({
      sessions: [techLead],
      repos: [repo('r1', 'shop', 'C:\\src\\shop'), repo('r2', 'blog', 'C:\\src\\blog'), repo('r3', 'api', 'C:\\src\\api')]
    })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1', 'r2', 'r3'] }))
    await wiring.start()

    await invoke(IPC.officeSubmitTask, 'Sync orders', 'Use the same order in both.', 'r3', {
      repoIds: ['r1', 'r2', 'r3']
    })

    const [task] = readTasks(files)
    expect(task?.repoId).toBe('r3')
    expect(task?.repoIds).toEqual(['r3', 'r1', 'r2'])
    const prompt = String(toolCalls.find((call) => call.name === 'send_prompt')?.args.text)
    expect(prompt).toContain(
      'Repositories (this task spans them): api at C:\\src\\api (id r3); shop at C:\\src\\shop (id r1); blog at C:\\src\\blog (id r2)'
    )
  })

  it('keeps every repo on a backlog task and sends nothing', async () => {
    const { wiring, files, toolCalls } = setup({
      sessions: [techLead],
      repos: [repo('r1', 'shop', 'C:\\src\\shop'), repo('r2', 'blog', 'C:\\src\\blog')]
    })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1', 'r2'] }))
    await wiring.start()

    await invoke(IPC.officeSubmitTask, 'Sync orders', 'Later.', null, { repoIds: ['r1', 'r2'], backlog: true })

    const [task] = readTasks(files)
    expect(task?.status).toBe('backlog')
    expect(task?.repoId).toBe('r1')
    expect(task?.repoIds).toEqual(['r1', 'r2'])
    expect(toolCalls.filter((call) => call.name === 'send_prompt')).toHaveLength(0)
  })

  it('refuses an unknown repo in the task repos, before storing anything', async () => {
    const { wiring, files, toolCalls } = setup({
      sessions: [techLead],
      repos: [repo('r1', 'shop', 'C:\\src\\shop'), repo('r2', 'blog', 'C:\\src\\blog')]
    })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    await wiring.start()

    await expect(
      invoke(IPC.officeSubmitTask, 'Sync orders', 'Both.', null, { repoIds: ['r1', 'r2'] })
    ).rejects.toThrow('That repository is not one of the office repos.')
    expect(readTasks(files)).toEqual([])
    expect(toolCalls.filter((call) => call.name === 'send_prompt')).toHaveLength(0)
  })

  it('notes the failure and throws when the PM cannot be reached', async () => {
    const { wiring, files } = setup({ sessions: [pm, techLead], failSendPrompt: 'session is closed' })
    await wiring.start()

    await expect(wiring.submitTask({ title: 'Add dark mode', description: 'Follow the system theme.' })).rejects.toThrow(
      /Could not send the task/
    )

    const [task] = readTasks(files)
    // The task stays planning: the PM never saw it, so it must not look delivered.
    expect(task?.status).toBe('planning')
    expect(task?.notes.some((note) => note === 'Could not reach PM: session is closed')).toBe(true)
  })

  it('treats a folder-trust refusal returned as text as a failed send', async () => {
    const refusal =
      '"Project Manager" is asking whether to trust its folder. Nothing was typed. Ask the user, then answer with press_keys (Enter = the highlighted option), and send the prompt again.'
    const { wiring, files } = setup({ sessions: [pm, techLead], sendPromptResult: refusal })
    await wiring.start()

    await expect(wiring.submitTask({ title: 'Add dark mode', description: 'Follow the system theme.' })).rejects.toThrow(
      /Could not send the task/
    )

    const [task] = readTasks(files)
    expect(task?.status).toBe('planning')
    expect(
      task?.notes.some(
        (note) => note.startsWith('Could not reach PM: ') && note.includes('asking whether to trust its folder')
      )
    ).toBe(true)
  })
})

describe('createOfficeWiring D120 submit, brief cleanup, continue and setup', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const developer = session({
    id: 'dev-1',
    name: 'Ada',
    officeRole: 'developer',
    cwd: 'C:\\wt\\ada',
    worktreeId: 'wt-1'
  })
  const tester = session({ id: 'tester-1', name: 'Tester · SHGHL-9 · genera', officeRole: 'tester' })

  it('stores the acceptance criteria a submit passes, trimmed and without the blanks', async () => {
    const harness = setup({ sessions: [techLead] })
    await harness.wiring.start()

    await invoke(IPC.officeSubmitTask, 'Dark mode', 'Follow the theme.', null, {
      acceptance: ['  The toggle works ', '', 'It survives a restart']
    })

    expect(readTasks(harness.files)[0]?.acceptance).toEqual(['The toggle works', 'It survives a restart'])
  })

  it('refuses acceptance criteria that are not a list of text', async () => {
    const harness = setup({ sessions: [techLead] })
    await harness.wiring.start()

    await expect(
      invoke(IPC.officeSubmitTask, 'Dark mode', 'Follow the theme.', null, { acceptance: 'The toggle works' })
    ).rejects.toThrow(/acceptance criteria must be a list of text/)
    await expect(
      invoke(IPC.officeSubmitTask, 'Dark mode', 'Follow the theme.', null, { acceptance: ['ok', 3] })
    ).rejects.toThrow(/Every acceptance criterion must be text/)
    // Nothing was stored by either refused submit.
    expect(readTasks(harness.files)).toEqual([])
  })

  it('deletes a done task brief file and clears its briefPath', async () => {
    const removed: string[] = []
    const BRIEF_PATH = join(USER_DATA, 'office', 'briefs', 't-1-1000.md')
    const harness = setup({
      sessions: [tester],
      io: {
        readdir: async (path) =>
          path === join(USER_DATA, 'office', 'briefs') ? ['t-1-1000.md', 't-2-1000.md'] : [],
        removeFile: async (path) => {
          removed.push(path)
        }
      }
    })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'QA the fix',
        status: 'review',
        intent: 'test',
        ownerRole: 'tester',
        ticketId: 'SHGHL-9',
        testerSession: 'tester-1',
        report: { summary: 'QA PASS', at: 1, read: false },
        briefPath: BRIEF_PATH
      })
    ])
    await harness.wiring.start()

    await harness.callTool('tester', 'tester-1', 'office_test_report', {
      task_id: 't-1',
      verdict: 'pass',
      summary: 'All green.'
    })
    await tick(10)

    expect(readTasks(harness.files)[0]?.status).toBe('done')
    expect(removed).toEqual([BRIEF_PATH])
    expect(readTasks(harness.files)[0]?.briefPath).toBeUndefined()
  })

  it('Continue all resumes the restart-paused tasks in priority order', async () => {
    const second = session({ id: 'dev-2', name: 'Bob', officeRole: 'developer' })
    const harness = setup({ sessions: [developer, second] })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Low',
        status: 'in-progress',
        developerSession: 'dev-1',
        priority: 1,
        createdAt: 1,
        paused: { reason: 'restart', at: 1 },
        lastStep: { sessionId: 'dev-1', label: 'Assignment', prompt: 'Build it.', at: 1 }
      }),
      storedTask({
        id: 't-2',
        title: 'High',
        status: 'in-progress',
        developerSession: 'dev-2',
        priority: 3,
        createdAt: 2,
        paused: { reason: 'restart', at: 1 },
        lastStep: { sessionId: 'dev-2', label: 'Assignment', prompt: 'Build it.', at: 1 }
      })
    ])
    await harness.wiring.start()

    await invoke(IPC.officeContinueAll)

    const sends = harness.toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sends.map((call) => call.args.session)).toEqual(['dev-2', 'dev-1'])
    for (const task of readTasks(harness.files)) {
      expect(task.paused).toBeUndefined()
      expect(task.notes).toContain('Continued by the user')
    }
  })

  it('continues a restart-paused task by itself when autoContinueAfterRestart is on', async () => {
    const harness = setup({ sessions: [developer] })
    harness.files.set(CONFIG_PATH, settingsText({ autoContinueAfterRestart: true }))
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        developerSession: 'dev-1',
        paused: { reason: 'restart', at: 1 },
        lastStep: { sessionId: 'dev-1', label: 'Assignment', prompt: 'Build it.', at: 1 }
      })
    ])

    await harness.wiring.start()
    await tick(10)

    expect(readTasks(harness.files)[0]?.paused).toBeUndefined()
    expect(harness.toolCalls.filter((call) => call.name === 'send_prompt').map((call) => call.args.session)).toEqual([
      'dev-1'
    ])
  })

  it('tells the person once when a stuck task is left for the person', async () => {
    const pm = session({ id: 'pm-1', name: 'Project Manager', officeRole: 'pm' })
    const harness = setup({ sessions: [pm] })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'in-progress',
        ownerRole: 'pm',
        lastStep: { sessionId: 'pm-1', label: 'Hand-off', prompt: 'Do it.', at: -1_200_000 },
        stuck: { role: 'pm', message: 'No progress; resent the last step', at: -400_000, count: 2 }
      })
    ])
    harness.setRuntime('pm-1', { ...runtime('pm-1'), activity: 'working' })
    await harness.wiring.start()
    harness.setRuntime('pm-1', undefined)

    await harness.fireTimers(60_000)
    await harness.fireTimers(60_000)

    const stuck = harness.notices.filter((notice) => notice.title === 'Office: Dark mode is stuck')
    expect(stuck).toHaveLength(1)
    expect(stuck[0]?.body).toContain('left for the person')
    expect(harness.sounds.filter((sound) => sound === 'office-question')).toHaveLength(1)
    expect(readTasks(harness.files)[0]?.stuck?.message).toContain('left for the person')
  })

  it('summarizes the BA into manual/conversation-<date>.md and then starts a fresh conversation', async () => {
    const ba = session({ id: 'ba-1', name: 'Business Analyst', officeRole: 'ba', cwd: 'C:\\office\\workspace\\ba' })
    const harness = setup({ sessions: [ba] })
    await harness.wiring.start()

    await invoke(IPC.officeSummarizeFreshAdvisor, 'ba')

    const sent = harness.toolCalls.find((call) => call.name === 'send_prompt' && call.args.session === 'ba-1')
    const text = String(sent?.args.text)
    expect(text).toContain('conversation-')
    expect(text).toContain('manual/')
    expect(harness.removedSessions).toContain('ba-1')
    expect(harness.created.some((input) => input.officeRole === 'ba')).toBe(true)
  })

  it('refuses to summarize the Tester', async () => {
    const harness = setup({ sessions: [tester] })
    await harness.wiring.start()

    await expect(invoke(IPC.officeSummarizeFreshAdvisor, 'tester')).rejects.toThrow(/Tester has no shared session/)
  })

  it('runs the repo setup and copies its files when a developer gets a new worktree', async () => {
    const runs: { readonly command: string; readonly cwd: string }[] = []
    const copied: { readonly from: string; readonly to: string }[] = []
    const harness = setup({
      sessions: [techLead],
      repos: [repo('r1', 'shop', 'C:\\src\\shop')],
      io: {
        runCommand: async (command, cwd) => {
          runs.push({ command, cwd })
          return { code: 0, output: 'hi' }
        },
        copyFile: async (from, to) => {
          copied.push({ from, to })
        }
      }
    })
    // A FILE in the repo (the setup io checks files; a folder of that name would not be copied).
    harness.files.set(join('C:\\src\\shop', '.env'), 'E2E=1')
    harness.files.set(
      CONFIG_PATH,
      settingsText({
        repoIds: ['r1'],
        repoCommands: { r1: { test: '', build: '', setup: 'echo hi', copyFiles: ['.env'] } }
      })
    )
    writeTasks(harness.files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'planning', repoId: 'r1' })])
    await harness.wiring.start()

    await harness.callTool('techlead', 'tl-1', 'office_assign_developer', { task_id: 't-1', name: 'Bob' })

    const worktreePath = 'C:\\wt\\office-bob-t-1'
    expect(runs).toEqual([{ command: 'echo hi', cwd: worktreePath }])
    expect(copied).toEqual([{ from: join('C:\\src\\shop', '.env'), to: join(worktreePath, '.env') }])
    expect(readTasks(harness.files)[0]?.notes.join('\n')).toContain('Worktree setup')
  })
})
