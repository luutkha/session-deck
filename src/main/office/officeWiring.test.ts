import { describe, expect, it } from 'vitest'
import { join, resolve, sep } from 'node:path'
import type { RuntimeState, Session } from '../../shared/types'
import type { SessionStore } from '../store/SessionStore'
import type { SessionController } from '../app/sessionController'
import type { OfficeWiringDeps, OfficeWiringIo } from './officeWiring'
import { createOfficeWiring, findDeveloper } from './officeWiring'

const USER_DATA = 'C:\\data'

function session(partial: Partial<Session> & Pick<Session, 'id' | 'name'>): Session {
  return {
    cwd: 'C:\\work',
    groupId: null,
    statusId: null,
    order: 0,
    createdAt: 1,
    claudeArgs: [],
    ...partial
  }
}

interface SetupOptions {
  readonly sessions?: readonly Session[]
  /** When set, the Tech Lead's send_prompt rejects with this message: the Office could not reach it. */
  readonly failSendPrompt?: string
  /** When set, send_prompt "succeeds" with this result text (Jarvis reports a trust question as text, not an error). */
  readonly sendPromptResult?: string
}

function setup(options: SetupOptions = {}) {
  const files = new Map<string, string>()
  const dirs: string[] = []
  const errors: string[] = []
  const created: { readonly cwd: string; readonly name: string; readonly agent?: string; readonly officeRole?: string }[] = []
  const toolCalls: { readonly name: string; readonly args: Readonly<Record<string, unknown>> }[] = []
  const listeners: (() => void)[] = []
  let sessions: readonly Session[] = options.sessions ?? []
  let stopped = 0

  const io: Partial<OfficeWiringIo> = {
    readFile: async (path) => files.get(path) ?? null,
    readFileSync: (path) => files.get(path) ?? null,
    writeFile: async (path, text) => {
      files.set(path, text)
    },
    readdir: async () => [],
    mkdir: async (path) => {
      dirs.push(path)
    },
    writeFileSync: (path, data) => {
      files.set(path, data)
    },
    mkdirSync: (path) => {
      dirs.push(path)
    },
    join,
    resolve,
    sep,
    newToken: () => 'token-1',
    newId: () => 'generated-id',
    now: () => 1_000,
    // No timer ever fires: the snapshot throttle is not what these tests exercise.
    setTimeout: () => 0 as unknown as ReturnType<typeof setTimeout>,
    clearTimeout: () => {},
    startServer: async () => ({
      port: 4321,
      stop: async () => {
        stopped += 1
      }
    })
  }

  const store = {
    get: () => ({ sessions }),
    subscribe: (listener: () => void) => {
      listeners.push(listener)
      return () => {
        listeners.splice(listeners.indexOf(listener), 1)
      }
    }
  } as unknown as SessionStore

  const controller = {
    createSession: (input: { readonly cwd: string; readonly name: string; readonly agent?: string; readonly officeRole?: string }) => {
      created.push(input)
      const made = session({ id: 'created-1', name: input.name, cwd: input.cwd, ...(input.officeRole !== undefined ? { officeRole: input.officeRole as Session['officeRole'] } : {}) })
      sessions = [...sessions, made]
      return made
    },
    reopenSession: () => {},
    wakeSession: () => true,
    resumeInBackground: () => true
  } as unknown as Pick<SessionController, 'createSession' | 'reopenSession' | 'wakeSession' | 'resumeInBackground'>

  const deps: OfficeWiringDeps = {
    userDataDir: USER_DATA,
    store,
    controller,
    getRuntime: (_id: string): RuntimeState | undefined => undefined,
    runJarvisTool: async (name, args) => {
      toolCalls.push({ name, args })
      if (name === 'send_prompt' && options.failSendPrompt !== undefined) throw new Error(options.failSendPrompt)
      if (name === 'send_prompt' && options.sendPromptResult !== undefined) return options.sendPromptResult
      return 'the answer'
    },
    broadcast: () => {},
    notify: () => {},
    onError: (where, error) => {
      errors.push(`${where}: ${String(error)}`)
    },
    appVersion: '1.0.0'
  }

  return {
    wiring: createOfficeWiring(deps, io),
    files,
    dirs,
    errors,
    created,
    toolCalls,
    stopped: () => stopped,
    setSessions: (next: readonly Session[]) => {
      sessions = next
    }
  }
}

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

  it('adds nothing for an OpenCode session that carries an Office role', async () => {
    const { wiring } = setup()
    await wiring.start()
    expect(wiring.launchExtrasFor(session({ id: 'dev-1', name: 'Dev', officeRole: 'developer', agent: 'opencode' }))).toEqual({})
  })

  it('adds nothing before start (the host has no port yet)', async () => {
    const { wiring } = setup()
    expect(wiring.launchExtrasFor(session({ id: 'tl-2', name: 'Tech Lead', officeRole: 'techlead' }))).toEqual({
      claudeArgs: []
    })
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
        controller: {} as unknown as Pick<SessionController, 'createSession' | 'reopenSession' | 'wakeSession' | 'resumeInBackground'>,
        getRuntime: () => undefined,
        runJarvisTool: async () => '',
        broadcast: () => {},
        notify: () => {},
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
    const config = join(USER_DATA, 'office', 'config.json')
    files.set(config, JSON.stringify({ version: 1, hubRoot: 'D:\\hubs', questionHubPath: '', model: '' }))

    const first = await wiring.snapshot()
    expect(first.resolvedHubRoot).toBe('D:\\hubs')
    expect(first.resolvedQuestionHubPath).toBe(join(USER_DATA, 'office', 'questions.json'))

    files.set(config, JSON.stringify({ version: 1, hubRoot: '', questionHubPath: 'D:\\questions.json', model: 'sonnet' }))
    const second = await wiring.snapshot()
    expect(second.resolvedHubRoot).toBe(join(USER_DATA, 'office', 'hubs'))
    expect(second.resolvedQuestionHubPath).toBe('D:\\questions.json')
    expect(second.settings.model).toBe('sonnet')
  })

  it('snapshot lists the four adviser roles even when none exist yet', async () => {
    const { wiring } = setup()
    await wiring.start()
    const snapshot = await wiring.snapshot()
    expect(snapshot.advisors.map((advisor) => advisor.role)).toEqual(['techlead', 'ba', 'sa', 'dba'])
    expect(snapshot.advisors.every((advisor) => advisor.session === undefined)).toBe(true)
  })

  it('stops the MCP host', async () => {
    const { wiring, stopped } = setup()
    await wiring.start()
    await wiring.stop()
    expect(stopped()).toBe(1)
  })
})

