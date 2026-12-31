// The fixtures the Jarvis tool suites share (D53): a fake store, controller, queue and window, so every
// tool file's tests start from the same session and runtime. Not a test file: the suites import it.
import { vi } from 'vitest'
import { tmpdir } from 'node:os'
import type { AppSettings, AwaySummary, JarvisUiAction, NoteLink, QueuedPrompt, RuntimeState, Session, StoreData, TimelineTurn, UiMode, UsageState, WorktreeChanges } from '../../../shared/types'
import { DEFAULT_APP_SETTINGS } from '../../../shared/types'
import type { McpTool } from '../mcpProtocol'
import { createScheduleService } from '../scheduleService'
import type { JarvisToolDeps } from './deps'
import type { JarvisToolContext } from './context'
import { createJarvisToolkit } from './toolkit'

export const session = (id: string, name: string, extra: Partial<Session> = {}): Session => ({
  id, name, cwd: 'C:/p', groupId: null, statusId: null, order: 0, createdAt: 0, claudeArgs: [], ...extra
})
export const running = (id: string, extra: Partial<RuntimeState> = {}): RuntimeState => ({ sessionId: id, run: 'running', exitCode: null, attention: null, ...extra })

export const TRUST_MENU = 'Do you trust the files in this folder?\r\n  Yes, I trust this folder\r\n  No, exit\r\n'

