// Office mode (D101): the wiring itself — the sessions it starts, the launch extras they get and
// the snapshot the window asks for (D106: the same file the app uses).

import { describe, expect, it } from 'vitest'

import {
  CONFIG_PATH,
  DEVELOPERS_PATH,
  USER_DATA,
  createOfficeWiring,
  findDeveloper,
  join,
  repo,
  session,
  settingsText,
  setup,
  storedTask,
  turn,
  writeTasks
} from './testHelpers'
import type {
  OfficeWiringIo,
  SessionController,
  SessionStore
} from './testHelpers'

describe('findDeveloper', () => {
  const developers = [
    { sessionId: 's1', name: 'Ada Lovelace', state: 'idle' },
    { sessionId: 's2', name: 'Grace Hopper', state: 'idle' },
    { sessionId: 's3', name: 'Ada Byron', state: 'idle' }
  ]

  it('finds by exact id first', () => {
    expect(findDeveloper(developers, 's2')?.name).toBe('Grace Hopper')
    // An id wins even when it also looks like part of a name.
    expect(findDeveloper([{ sessionId: 'Ada', name: 'Someone', state: 'idle' }], 'Ada')?.sessionId).toBe('Ada')
  })

  it('finds by case-insensitive exact name', () => {
    expect(findDeveloper(developers, '  grace hopper ')?.sessionId).toBe('s2')
  })

  it('finds by a unique case-insensitive substring', () => {
    expect(findDeveloper(developers, 'grace')?.sessionId).toBe('s2')
    expect(findDeveloper(developers, 'LOVELACE')?.sessionId).toBe('s1')
  })

  it('returns undefined for no match, an empty name or an ambiguous substring', () => {
    expect(findDeveloper(developers, 'nobody')).toBeUndefined()
    expect(findDeveloper(developers, '   ')).toBeUndefined()
    // "Ada" matches both Ada Lovelace and Ada Byron.
    expect(findDeveloper(developers, 'ada')).toBeUndefined()
  })
})

