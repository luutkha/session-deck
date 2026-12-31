// Office mode (D106): the Office sessions — the developer's own settings and the agent it runs on.

import { describe, expect, it } from 'vitest'

import {
  CONFIG_PATH,
  DEVELOPERS_PATH,
  IPC,
  USER_DATA,
  invoke,
  join,
  repo,
  runtime,
  session,
  settingsText,
  setup,
  worktree
} from './testHelpers'
import type {
  OfficeSnapshot
} from './testHelpers'

describe('createOfficeWiring developers', () => {
  const developer = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer' })
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })

  it('saves a developer override, restarts its running session and shows it in the snapshot', async () => {
    const { wiring, files, restarted } = setup({
      sessions: [developer, techLead],
      runtimes: { 'dev-1': runtime('dev-1') }
    })
    await wiring.start()

    const snapshot = (await invoke(IPC.officeSetDeveloperConfig, 'dev-1', {
      model: 'opus',
      extraInstructions: ' Write tests first. '
    })) as { developers: { sessionId: string; config?: unknown }[] }

    expect(JSON.parse(files.get(DEVELOPERS_PATH) ?? '{}')).toEqual({
      version: 1,
      developers: { 'dev-1': { model: 'opus', extraInstructions: 'Write tests first.' } }
    })
    expect(restarted).toEqual(['dev-1'])
    expect(snapshot.developers.find((view) => view.sessionId === 'dev-1')?.config).toEqual({
      model: 'opus',
      extraInstructions: 'Write tests first.'
    })
  })

  it('does not restart a developer that is not running', async () => {
    const { wiring, restarted } = setup({ sessions: [developer] })
    await wiring.start()

    await invoke(IPC.officeSetDeveloperConfig, 'dev-1', { model: 'opus', extraInstructions: '' })

    expect(restarted).toEqual([])
  })

  it('removes the override on null', async () => {
    const { wiring, files } = setup({ sessions: [developer] })
    files.set(DEVELOPERS_PATH, JSON.stringify({ version: 1, developers: { 'dev-1': { model: 'opus', extraInstructions: '' } } }))
    await wiring.start()

    const snapshot = (await invoke(IPC.officeSetDeveloperConfig, 'dev-1', null)) as { developers: { config?: unknown }[] }

    expect(JSON.parse(files.get(DEVELOPERS_PATH) ?? '{}')).toEqual({ version: 1, developers: {} })
    expect(snapshot.developers[0]?.config).toBeUndefined()
  })

  it('refuses a bad config, a non-developer session and leaves the saved file alone', async () => {
    const { wiring, files, errors } = setup({ sessions: [developer, techLead], runtimes: { 'dev-1': runtime('dev-1') }, failRestart: 'restart failed' })
    await wiring.start()

    await expect(invoke(IPC.officeSetDeveloperConfig, 'dev-1', { model: 'opus!', extraInstructions: '' })).rejects.toThrow(
      /developer model/
    )
    await expect(invoke(IPC.officeSetDeveloperConfig, 'tl-1', { model: 'opus', extraInstructions: '' })).rejects.toThrow(
      /Only an Office developer/
    )
    expect(files.has(DEVELOPERS_PATH)).toBe(false)

    // A failed restart is reported, the config stays saved.
    await expect(invoke(IPC.officeSetDeveloperConfig, 'dev-1', { model: 'opus', extraInstructions: '' })).resolves.toBeDefined()
    expect(files.has(DEVELOPERS_PATH)).toBe(true)
    expect(errors.join('\n')).toMatch(/restart failed/)
  })

  it('creates a developer with its own new worktree when given a repo', async () => {
    const { wiring, files, created, worktreesCreated } = setup({ repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    await wiring.start()

    await invoke(IPC.officeCreateDeveloper, 'Ada', null, 'r1')

    expect(worktreesCreated).toEqual([{ repoId: 'r1', name: 'office-ada' }])
    expect(created[0]).toMatchObject({ name: 'Ada', cwd: join('C:\\wt', 'office-ada'), worktreeId: 'wt-new', officeRole: 'developer' })
  })

  it('uses an existing worktree when one is named, and refuses a repo that is not an office repo', async () => {
    const { wiring, files, created } = setup({
      repos: [repo('r1', 'shop', 'C:\\src\\shop')],
      worktrees: [worktree('wt-keep', 'r1', 'C:\\wt\\keep')]
    })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    await wiring.start()

    await invoke(IPC.officeCreateDeveloper, 'Ada', 'wt-keep', null)
    expect(created[0]).toMatchObject({ cwd: 'C:\\wt\\keep', worktreeId: 'wt-keep' })

    await expect(invoke(IPC.officeCreateDeveloper, 'Grace', null, 'r2')).rejects.toThrow(
      'That repository is not one of the office repos.'
    )
  })

  it('creates an OpenCode developer when that agent is asked for, and shows it in the snapshot', async () => {
    const { wiring, created } = setup()
    await wiring.start()

    const snapshot = (await invoke(IPC.officeCreateDeveloper, 'Ada', null, null, 'opencode')) as OfficeSnapshot

    expect(created[0]).toMatchObject({ name: 'Ada', agent: 'opencode', officeRole: 'developer' })
    expect(snapshot.developers[0]?.agent).toBe('opencode')
  })

  it('creates a Cursor developer when that agent is asked for, and shows it in the snapshot', async () => {
    const { wiring, created } = setup()
    await wiring.start()

    const snapshot = (await invoke(IPC.officeCreateDeveloper, 'Ada', null, null, 'cursor')) as OfficeSnapshot

    expect(created[0]).toMatchObject({ name: 'Ada', agent: 'cursor', officeRole: 'developer' })
    expect(snapshot.developers[0]?.agent).toBe('cursor')
    // Its launch extras ask Cursor to approve the Office server.
    const extras = wiring.launchExtrasFor(session({ id: 'created-1', name: 'Ada', officeRole: 'developer', agent: 'cursor' }))
    expect(extras.cursorArgs?.[0]).toBe('--approve-mcps')
  })

  it('refuses an agent the contract does not know', async () => {
    const { wiring, created } = setup()
    await wiring.start()

    await expect(invoke(IPC.officeCreateDeveloper, 'Ada', null, null, 'gemini')).rejects.toThrow(
      /Invalid developer agent/
    )
    expect(created).toEqual([])
  })

  it('starts a Tech Lead developer on the Developer settings agent', async () => {
    const { wiring, files, created, callTool } = setup({ sessions: [techLead] })
    files.set(CONFIG_PATH, settingsText({ developer: { model: '', extraInstructions: '', agent: 'opencode' } }))
    await wiring.start()

    await callTool('techlead', 'tl-1', 'office_create_developer', { name: 'Ada' })

    expect(created.find((entry) => entry.officeRole === 'developer')?.agent).toBe('opencode')
  })

  it('keeps advisers on Claude even when the Developer settings ask for OpenCode', async () => {
    const { wiring, files, created } = setup({ sessions: [techLead] })
    files.set(CONFIG_PATH, settingsText({ developer: { model: '', extraInstructions: '', agent: 'opencode' } }))
    await wiring.start()

    await invoke(IPC.officeStartAdvisors)

    expect(created.length).toBeGreaterThan(0)
    expect(created.every((entry) => entry.agent === 'claude')).toBe(true)
  })

  it('starts a BA on OpenCode when its template asks for it (D108)', async () => {
    const { wiring, files, created, dirs } = setup()
    files.set(
      CONFIG_PATH,
      settingsText({ templates: { ba: { agent: 'opencode', model: 'anthropic/claude-sonnet-4' } } })
    )
    await wiring.start()

    const snapshot = (await invoke(IPC.officeStartAdvisors)) as OfficeSnapshot

    const ba = created.find((entry) => entry.officeRole === 'ba')
    expect(ba).toMatchObject({ agent: 'opencode', cwd: join(USER_DATA, 'office', 'workspace', 'ba') })
    expect(dirs).toContain(join(USER_DATA, 'office', 'workspace', 'ba'))
    expect(snapshot.advisors.find((advisor) => advisor.role === 'ba')?.agent).toBe('opencode')
    // Its launch carries the shared Office server, and the template's model, in OpenCode's config.
    const extras = wiring.launchExtrasFor(
      session({
        id: 'created-1',
        name: 'Business Analyst',
        officeRole: 'ba',
        agent: 'opencode',
        cwd: join(USER_DATA, 'office', 'workspace', 'ba')
      })
    )
    const config = extras.opencodeConfig as { model?: string; mcp: Record<string, unknown> }
    expect(config.mcp.office).toBeDefined()
    expect(config.model).toBe('anthropic/claude-sonnet-4')
  })

  it('starts a Cursor Tech Lead in its own workspace folder and gives it the repos (D108)', async () => {
    const { wiring, files, created } = setup({ repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'], templates: { techlead: { agent: 'cursor' } } }))
    await wiring.start()

    await invoke(IPC.officeStartAdvisors)

    const techLeadSession = created.find((entry) => entry.officeRole === 'techlead')
    expect(techLeadSession).toMatchObject({
      agent: 'cursor',
      cwd: join(USER_DATA, 'office', 'workspace', 'techlead')
    })
    const extras = wiring.launchExtrasFor(
      session({
        id: 'created-1',
        name: 'Tech Lead',
        officeRole: 'techlead',
        agent: 'cursor',
        cwd: join(USER_DATA, 'office', 'workspace', 'techlead')
      })
    )
    expect(extras.cursorArgs).toEqual(['--approve-mcps', '--add-dir', 'C:\\src\\shop'])
  })

  it('replaces the BA session when its agent changes from Claude to OpenCode (D108)', async () => {
    const oldBa = session({ id: 'ba-old', name: 'Business Analyst', officeRole: 'ba' })
    const { wiring, files, created, removedSessions } = setup({ sessions: [oldBa] })
    files.set(CONFIG_PATH, settingsText({ templates: { ba: { agent: 'opencode' } } }))
    await wiring.start()

    await invoke(IPC.officeStartAdvisors)

    expect(removedSessions).toContain('ba-old')
    expect(created.find((entry) => entry.officeRole === 'ba')?.agent).toBe('opencode')
  })
})