export function setup(sessions: Session[], runtime: RuntimeState[] = [], options: { confirm?: boolean } = {}, group?: (ctx: JarvisToolContext) => McpTool[]) {
  let data: StoreData = {
    sessions,
    groups: [{ id: 'g1', name: 'Backend', collapsed: false }],
    groupOrder: ['g1'],
    statuses: [{ id: 'st1', name: 'Review', color: '#fff' }],
    repos: [{ id: 'r1', name: 'shop', path: 'C:/src/shop', createdAt: 0, collapsed: false }],
    worktrees: [{ id: 'w1', repoId: 'r1', name: 'checkout', branch: 'checkout', path: 'C:/wt/checkout', baseBranch: 'main', baseCommit: '0'.repeat(40), createdAt: 0, collapsed: false }],
    presets: [{ id: 'p1', name: 'api', cwd: tmpdir(), agent: 'claude', claudeArgs: ['--remote-control'], groupId: 'g1', statusId: null }]
  } as unknown as StoreData
  const states = new Map(runtime.map((r) => [r.sessionId, r]))
  let clock = 100_000
  const writes: Array<[string, string]> = []
  const raw = new Map<string, string>()
  const turns = new Map<string, TimelineTurn[]>()
  const startTimes = new Map<string, number>()
  const answers = new Map<string, string>()
  const conversations = new Map<string, readonly { readonly role: 'user' | 'assistant'; readonly text: string; readonly at: number | null }[]>()
  let usageState: UsageState = { account: null, sessions: [] }
  let away: AwaySummary | null = null
  let settings: AppSettings = DEFAULT_APP_SETTINGS
  let codePoppedOut = false
  const uiCalls: Array<{ mode: UiMode | undefined; action: JarvisUiAction }> = []
  const scheduleService = createScheduleService({
    readFile: async () => '',
    writeFile: async () => undefined,
    now: () => clock,
    newId: () => 'sch1',
    deliver: async () => undefined,
    onChange: () => undefined,
    setInterval: () => 0 as unknown as ReturnType<typeof setInterval>,
    clearInterval: () => undefined,
    onError: () => undefined
  })
  const setSession = (id: string, patch: Partial<Session>): void => {
    data = { ...data, sessions: data.sessions.map((s) => (s.id === id ? { ...s, ...patch } : s)) }
  }
  const controller = {
    createSession: vi.fn((input) => {
      const created = session('new', input.name ?? 'folder', { cwd: input.cwd, agent: input.agent, groupId: input.groupId ?? null, claudeArgs: input.claudeArgs ?? [] })
      data = { ...data, sessions: [...data.sessions, created] }
      states.set('new', running('new'))
      startTimes.set('new', clock)
      return created
    }),
    forkSession: vi.fn((id: string): Session | Promise<Session> => session('fork', `${id} (fork)`)),
    moveToOps: vi.fn((id: string, cwd: string, groupId: string | null): Session => {
      setSession(id, { worktreeId: undefined, cwd, groupId })
      return data.sessions.find((x) => x.id === id) as Session
    }),
    moveToWorktree: vi.fn((id: string, worktreeId: string): Session => {
      setSession(id, { worktreeId })
      return data.sessions.find((x) => x.id === id) as Session
    }),
    removeSession: vi.fn(),
    removeWorktree: vi.fn(),
    closeSession: vi.fn(),
    reopenSession: vi.fn((id: string) => {
      setSession(id, { closedAt: undefined })
      states.set(id, running(id))
      startTimes.set(id, clock)
    }),
    restartSession: vi.fn(async () => undefined),
    sleepSession: vi.fn(),
    setOpencodeModel: vi.fn((_id: string, _model: string | undefined): 'restarted' | 'next-start' | 'restart-failed' => 'restarted'),
    wakeSession: vi.fn((id: string) => {
      states.set(id, running(id))
      startTimes.set(id, clock)
      return true
    }),
    resumeInBackground: vi.fn(() => true),
    writeToPty: vi.fn((id: string, text: string) => {
      writes.push([id, text])
      if (text === '\r') states.set(id, { ...(states.get(id) ?? running(id)), activity: 'working' })
    })
  }
  const store = {
    renameSession: vi.fn(),
    setSessionStatus: vi.fn(),
    moveSession: vi.fn(),
    setSessionNotes: vi.fn(),
    setSessionNextStep: vi.fn((id: string, nextStep: string): void => {
      const value = nextStep.replace(/\s+/g, ' ').trim()
      if (value.length > 300) throw new Error('Next step too long')
      setSession(id, { nextStep: value === '' ? undefined : value })
    }),
    setSessionNoteLinks: vi.fn((id: string, links: readonly NoteLink[]): void => {
      setSession(id, { noteLinks: links.length > 0 ? [...links] : undefined })
    }),
    setSessionTags: vi.fn((id: string, tags: readonly string[]) => setSession(id, { tags: tags.length > 0 ? [...tags] : undefined })),
    setKeepAwake: vi.fn(),
    setKeepCache: vi.fn(),
    createGroup: vi.fn((name: string) => ({ id: 'g2', name })),
    removeGroup: vi.fn(),
    setSessionQueue: vi.fn((id: string, items: readonly QueuedPrompt[]) => setSession(id, { queue: items }))
  }
  const deps: JarvisToolDeps = {
    getData: () => data,
    getRuntime: (id) => states.get(id),
    controller,
    store,
    queueChanged: vi.fn(),
    screenText: async (id) => `screen of ${id}`,
    rawOutput: (id) => raw.get(id) ?? '',
    timeline: (id) => turns.get(id) ?? [],
    search: async () => ({ hits: [], truncated: false, searchedSessions: 0 }),
    lastAnswer: async (s) => answers.get(s.id) ?? null,
    conversation: async (s) => conversations.get(s.id) ?? null,
    usage: () => usageState,
    allTurns: () => [...turns.values()].flat(),
    lastAway: () => away,
    schedules: scheduleService,
    code: {
      addRepo: vi.fn(async (folder: string) => {
        const repo = { id: 'r2', name: 'added', path: folder, createdAt: 0, collapsed: false }
        data = { ...data, repos: [...(data.repos ?? []), repo] }
        return repo
      }),
      createWorktree: vi.fn(async (input: { repoId: string; name: string; baseBranch: string; agent: string }) => {
        const worktree = { id: 'w2', repoId: input.repoId, name: input.name, branch: 'login-fix', path: 'C:/wt/login-fix', baseBranch: input.baseBranch, baseCommit: '0'.repeat(40), createdAt: 0, collapsed: false }
        const created = session('ws', input.name, { cwd: worktree.path, worktreeId: 'w2', agent: input.agent as Session['agent'] })
        data = { ...data, worktrees: [...(data.worktrees ?? []), worktree], sessions: [...data.sessions, created] }
        states.set('ws', running('ws'))
        startTimes.set('ws', clock)
        return { worktree, session: created }
      }),
      branches: vi.fn(async () => ({ current: 'main', branches: ['dev', 'main'] })),
      changes: vi.fn(async (worktreeId: string): Promise<WorktreeChanges> => ({
        worktreeId,
        files: [
          { path: 'src/a.ts', kind: 'modified', additions: 10, deletions: 2, uncommitted: true },
          { path: 'src/new.ts', oldPath: 'src/old.ts', kind: 'renamed', additions: 0, deletions: 0 },
          { path: 'logo.png', kind: 'added', additions: null, deletions: null }
        ],
        truncated: false, additions: 10, deletions: 2, computedAt: 0
      })),
      removeWorktree: vi.fn(),
      git: {
        branchStatus: vi.fn(async (worktreeId: string) => ({ worktreeId, branch: 'checkout', baseBranch: 'main', remote: 'origin', upstream: null, ahead: 2, behind: 0, uncommitted: 1, repoFolder: false, compareUrl: 'https://github.com/acme/shop/compare/main...checkout?expand=1', ghReady: false })),
        commit: vi.fn(async (input: { paths: readonly string[]; message: string }) => ({ sha: 'abcdef1234567890abcdef1234567890abcdef12', subject: input.message.split(/\r?\n/)[0], files: input.paths.length })),
        push: vi.fn(async () => ({ remote: 'origin', branch: 'checkout' })),
        pull: vi.fn(async () => ({ remote: 'origin', branch: 'checkout', updated: true })),
        createPr: vi.fn(async () => ({ url: 'https://github.com/acme/shop/compare/main...checkout?expand=1', created: false })),
        merge: vi.fn(async () => ({ merged: true, message: 'Merged checkout into main.' })),
        removalInfo: vi.fn(async (worktreeId: string) => ({ worktreeId, repoFolder: false, branch: 'checkout', baseBranch: 'main', path: 'C:/wt/checkout', uncommitted: 0, branchMerged: false, folderExists: true })),
        remove: vi.fn(async () => ({ folderDeleted: true, branchDeleted: false, note: 'The branch checkout has commits main does not have, so it was kept.' }))
      }
    },
    openSession: vi.fn(),
    confirm: vi.fn(async () => options.confirm ?? false),
    startedAt: (id) => startTimes.get(id) ?? 0,
    lastOutputAt: () => 0,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms
    },
    newId: () => 'q1',
    log: vi.fn(),
    app: {
      getSettings: vi.fn(() => settings),
      updateSettings: vi.fn((patch: unknown) => {
        const p = patch as Record<string, Record<string, unknown>>
        const next = { ...settings } as unknown as Record<string, Record<string, unknown>>
        for (const [section, fields] of Object.entries(p)) {
          if (next[section] === undefined) throw new Error(`Invalid settings: unknown section "${section}"`)
          next[section] = { ...next[section], ...fields }
        }
        settings = next as unknown as AppSettings
        return settings
      }),
      setChecklist: vi.fn((id: string, items: unknown) => setSession(id, { checklist: items as Session['checklist'] })),
      sendQueuedNow: vi.fn(),
      renameGroup: vi.fn(),
      setGroupCollapsed: vi.fn(),
      reorderGroups: vi.fn(),
      upsertStatus: vi.fn(),
      removeStatus: vi.fn(),
      reorderStatuses: vi.fn(),
      savePreset: vi.fn(),
      removePreset: vi.fn(),
      clearAttention: vi.fn(),
      markUnread: vi.fn(),
      refreshUsage: vi.fn(async () => ({ ok: true as const })),
      autopilot: {
        state: vi.fn(async () => ({ sleptForQuota: ['a'], stoppedAtLimit: [], resetsAt: null })),
        sleepIdle: vi.fn(async () => ['a']),
        wake: vi.fn(async () => ['a'])
      },
      removeRepo: vi.fn(),
      fileDiff: vi.fn(async (worktreeId: string, path: string) => ({ worktreeId, path, diff: '@@ -1 +1 @@\n-old\n+new\n', binary: false, truncated: false })),
      workers: vi.fn(() => [{ id: 'wk1', name: 'tests runner', model: 'm', status: 'running' as const, statusDetail: '', startedAt: 0, finishedAt: null, costUsd: 0.5, tokens: 1, dir: 'C:/p', ownerSessionIds: ['a'], lines: [] }]),
      windowState: vi.fn(() => ({ codePoppedOut })),
      popOutCode: vi.fn(),
      dockCode: vi.fn()
    },
    control: {
      setRepoCollapsed: vi.fn(),
      setWorktreeCollapsed: vi.fn(),
      openLink: vi.fn(async (_id: string, link: string) => (link.includes('missing') ? { ok: false, error: 'Not found' } : link.endsWith('.bat') ? { ok: true, kind: 'file' as const, revealed: true } : { ok: true, kind: 'url' as const })),
      pathKind: vi.fn(async (p: string) => (p.includes('missing') ? null : p.endsWith('dir') ? 'folder' as const : 'file' as const)),
      copyImage: vi.fn(() => true),
      loginItem: { get: vi.fn(() => ({ supported: true, openAtLogin: false })), set: vi.fn((on: boolean) => ({ supported: true, openAtLogin: on })) },
      showWindow: vi.fn(),
      hideWindow: vi.fn(),
      quit: vi.fn()
    },
    system: {
      systemInfo: vi.fn(() => ({ platform: 'win32', osRelease: '10.0', arch: 'x64', cpuModel: 'Test CPU', cpuCores: 8, totalMemoryMB: 16384, freeMemoryMB: 8192, displays: [{ widthPx: 1920, heightPx: 1080, scaleFactor: 1 }] })),
      getGpu: vi.fn(async () => ({ mode: 'hardware' as const, renderer: 'Test GPU', accelerationDisabled: false, webgl: 'enabled', pref: 'auto' as const })),
      setGpuPref: vi.fn()
    },
    ui: vi.fn(async (mode: UiMode | undefined, action: JarvisUiAction) => {
      uiCalls.push({ mode, action })
      return `ui ${action.kind}`
    })
  }
  const { toolkit, ctx } = createJarvisToolkit(deps)
  // A test file may hand in its own group: its tools are looked up there first, the whole toolkit after that.
  const own = group?.(ctx) ?? []
  const call = (name: string, args: Record<string, unknown> = {}): Promise<string> => {
    const tool = own.find((t) => t.name === name) ?? toolkit.find((t) => t.name === name)
    if (tool === undefined) throw new Error(`no tool ${name}`)
    return tool.run(args)
  }
  return {
    call, controller, store, deps, code: deps.code as unknown as Record<string, ReturnType<typeof vi.fn>> & { git: Record<string, ReturnType<typeof vi.fn>> }, writes, raw, states, turns, startTimes, answers, conversations, data: () => data,
    setUsage: (u: UsageState) => { usageState = u },
    setAway: (a: AwaySummary | null) => { away = a },
    app: deps.app as unknown as Record<string, ReturnType<typeof vi.fn>> & { autopilot: Record<string, ReturnType<typeof vi.fn>> },
    control: deps.control as unknown as Record<string, ReturnType<typeof vi.fn>> & { loginItem: Record<string, ReturnType<typeof vi.fn>> },
    uiCalls,
    settings: () => settings,
    setCodePoppedOut: (v: boolean) => { codePoppedOut = v }
  }
}

/** The same setup, but the tests call one group of tools (the module under test) first. */
export function setupWith(group: (ctx: JarvisToolContext) => McpTool[]): (sessions: Session[], runtime?: RuntimeState[], options?: { confirm?: boolean }) => ReturnType<typeof setup> {
  return (sessions, runtime = [], options = {}) => setup(sessions, runtime, options, group)
}
