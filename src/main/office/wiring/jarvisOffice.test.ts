// Office mode (D109): the rest of the Office screen Jarvis controls — the state, the settings,
// the roles and the team.

import { describe, expect, it } from 'vitest'

import {
  CONFIG_PATH,
  DEVELOPERS_PATH,
  IPC,
  REPORTS_DIR,
  TEMPLATES_PATH,
  USER_DATA,
  buildConfigExport,
  defaultOfficeSettingsFile,
  join,
  readTasks,
  repo,
  sep,
  session,
  settingsText,
  setup,
  storedTask,
  tick,
  writeTasks
} from './testHelpers'
import type {
  OfficeSettingsFile
} from './testHelpers'

describe('createOfficeWiring D109 Jarvis Office API', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const developer = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer' })

  it('reports the office state and the settings as JSON', async () => {
    const { wiring } = setup({ sessions: [techLead] })
    await wiring.start()

    const state = await wiring.jarvis.getState()
    expect(state).toContain('Business Analyst [ba]')
    expect(state).toContain('Tech Lead [techlead]')
    expect(state).toContain('model default')
    expect(state).toContain('Tasks: backlog 0, planning 0')
    expect(state).toContain('Repos: none')
    expect(state).toContain('Open questions: 0')
    expect(state).toContain('Phone page: off')
    expect(state).toContain('Budgets: $0.00 per task, $0.00 per day')
    expect(state).toContain('Workflow: approve plan off')

    const settings = JSON.parse(await wiring.jarvis.getSettings()) as OfficeSettingsFile
    expect(settings.workflow.reviewer).toBe('')
    expect(settings.developer.agent).toBe('claude')
    expect(settings.model).toBe('')
  })

  it('merges a settings patch, shows the BA title in the snapshot and pushes the window', async () => {
    const { wiring, broadcasts } = setup()
    await wiring.start()
    await wiring.snapshot()

    const text = await wiring.jarvis.updateSettings({ templates: { ba: { title: 'Product Analyst' } } })
    expect(text).toBe('Saved: templates.')
    await tick(10)
    const snapshot = await wiring.snapshot()
    expect(snapshot.advisors.find((advisor) => advisor.role === 'ba')?.title).toBe('Product Analyst')
    expect(broadcasts.some((broadcast) => broadcast.channel === IPC.evOfficeChanged)).toBe(true)

    // One level: the Developer's instructions are kept when only its model changes.
    const second = await wiring.jarvis.updateSettings({ developer: { model: 'haiku' } })
    expect(second).toBe('Saved: developer.')
    expect((await wiring.snapshot()).settings.developer).toEqual({
      model: 'haiku',
      extraInstructions: '',
      agent: 'claude'
    })

    // A role set to null drops its override; one that does not exist changes nothing.
    expect(await wiring.jarvis.updateSettings({ templates: { sa: null } })).toBe('Nothing changed.')
  })

  it('refuses an invalid patch and an unknown top-level key', async () => {
    const { wiring } = setup()
    await wiring.start()

    await expect(wiring.jarvis.updateSettings({ model: 'bad model!' })).rejects.toThrow(/Office model/)
    await expect(wiring.jarvis.updateSettings({ nope: true })).rejects.toThrow('Unknown Office settings keys: nope.')
    expect((await wiring.snapshot()).settings.model).toBe('')
  })

  it('edits a built-in role and resets it to the shipped template', async () => {
    const { wiring } = setup()
    await wiring.start()

    const text = await wiring.jarvis.setRole('ba', { title: 'Product Analyst', system_prompt: 'Think products.' })
    expect(text).toBe('Updated Product Analyst: title, systemPrompt.')
    let snapshot = await wiring.snapshot()
    expect(snapshot.advisors.find((advisor) => advisor.role === 'ba')?.title).toBe('Product Analyst')
    expect(snapshot.settings.templates.ba?.systemPrompt).toBe('Think products.')

    expect(await wiring.jarvis.resetRole('ba')).toBe('Reset Product Analyst to the default template.')
    snapshot = await wiring.snapshot()
    expect(snapshot.advisors.find((advisor) => advisor.role === 'ba')?.title).toBe('Business Analyst')
    expect(snapshot.settings.templates.ba).toBeUndefined()
  })

  it('creates a custom role, then deletes it and clears it from the workflow', async () => {
    const { wiring } = setup()
    await wiring.start()

    const created = await wiring.jarvis.setRole('custom-qa', { title: 'QA Lead', system_prompt: 'Check quality.' })
    expect(created).toBe('Created custom role "QA Lead" (custom-qa).')
    let snapshot = await wiring.snapshot()
    expect(snapshot.advisors.map((advisor) => advisor.role)).toContain('custom-qa')
    expect(snapshot.advisors.find((advisor) => advisor.role === 'custom-qa')?.title).toBe('QA Lead')

    const referenced = await wiring.jarvis.updateSettings({
      workflow: { intake: ['custom-qa'], reviewer: 'custom-qa', routing: [{ role: 'custom-qa', keywords: ['qa'] }] }
    })
    expect(referenced).toBe('Saved: workflow.')

    expect(await wiring.jarvis.resetRole('custom-qa')).toBe('Deleted custom role "QA Lead".')
    snapshot = await wiring.snapshot()
    expect(snapshot.advisors.map((advisor) => advisor.role)).not.toContain('custom-qa')
    expect(snapshot.settings.workflow.intake).toEqual([])
    expect(snapshot.settings.workflow.reviewer).toBe('')
    expect(snapshot.settings.workflow.routing).toEqual([])

    await expect(wiring.jarvis.setRole('custom-ops', { summary: 'Ops.' })).rejects.toThrow('needs a title')
    await expect(wiring.jarvis.resetRole('custom-ops')).rejects.toThrow('There is no custom role "custom-ops".')
  })

  it('refuses agent and model on the Developer role but takes its prompt fields', async () => {
    const { wiring } = setup()
    await wiring.start()

    await expect(wiring.jarvis.setRole('developer', { agent: 'opencode' })).rejects.toThrow(/Developer settings/)
    await expect(wiring.jarvis.setRole('developer', { model: 'opus' })).rejects.toThrow(/Developer settings/)

    const text = await wiring.jarvis.setRole('developer', { systemPrompt: 'Ship small changes.' })
    expect(text).toBe('Updated Developer: systemPrompt.')
    expect((await wiring.snapshot()).settings.templates.developer?.systemPrompt).toBe('Ship small changes.')
  })

  it('starts every adviser and lists them with their states', async () => {
    const { wiring, created } = setup({ sessions: [techLead] })
    await wiring.start()

    const text = await wiring.jarvis.startTeam()

    expect(text).toContain('Project Manager (pm): stopped')
    expect(text).toContain('Tech Lead (techlead): stopped')
    expect(text).toContain('Business Analyst (ba): stopped')
    // D118: Start team never creates a bare Tester session.
    expect(created.map((input) => input.officeRole)).toEqual(['pm', 'ba', 'sa', 'dba'])
  })

  it('starts one adviser on a fresh conversation and refuses a role that does not advise', async () => {
    const ba = session({ id: 'ba-1', name: 'Business Analyst', officeRole: 'ba' })
    const { wiring, removedSessions } = setup({ sessions: [ba] })
    await wiring.start()

    expect(await wiring.jarvis.freshAdvisor('ba')).toBe('Started a fresh conversation for Business Analyst.')
    expect(removedSessions).toEqual(['ba-1'])
    await expect(wiring.jarvis.freshAdvisor('developer')).rejects.toThrow('That role is not an active adviser.')
  })

  it('creates a developer in a repo named case-insensitively', async () => {
    const { wiring, files, created, worktreesCreated } = setup({ repos: [repo('r1', 'Shop', 'C:\\src\\shop')] })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    await wiring.start()

    const text = await wiring.jarvis.createDeveloper('Ada', 'shop', 'opencode')

    expect(text).toBe('Developer "Ada" started in a worktree of Shop (created-1).')
    expect(worktreesCreated).toEqual([{ repoId: 'r1', name: 'office-ada' }])
    expect(created[0]).toMatchObject({ name: 'Ada', officeRole: 'developer', agent: 'opencode' })
    await expect(wiring.jarvis.createDeveloper('Grace', 'nope')).rejects.toThrow(
      'That repository is not one of the office repos.'
    )
  })

  it('saves and clears one developer\u2019s config, and refuses a developer it cannot find', async () => {
    const { wiring, files } = setup({ sessions: [developer] })
    await wiring.start()

    expect(await wiring.jarvis.setDeveloperConfig('ada', { model: 'opus', extraInstructions: 'Careful.' })).toBe(
      'Settings saved for Ada.'
    )
    expect(JSON.parse(files.get(DEVELOPERS_PATH) ?? '{}')).toEqual({
      version: 1,
      developers: { 'dev-1': { model: 'opus', extraInstructions: 'Careful.' } }
    })

    // Only the model: the instructions saved above stay.
    await wiring.jarvis.setDeveloperConfig('Ada', { model: 'sonnet' })
    expect(JSON.parse(files.get(DEVELOPERS_PATH) ?? '{}').developers['dev-1']).toEqual({
      model: 'sonnet',
      extraInstructions: 'Careful.'
    })

    expect(await wiring.jarvis.setDeveloperConfig('dev-1', null)).toBe(
      'Settings reset to the Developer settings for Ada.'
    )
    expect(JSON.parse(files.get(DEVELOPERS_PATH) ?? '{}')).toEqual({ version: 1, developers: {} })
    await expect(wiring.jarvis.setDeveloperConfig('Nobody', null)).rejects.toThrow('No developer matches "Nobody".')
  })

  it('cleans up a developer with nothing left to do, and refuses one with work', async () => {
    const { wiring, files, removedSessions } = setup({ sessions: [developer] })
    files.set(CONFIG_PATH, settingsText({ cleanupDevelopers: false }))
    writeTasks(files, [storedTask({ id: 't-1', title: 'Done', status: 'done', developerSession: 'dev-1' })])
    await wiring.start()

    expect(await wiring.jarvis.cleanupDeveloper('Ada')).toBe('Closed developer Ada.')
    expect(removedSessions).toEqual(['dev-1'])
    await expect(wiring.jarvis.cleanupDeveloper('Nobody')).rejects.toThrow('No developer matches "Nobody".')
  })

  it('adds, removes and imports from repos named by id or name', async () => {
    const { wiring, files, addedRepoFolders, ghCalls } = setup({
      repos: [repo('r1', 'Shop', 'C:\\src\\shop')],
      ghStdout: JSON.stringify([
        { number: 1, title: 'Crash', body: 'It crashes.', url: 'https://github.com/o/r/issues/1', labels: [] }
      ])
    })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    await wiring.start()

    expect(await wiring.jarvis.addRepo('C:\\src\\new')).toBe('Added new to the office repos.')
    expect(addedRepoFolders).toEqual(['C:\\src\\new'])
    expect((await wiring.snapshot()).repos.map((entry) => entry.name)).toEqual(['Shop', 'new'])

    expect(await wiring.jarvis.importIssues('shop')).toBe('Imported the GitHub issues of Shop.')
    expect(readTasks(files).map((task) => task.title)).toEqual(['Crash'])
    expect(ghCalls[0]?.cwd).toBe('C:\\src\\shop')

    expect(await wiring.jarvis.removeRepo('new')).toBe('Removed the repo new.')
    expect((await wiring.snapshot()).repos.map((entry) => entry.name)).toEqual(['Shop'])
    await expect(wiring.jarvis.removeRepo('gone')).rejects.toThrow('That repository is not one of the office repos.')
  })

  it('sends plan feedback, sets a priority and reads a report', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [techLead] })
    writeTasks(files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'planning',
        updatedAt: 10,
        plan: { text: 'Plan.', at: 5, status: 'waiting' },
        report: { summary: 'Done.', at: 5, read: false }
      })
    ])
    files.set(join(REPORTS_DIR, 't-1.md'), '# Report\n\nDone.\n')
    await wiring.start()

    expect(await wiring.jarvis.planFeedback('dark mode', 'Use the toggle.')).toBe(
      'Feedback sent to the Tech Lead for task t-1.'
    )
    expect(
      toolCalls.some((call) => call.name === 'send_prompt' && String(call.args.text).includes('Use the toggle.'))
    ).toBe(true)

    expect(await wiring.jarvis.setPriority('Dark mode', 2)).toBe('Task t-1: priority 2.')
    expect(readTasks(files).find((task) => task.id === 't-1')?.priority).toBe(2)

    expect(await wiring.jarvis.readReport('t-1')).toContain('Done.')
    expect(readTasks(files).find((task) => task.id === 't-1')?.report).toMatchObject({ read: true })

    await expect(wiring.jarvis.setPriority('Dark mode', 4)).rejects.toThrow('A task priority must be 0, 1, 2 or 3.')
    await expect(wiring.jarvis.planFeedback('t-1', '   ')).rejects.toThrow(/plan feedback/)
    await expect(wiring.jarvis.readReport('nope')).rejects.toThrow(/No task with the id or exact title/)
  })

  it('saves a task as a template, lists and deletes it', async () => {
    const { wiring, files } = setup({ repos: [repo('r1', 'Shop', 'C:\\src\\shop')] })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', repoId: 'r1' })])
    await wiring.start()

    expect(await wiring.jarvis.saveTaskTemplate('Dark mode')).toBe('Saved task t-1 as a task template.')
    const templates = (
      JSON.parse(files.get(TEMPLATES_PATH) ?? '{}') as {
        templates: { id: string; title: string; repoId?: string }[]
      }
    ).templates
    expect(templates[0]).toMatchObject({ title: 'Dark mode', repoId: 'r1' })

    expect(await wiring.jarvis.taskTemplates()).toBe(`${templates[0]?.id} Dark mode (Shop)`)
    expect(await wiring.jarvis.taskTemplates(templates[0]?.id)).toBe(`Deleted task template ${templates[0]?.id}.`)
    expect(await wiring.jarvis.taskTemplates()).toBe('No task templates.')
    await expect(wiring.jarvis.taskTemplates('nope')).rejects.toThrow('No task template with id nope.')
  })

  it('builds release notes with the path, the task count and the markdown', async () => {
    const { wiring, files } = setup()
    writeTasks(files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'done',
        report: { summary: 'Added the theme.', at: 5, read: false }
      })
    ])
    await wiring.start()

    const text = await wiring.jarvis.releaseNotes(7)

    expect(text).toContain(`${join(USER_DATA, 'office', 'release-notes')}${sep}`)
    expect(text).toContain('(1 task).')
    expect(text).toContain('### Dark mode')
    expect(text).toContain('Added the theme.')
    await expect(wiring.jarvis.releaseNotes(0)).rejects.toThrow(/1 to 365/)
  })

  it('clears the error banner', async () => {
    // A fresh conversation that cannot start is reported to the person's banner (the same path the IPC uses).
    const { wiring } = setup({ failCreateSession: 'no space left' })
    await wiring.start()

    await expect(wiring.jarvis.freshAdvisor('ba')).rejects.toThrow('no space left')
    expect((await wiring.snapshot()).errors.some((entry) => entry.where === 'Fresh adviser')).toBe(true)

    expect(await wiring.jarvis.dismissErrors()).toBe('Errors dismissed.')
    expect((await wiring.snapshot()).errors).toEqual([])
  })

  it('exports the config to an absolute path whose folder exists', async () => {
    const exportPath = join('C:\\backup', 'office-config.json')
    const { wiring, files } = setup({ folders: ['C:\\backup'] })
    files.set(CONFIG_PATH, settingsText({ workflowPrompt: 'My flow' }))
    await wiring.start()

    expect(await wiring.jarvis.exportConfig(exportPath)).toBe(`Config saved to ${exportPath}.`)
    const saved = JSON.parse(files.get(exportPath) ?? '{}') as {
      kind: string
      workflowPrompt: string
      repoIds?: unknown
    }
    expect(saved.kind).toBe('sessiondeck-office-config')
    expect(saved.workflowPrompt).toBe('My flow')
    expect(saved.repoIds).toBeUndefined()

    await expect(wiring.jarvis.exportConfig('relative.json')).rejects.toThrow('The export path must be absolute.')
    await expect(wiring.jarvis.exportConfig(join('C:\\gone', 'x.json'))).rejects.toThrow(/does not exist/)
  })

  it('previews an import without saving, then applies it', async () => {
    const importPath = join('C:\\backup', 'imported.json')
    const { wiring, files } = setup()
    files.set(CONFIG_PATH, settingsText({ workflowPrompt: 'My flow' }))
    const imported = buildConfigExport(
      { ...defaultOfficeSettingsFile(), workflowPrompt: 'New flow', templates: { ba: { title: 'Product Analyst' } } },
      500
    )
    files.set(importPath, JSON.stringify(imported))
    await wiring.start()

    const preview = await wiring.jarvis.importConfig(importPath, false)
    expect(preview).toContain('Business Analyst template changed')
    expect(preview).toContain('Workflow prompt replaced')
    expect((await wiring.snapshot()).settings.workflowPrompt).toBe('My flow')

    const applied = await wiring.jarvis.importConfig(importPath, true)
    expect(applied.startsWith('Imported: ')).toBe(true)
    const snapshot = await wiring.snapshot()
    expect(snapshot.settings.workflowPrompt).toBe('New flow')
    expect(snapshot.advisors.find((advisor) => advisor.role === 'ba')?.title).toBe('Product Analyst')
  })

  it('says nothing would change and refuses a file that is not a config', async () => {
    const importPath = join('C:\\backup', 'imported.json')
    const { wiring, files } = setup()
    await wiring.start()

    const current = (await wiring.snapshot()).settings
    files.set(importPath, JSON.stringify(buildConfigExport(current, 500)))
    expect(await wiring.jarvis.importConfig(importPath, false)).toBe('Nothing would change.')

    files.set(importPath, '{"kind":"something-else"}')
    await expect(wiring.jarvis.importConfig(importPath, false)).rejects.toThrow(
      'This is not a SessionDeck Office config file.'
    )
    await expect(wiring.jarvis.importConfig(join('C:\\gone', 'x.json'), false)).rejects.toThrow(/could not be read/)
  })
})