describe('createOfficeWiring launchExtrasFor', () => {
  it('adds nothing for a normal session', async () => {
    const { wiring } = setup()
    await wiring.start()
    expect(wiring.launchExtrasFor(session({ id: 'plain', name: 'Plain' }))).toEqual({})
  })

  it('adds the Office Claude arguments to a Claude Office session after start', async () => {
    const { wiring, files, dirs } = setup()
    await wiring.start()
    const extras = wiring.launchExtrasFor(session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' }))
    expect(extras.claudeArgs).toBeDefined()
    expect(extras.claudeArgs?.[0]).toBe('--mcp-config')
    expect(extras.claudeArgs).toContain('--append-system-prompt-file')
    // The host wrote this session's two launch files (with an explicit 'claude' agent it takes the Claude branch).
    expect([...files.keys()].some((path) => path.endsWith('tl-1.json'))).toBe(true)
    expect([...files.keys()].some((path) => path.endsWith('tl-1.md'))).toBe(true)
    expect(dirs).toContain(join(USER_DATA, 'office', 'workspace'))
  })

  it('gives an OpenCode developer the Office config (the shared server, its role and session in the headers)', async () => {
    const { wiring, files } = setup()
    await wiring.start()

    const extras = wiring.launchExtrasFor(session({ id: 'dev-1', name: 'Dev', officeRole: 'developer', agent: 'opencode' }))

    expect(extras.claudeArgs).toBeUndefined()
    const config = extras.opencodeConfig as {
      mcp: Record<string, { type: string; url: string; headers: Record<string, string> }>
      instructions: readonly string[]
    }
    expect(config.mcp.office?.type).toBe('remote')
    expect(config.mcp.office?.url).toContain('http://127.0.0.1:4321')
    expect(config.mcp.office?.headers['x-office-role']).toBe('developer')
    expect(config.mcp.office?.headers['x-office-session']).toBe('dev-1')
    // The session's prompt file is its instructions; the host wrote it.
    expect(config.instructions[0]).toContain('dev-1.md')
    expect([...files.keys()].some((path) => path.endsWith('dev-1.md'))).toBe(true)
  })

  it('gives an OpenCode adviser the Office config too (D108)', async () => {
    const { wiring, files } = setup()
    await wiring.start()

    const extras = wiring.launchExtrasFor(
      session({ id: 'ba-1', name: 'BA', officeRole: 'ba', agent: 'opencode', cwd: 'C:\\office\\workspace\\ba' })
    )

    expect(extras.claudeArgs).toBeUndefined()
    const config = extras.opencodeConfig as {
      mcp: Record<string, { type: string; headers: Record<string, string> }>
      instructions: readonly string[]
    }
    expect(config.mcp.office?.type).toBe('remote')
    expect(config.mcp.office?.headers['x-office-role']).toBe('ba')
    expect(config.mcp.office?.headers['x-office-session']).toBe('ba-1')
    expect([...files.keys()].some((path) => path.endsWith('ba-1.md'))).toBe(true)
  })

  it('gives an adviser --approve-mcps and its project files when it runs on Cursor (D108)', async () => {
    const { wiring } = setup()
    await wiring.start()

    const extras = wiring.launchExtrasFor(
      session({ id: 'a-2', name: 'SA', officeRole: 'sa', agent: 'cursor', cwd: 'C:\\office\\workspace\\sa' })
    )

    expect(extras.cursorArgs?.[0]).toBe('--approve-mcps')
    expect(extras.claudeArgs).toBeUndefined()
    expect(extras.opencodeConfig).toBeUndefined()
  })

  it('gives a Cursor developer --approve-mcps and writes its project files into its folder', async () => {
    const { wiring, files, dirs } = setup()
    await wiring.start()

    const extras = wiring.launchExtrasFor(
      session({ id: 'dev-1', name: 'Ada', officeRole: 'developer', agent: 'cursor', cwd: 'C:\\wt\\ada' })
    )

    expect(extras.cursorArgs?.[0]).toBe('--approve-mcps')
    expect(extras.claudeArgs).toBeUndefined()
    expect(extras.opencodeConfig).toBeUndefined()
    const mcp = files.get(join('C:\\wt\\ada', '.cursor', 'mcp.json')) ?? ''
    expect(mcp).toContain('"sessiondeck-office"')
    expect(mcp).toContain('"x-office-role": "developer"')
    expect(mcp).toContain('"x-office-session": "dev-1"')
    const rule = files.get(join('C:\\wt\\ada', '.cursor', 'rules', 'sessiondeck-office.mdc')) ?? ''
    expect(rule.startsWith('---\nalwaysApply: true\n---\n')).toBe(true)
    expect(dirs).toContain(join('C:\\wt\\ada', '.cursor', 'rules'))
    // A Cursor developer never gets Claude's per-session files.
    expect([...files.keys()].some((path) => path.endsWith('dev-1.json'))).toBe(false)
  })

  it('never gives a Cursor developer the Office (Claude) model or another agent model (D107)', async () => {
    const cursorDev = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer', agent: 'cursor', cwd: 'C:\\wt\\ada' })
    const { wiring, files } = setup({ sessions: [cursorDev] })
    files.set(CONFIG_PATH, settingsText({ model: 'opus', developer: { model: 'sonnet', extraInstructions: '', agent: 'claude' } }))
    await wiring.start()
    expect(wiring.launchExtrasFor(cursorDev).cursorArgs).toEqual(['--approve-mcps'])

    files.set(CONFIG_PATH, settingsText({ model: 'opus', developer: { model: 'gpt-5', extraInstructions: '', agent: 'cursor' } }))
    expect(wiring.launchExtrasFor(cursorDev).cursorArgs).toEqual(['--approve-mcps', '--model', 'gpt-5'])
  })

  it('keeps the Cursor files out of git through the repo exclude file', async () => {
    const { wiring, files } = setup({
      git: (_cwd, args) => (args.join(' ') === 'rev-parse --git-common-dir' ? '.git' : null)
    })
    await wiring.start()

    wiring.launchExtrasFor(session({ id: 'dev-1', name: 'Ada', officeRole: 'developer', agent: 'cursor', cwd: 'C:\\wt\\ada' }))

    expect(files.get(join('C:\\wt\\ada', '.git', 'info', 'exclude'))).toBe(
      '.cursor/mcp.json\n.cursor/rules/sessiondeck-office.mdc\n'
    )
  })

  it('reports a Cursor developer that starts without the Office tools', async () => {
    const { wiring, files, errors } = setup()
    files.set(join('C:\\wt\\ada', '.cursor', 'mcp.json'), '{ broken')
    await wiring.start()

    expect(
      wiring.launchExtrasFor(session({ id: 'dev-1', name: 'Ada', officeRole: 'developer', agent: 'cursor', cwd: 'C:\\wt\\ada' }))
    ).toEqual({})
    expect(errors.join('\n')).toMatch(/Ada started without the Office tools/)
    // The person's file is untouched.
    expect(files.get(join('C:\\wt\\ada', '.cursor', 'mcp.json'))).toBe('{ broken')
  })

  it('adds nothing before start (the host has no port yet)', async () => {
    const { wiring } = setup()
    expect(wiring.launchExtrasFor(session({ id: 'tl-2', name: 'Tech Lead', officeRole: 'techlead' }))).toEqual({
      claudeArgs: []
    })
  })

  it('starts an adviser with the Office model and the office repos as extra readable folders', async () => {
    const { wiring, files } = setup({ repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    files.set(CONFIG_PATH, settingsText({ model: 'sonnet', repoIds: ['r1'] }))
    await wiring.start()

    const extras = wiring.launchExtrasFor(session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' }))
    expect(extras.claudeArgs).toContain('--model')
    expect(extras.claudeArgs?.[extras.claudeArgs.indexOf('--model') + 1]).toBe('sonnet')
    expect(extras.claudeArgs).toContain('--add-dir')
    expect(extras.claudeArgs).toContain('C:\\src\\shop')
  })

  it('starts a developer with its own model and instructions, falling back to the Developer settings', async () => {
    const { wiring, files } = setup()
    files.set(
      CONFIG_PATH,
      settingsText({ model: 'sonnet', developer: { model: 'haiku', extraInstructions: 'Use the repo style.' } })
    )
    files.set(
      DEVELOPERS_PATH,
      JSON.stringify({
        version: 1,
        developers: { 'dev-1': { model: 'opus', extraInstructions: 'Write tests first.' } }
      })
    )
    await wiring.start()

    const own = wiring.launchExtrasFor(session({ id: 'dev-1', name: 'Ada', officeRole: 'developer' }))
    expect(own.claudeArgs?.[own.claudeArgs.indexOf('--model') + 1]).toBe('opus')
    const prompt = [...files.entries()].find(([path]) => path.endsWith('dev-1.md'))?.[1]
    expect(prompt).toContain('Write tests first.')
    expect(prompt).not.toContain('Use the repo style.')

    const shared = wiring.launchExtrasFor(session({ id: 'dev-2', name: 'Grace', officeRole: 'developer' }))
    expect(shared.claudeArgs?.[shared.claudeArgs.indexOf('--model') + 1]).toBe('haiku')
    const sharedPrompt = [...files.entries()].find(([path]) => path.endsWith('dev-2.md'))?.[1]
    expect(sharedPrompt).toContain('Use the repo style.')
    expect(shared.claudeArgs).not.toContain('--add-dir')
  })
})

describe('createOfficeWiring', () => {
  it('reports start failures through onError instead of throwing', async () => {
    const { errors } = setup()
    // A folder that cannot be created must not stop the app from opening.
    const failing = createOfficeWiring(
      {
        userDataDir: USER_DATA,
        store: { get: () => ({ sessions: [] }), subscribe: () => () => {} } as unknown as SessionStore,
        controller: { restartSession: async () => {}, sleepSession: () => {} } as unknown as Pick<
          SessionController,
          'createSession' | 'reopenSession' | 'wakeSession' | 'resumeInBackground' | 'restartSession' | 'sleepSession'
        >,
        getRuntime: () => undefined,
        runJarvisTool: async () => '',
        broadcast: () => {},
        notify: () => {},
        playSound: () => {},
        addRepo: async (folder) => ({ id: 'r', name: 'r', path: folder }),
        createWorktree: async () => ({ worktreeId: 'w', path: 'C:\\w' }),
        mergeWorktree: async () => ({ merged: true, message: 'Merged.' }),
        removeWorktree: () => {},
        closeSession: () => {},
        removeSession: () => {},
        runGh: async () => '[]',
        turnsOf: () => [],
        askJarvis: async () => {},
        onError: (where, error) => errors.push(`${where}: ${String(error)}`),
        appVersion: '1.0.0'
      },
      {
        ...({} as Partial<OfficeWiringIo>),
        mkdir: async () => {
          throw new Error('disk is read-only')
        }
      }
    )
    await expect(failing.start()).resolves.toBeUndefined()
    expect(errors.join('\n')).toMatch(/read-only/)
  })

  it('reads config.json on every snapshot so a Settings change applies at once', async () => {
    const { wiring, files } = setup()
    await wiring.start()
    files.set(CONFIG_PATH, JSON.stringify({ version: 1, hubRoot: 'D:\\hubs', questionHubPath: '', model: '' }))

    const first = await wiring.snapshot()
    expect(first.resolvedHubRoot).toBe('D:\\hubs')
    expect(first.resolvedQuestionHubPath).toBe(join(USER_DATA, 'office', 'questions.json'))

    files.set(
      CONFIG_PATH,
      JSON.stringify({ version: 1, hubRoot: '', questionHubPath: 'D:\\questions.json', model: 'sonnet' })
    )
    const second = await wiring.snapshot()
    expect(second.resolvedHubRoot).toBe(join(USER_DATA, 'office', 'hubs'))
    expect(second.resolvedQuestionHubPath).toBe('D:\\questions.json')
    expect(second.settings.model).toBe('sonnet')
  })

  it('snapshot lists every built-in adviser role even when none exist yet', async () => {
    const { wiring } = setup()
    await wiring.start()
    const snapshot = await wiring.snapshot()
    // D110: the PM is the first adviser (it routes every new task).
    expect(snapshot.advisors.map((advisor) => advisor.role)).toEqual(['pm', 'techlead', 'ba', 'sa', 'dba', 'tester'])
    expect(snapshot.advisors.every((advisor) => advisor.session === undefined)).toBe(true)
  })

  it('snapshot lists only the advisers the workflow keeps, with the custom role at the end', async () => {
    const { wiring, files } = setup()
    files.set(
      CONFIG_PATH,
      settingsText({
        customRoles: [
          { id: 'custom-qa', title: 'QA', summary: '', systemPrompt: '', hubFolder: 'qa', mayAsk: ['techlead'] }
        ],
        workflow: { intake: ['ba', 'sa', 'dba'], testBeforeDone: false, disabledRoles: ['sa'], routing: [], reviewer: '', approvePlan: false, reviewBeforeLand: false }
      })
    )
    await wiring.start()
    const snapshot = await wiring.snapshot()
    expect(snapshot.advisors.map((advisor) => advisor.role)).toEqual(['pm', 'techlead', 'ba', 'dba', 'tester', 'custom-qa'])
    expect(snapshot.advisors.at(-1)?.title).toBe('QA')
  })

  it('snapshot names the office repos and every available repo', async () => {
    const { wiring, files } = setup({ repos: [repo('r1', 'shop', 'C:\\src\\shop'), repo('r2', 'blog', 'C:\\src\\blog')] })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r2', 'gone'] }))
    await wiring.start()
    const snapshot = await wiring.snapshot()
    expect(snapshot.repos).toEqual([{ id: 'r2', name: 'blog', path: 'C:\\src\\blog' }])
    expect(snapshot.availableRepos.map((candidate) => candidate.id)).toEqual(['r1', 'r2'])
  })

  it('stops the MCP host', async () => {
    const { wiring, stopped } = setup()
    await wiring.start()
    await wiring.stop()
    expect(stopped()).toBe(1)
  })

  it("shows what a task's developer spent, from the timeline turns inside its lifetime", async () => {
    const developer = session({ id: 'dev-1', name: 'Ada', officeRole: 'developer' })
    const { wiring, files } = setup({
      sessions: [developer],
      turns: { 'dev-1': [turn('dev-1', 0, 9), turn('dev-1', 1_000, 0.5), turn('dev-1', 2_000, 0.25)] }
    })
    writeTasks(files, [storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', developerSession: 'dev-1' })])
    await wiring.start()

    const snapshot = await wiring.snapshot()

    // The turn before the task existed and the one after "now" are not its work.
    expect(snapshot.tasks[0]?.costUsd).toBe(0.5)
  })
})