describe('createOfficeWiring submitTask', () => {
  const TASKS_PATH = join(USER_DATA, 'office', 'tasks.json')

  interface StoredTask {
    readonly id: string
    readonly title: string
    readonly description: string
    readonly status: string
    readonly notes: readonly string[]
  }

  function storedTasks(files: ReadonlyMap<string, string>): StoredTask[] {
    const text = files.get(TASKS_PATH)
    return text === undefined ? [] : (JSON.parse(text) as { tasks: StoredTask[] }).tasks
  }

  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })

  it('stores the task in planning and sends the prompt to the Tech Lead', async () => {
    const { wiring, files, toolCalls } = setup({ sessions: [techLead] })
    await wiring.start()

    const snapshot = await wiring.submitTask({ title: 'Add dark mode', description: 'Follow the operating system theme.' })

    const [task] = storedTasks(files)
    expect(task?.title).toBe('Add dark mode')
    expect(task?.status).toBe('planning')
    expect(task?.notes).toContain('Sent to the Tech Lead')
    expect(snapshot.tasks.map((view) => view.id)).toContain(task?.id)

    const sent = toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sent).toHaveLength(1)
    expect(sent[0]?.args.session).toBe('tl-1')
    expect(sent[0]?.args.when).toBe('auto')
    expect(String(sent[0]?.args.text)).toContain('Add dark mode')
  })

  it('notes the failure and throws when the Tech Lead cannot be reached', async () => {
    const { wiring, files } = setup({ sessions: [techLead], failSendPrompt: 'session is closed' })
    await wiring.start()

    await expect(wiring.submitTask({ title: 'Add dark mode', description: 'Follow the system theme.' })).rejects.toThrow(
      /Could not send the task/
    )

    const [task] = storedTasks(files)
    // The task stays planning: the Tech Lead never saw it, so it must not look delivered.
    expect(task?.status).toBe('planning')
    expect(task?.notes.some((note) => note === 'Could not reach the Tech Lead: session is closed')).toBe(true)
  })

  it('treats a folder-trust refusal returned as text as a failed send', async () => {
    const refusal =
      '"Tech Lead" is asking whether to trust its folder. Nothing was typed. Ask the user, then answer with press_keys (Enter = the highlighted option), and send the prompt again.'
    const { wiring, files } = setup({ sessions: [techLead], sendPromptResult: refusal })
    await wiring.start()

    await expect(wiring.submitTask({ title: 'Add dark mode', description: 'Follow the system theme.' })).rejects.toThrow(
      /Could not send the task/
    )

    const [task] = storedTasks(files)
    expect(task?.status).toBe('planning')
    expect(
      task?.notes.some(
        (note) => note.startsWith('Could not reach the Tech Lead: ') && note.includes('asking whether to trust its folder')
      )
    ).toBe(true)
  })
})
