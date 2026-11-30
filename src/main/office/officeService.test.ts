import { describe, expect, it } from 'vitest'
import type { OfficeAdvisorRole, OfficeDeveloperAgent, OfficeRole } from '../../shared/officeTypes'
import type { OfficeDeveloperInfo, OfficeServiceDeps, OfficeSessionInfo, OfficeSessionsApi } from './officeContract'
import { createOfficeService } from './officeService'

const ADVISOR_CWD = 'C:\\office\\advisers'

const TITLES: Readonly<Record<OfficeRole, string>> = {
  pm: 'Project Manager',
  ba: 'Business Analyst',
  sa: 'Solution Architect',
  techlead: 'Tech Lead',
  dba: 'Database Administrator',
  tester: 'Tester',
  developer: 'Developer'
}

/** The advisers the default workflow starts, in start order (D102: the workflow decides, in these tests a fixed list). */
const DEFAULT_ADVISOR_ROLES: readonly OfficeAdvisorRole[] = ['techlead', 'ba', 'sa', 'dba']

/** One createSession call, exactly as the service passed it to the session API. */
interface CreatedInput {
  readonly role: OfficeRole
  readonly name: string
  readonly cwd: string
  readonly worktreeId?: string
  readonly agent?: OfficeDeveloperAgent
}

interface SetupOptions {
  readonly existing?: Partial<Record<OfficeAdvisorRole, OfficeSessionInfo>>
  readonly developers?: readonly OfficeDeveloperInfo[]
  readonly failHubFor?: Iterable<OfficeRole>
  readonly failCreateFor?: Iterable<OfficeRole>
  /** Holds every ensureHub call until releaseHub() runs, so a test can observe the in-flight state. */
  readonly holdHub?: boolean
  readonly advisorRoles?: readonly OfficeAdvisorRole[]
  /** worktree id -> folder, for the ids worktreePath resolves. */
  readonly worktrees?: Readonly<Record<string, string>>
  /** Makes createWorktree reject with this message. */
  readonly failWorktree?: string
  /** D108: the agent each role's template asks for (absent = Claude). */
  readonly agents?: Partial<Record<OfficeRole, OfficeDeveloperAgent>>
  /** D108: gives every adviser role its own folder under ADVISOR_CWD. */
  readonly perRoleCwd?: boolean
}

function setup(options: SetupOptions = {}) {
  const advisors = new Map<OfficeAdvisorRole, OfficeSessionInfo>(
    Object.entries(options.existing ?? {}) as [OfficeAdvisorRole, OfficeSessionInfo][]
  )
  const advisorRoles = options.advisorRoles ?? DEFAULT_ADVISOR_ROLES
  const worktrees = new Map<string, string>(Object.entries(options.worktrees ?? { 'wt-12': 'C:\\code\\wt-12' }))
  const created: CreatedInput[] = []
  const worktreeCalls: { readonly repoId: string; readonly name: string }[] = []
  const revived: string[] = []
  const removed: string[] = []
  const errors: string[] = []
  const hubs: OfficeRole[] = []
  const developers: OfficeDeveloperInfo[] = [...(options.developers ?? [])]
  const failHub = new Set<OfficeRole>(options.failHubFor ?? [])
  const failCreate = new Set<OfficeRole>(options.failCreateFor ?? [])
  let counter = 0
  let releaseHub = (): void => {}
  const hubGate = options.holdHub
    ? new Promise<void>((resolve) => {
        releaseHub = resolve
      })
    : Promise.resolve()

  const sessions: OfficeSessionsApi = {
    findAdvisor: (role) => advisors.get(role),
    createSession: (input) => {
      if (failCreate.has(input.role)) throw new Error(`launch of ${input.role} failed`)
      created.push(input)
      const info: OfficeSessionInfo = { id: `${input.role}-${++counter}`, name: input.name, state: 'running' }
      // Only advisers are found again by role; developers are listed through developers().
      if (advisorRoles.includes(input.role as OfficeAdvisorRole)) {
        advisors.set(input.role as OfficeAdvisorRole, info)
      }
      return info
    },
    revive: (id) => {
      revived.push(id)
    },
    remove: (id) => {
      removed.push(id)
      for (const [role, advisor] of advisors) {
        if (advisor.id === id) advisors.delete(role)
      }
    },
    developers: () => developers
  }

  const deps: OfficeServiceDeps = {
    getConfig: () => ({ hubRoot: '', questionHubPath: '', templates: {} }),
    template: (role) => ({
      role,
      title: TITLES[role] ?? role,
      summary: '',
      singleton: role !== 'developer',
      systemPrompt: '',
      hubFolder: role,
      mayAsk: [],
      agent: options.agents?.[role] ?? 'claude',
      model: ''
    }),
    ensureHub: async (role) => {
      hubs.push(role)
      await hubGate
      if (failHub.has(role)) throw new Error(`hub folder for ${role} is not writable`)
      return `C:\\office\\hubs\\${role}`
    },
    sessions,
    advisorCwd: (role) =>
      options.perRoleCwd === true && role !== undefined ? `${ADVISOR_CWD}\\${role}` : ADVISOR_CWD,
    advisorRoles: () => advisorRoles,
    createWorktree: async (repoId, name) => {
      if (options.failWorktree !== undefined) throw new Error(options.failWorktree)
      worktreeCalls.push({ repoId, name })
      const worktreeId = `wt-${worktreeCalls.length}`
      const path = `C:\\code\\${worktreeId}`
      worktrees.set(worktreeId, path)
      return { worktreeId, path }
    },
    worktreePath: (worktreeId) => worktrees.get(worktreeId),
    onError: (message) => {
      errors.push(message)
    }
  }

  return {
    service: createOfficeService(deps),
    created,
    worktreeCalls,
    revived,
    removed,
    errors,
    hubs,
    developers,
    worktrees,
    failCreate,
    releaseHub: () => releaseHub()
  }
}

describe('ensureAdvisor', () => {
  it('D118: refuses to create a bare Tester session', async () => {
    const h = setup({ advisorRoles: ['techlead', 'tester'] })
    await expect(h.service.ensureAdvisor('tester')).rejects.toThrow(/per ticket/)
    expect(h.created).toEqual([])
  })

  it('creates the adviser once and returns the existing one on the next call', async () => {
    const h = setup()

    const first = await h.service.ensureAdvisor('sa')
    const second = await h.service.ensureAdvisor('sa')

    expect(first).toEqual({ id: 'sa-1', name: 'Solution Architect', state: 'running' })
    expect(second).toEqual(first)
    expect(h.created).toHaveLength(1)
    expect(h.revived).toEqual([])
    expect(h.errors).toEqual([])
  })

  it('names the session after the template and starts it in the adviser folder', async () => {
    const h = setup()

    await h.service.ensureAdvisor('techlead')

    expect(h.created).toEqual([{ role: 'techlead', name: 'Tech Lead', cwd: ADVISOR_CWD, agent: 'claude' }])
    expect(h.hubs).toEqual(['techlead'])
  })

  it('refuses an adviser the workflow switched off, before any hub or session work', async () => {
    const h = setup({ advisorRoles: ['techlead', 'ba'] })

    await expect(h.service.ensureAdvisor('dba')).rejects.toThrow('The dba adviser is switched off in the workflow.')

    expect(h.created).toEqual([])
    expect(h.hubs).toEqual([])
  })

  it('starts a custom adviser role the workflow lists', async () => {
    const h = setup({ advisorRoles: ['techlead', 'custom-researcher'] })

    const info = await h.service.ensureAdvisor('custom-researcher')

    expect(info).toEqual({ id: 'custom-researcher-1', name: 'custom-researcher', state: 'running' })
    expect(h.created).toEqual([
      { role: 'custom-researcher', name: 'custom-researcher', cwd: ADVISOR_CWD, agent: 'claude' }
    ])
    expect(h.hubs).toEqual(['custom-researcher'])
  })

  it('creates ONE session for two concurrent calls of the same role', async () => {
    const h = setup({ holdHub: true })

    const first = h.service.ensureAdvisor('dba')
    const second = h.service.ensureAdvisor('dba')
    expect(h.created).toHaveLength(0)

    h.releaseHub()
    const [a, b] = await Promise.all([first, second])

    expect(a).toBe(b)
    expect(h.created).toHaveLength(1)
    expect(h.hubs).toEqual(['dba'])
  })

  it('revives a closed or sleeping adviser instead of creating another', async () => {
    for (const state of ['closed', 'sleeping']) {
      const existing: OfficeSessionInfo = { id: 'dba-7', name: 'Database Administrator', state }
      const h = setup({ existing: { dba: existing } })

      const info = await h.service.ensureAdvisor('dba')

      expect(info).toEqual(existing)
      expect(h.revived).toEqual(['dba-7'])
      expect(h.created).toEqual([])
      expect(h.hubs).toEqual([])
    }
  })

  it('leaves a running adviser alone', async () => {
    const existing: OfficeSessionInfo = { id: 'ba-3', name: 'Business Analyst', state: 'running' }
    const h = setup({ existing: { ba: existing } })

    const info = await h.service.ensureAdvisor('ba')

    expect(info).toEqual(existing)
    expect(h.revived).toEqual([])
    expect(h.created).toEqual([])
  })

  it('reuses an adviser already on the agent its template asks for', async () => {
    const existing: OfficeSessionInfo = { id: 'ba-3', name: 'Business Analyst', state: 'running', agent: 'opencode' }
    const h = setup({ existing: { ba: existing }, agents: { ba: 'opencode' } })

    const info = await h.service.ensureAdvisor('ba')

    expect(info).toEqual(existing)
    expect(h.removed).toEqual([])
    expect(h.created).toEqual([])
  })

  it('replaces an adviser whose agent changed with a new session on the wanted agent', async () => {
    const existing: OfficeSessionInfo = { id: 'ba-old', name: 'Business Analyst', state: 'running', agent: 'claude' }
    const h = setup({ existing: { ba: existing }, agents: { ba: 'opencode' }, perRoleCwd: true })

    const info = await h.service.ensureAdvisor('ba')

    expect(h.removed).toEqual(['ba-old'])
    expect(h.revived).toEqual([])
    expect(h.created).toEqual([
      { role: 'ba', name: 'Business Analyst', cwd: `${ADVISOR_CWD}\\ba`, agent: 'opencode' }
    ])
    expect(info.id).toBe('ba-1')
  })

  it('starts each adviser in its own role folder (D108)', async () => {
    const h = setup({ perRoleCwd: true })

    await h.service.ensureAllAdvisors()

    expect(h.created.map((input) => input.cwd)).toEqual(
      DEFAULT_ADVISOR_ROLES.map((role) => `${ADVISOR_CWD}\\${role}`)
    )
  })

  it('still creates the session when the hub fails, and reports the failure', async () => {
    const h = setup({ failHubFor: ['ba'] })

    const info = await h.service.ensureAdvisor('ba')

    expect(info).toEqual({ id: 'ba-1', name: 'Business Analyst', state: 'running' })
    expect(h.created).toHaveLength(1)
    expect(h.errors).toHaveLength(1)
    expect(h.errors[0]).toContain('ba')
    expect(h.errors[0]).toContain('not writable')
  })

  it('retries the role after a failed create instead of keeping the rejected promise', async () => {
    const h = setup()
    h.failCreate.add('sa')

    await expect(h.service.ensureAdvisor('sa')).rejects.toThrow('launch of sa failed')

    h.failCreate.delete('sa')
    const info = await h.service.ensureAdvisor('sa')
    expect(info.id).toBe('sa-1')
    expect(h.created).toHaveLength(1)
  })
})

describe('ensureAllAdvisors', () => {
  it('starts the workflow advisers in its order, one after another', async () => {
    const h = setup()

    const sessions = await h.service.ensureAllAdvisors()

    expect(h.hubs).toEqual(['techlead', 'ba', 'sa', 'dba'])
    expect(h.created.map((input) => input.role)).toEqual(['techlead', 'ba', 'sa', 'dba'])
    expect(sessions.map((session) => session.id)).toEqual(['techlead-1', 'ba-2', 'sa-3', 'dba-4'])
    expect(h.errors).toEqual([])
  })

  it('D118: Start team skips tester so no bare Tester session is created', async () => {
    const h = setup({ advisorRoles: ['techlead', 'ba', 'tester'] })

    const sessions = await h.service.ensureAllAdvisors()

    expect(h.created.map((input) => input.role)).toEqual(['techlead', 'ba'])
    expect(sessions.map((session) => session.id)).toEqual(['techlead-1', 'ba-2'])
    expect(h.errors).toEqual([])
  })

  it('follows a workflow with disabled built-ins and a custom adviser', async () => {
    const h = setup({ advisorRoles: ['techlead', 'sa', 'custom-ux'] })

    await h.service.ensureAllAdvisors()

    expect(h.created.map((input) => input.role)).toEqual(['techlead', 'sa', 'custom-ux'])
    expect(h.hubs).toEqual(['techlead', 'sa', 'custom-ux'])
  })

  it('continues after one role fails, names it, and returns the existing sessions', async () => {
    const existingBa: OfficeSessionInfo = { id: 'ba-old', name: 'Business Analyst', state: 'running' }
    const h = setup({ existing: { ba: existingBa }, failCreateFor: ['dba'] })

    const sessions = await h.service.ensureAllAdvisors()

    expect(h.created.map((input) => input.role)).toEqual(['techlead', 'sa'])
    expect(sessions.map((session) => session.id)).toEqual(['techlead-1', 'ba-old', 'sa-2'])
    expect(h.errors).toHaveLength(1)
    expect(h.errors[0]).toContain('dba')
  })
})

describe('createDeveloper', () => {
  it('creates a developer in the given worktree and hub', async () => {
    const h = setup()

    const info = await h.service.createDeveloper({ name: '  Ada  ', worktreeId: 'wt-12' })

    expect(info).toEqual({ id: 'developer-1', name: 'Ada', state: 'running' })
    expect(h.created).toEqual([{ role: 'developer', name: 'Ada', cwd: 'C:\\code\\wt-12', worktreeId: 'wt-12' }])
    expect(h.hubs).toEqual(['developer'])
    expect(h.errors).toEqual([])
  })

  it('refuses an unknown worktree before any hub or session work', async () => {
    const h = setup()

    await expect(h.service.createDeveloper({ name: 'Ada', worktreeId: 'wt-gone' })).rejects.toThrow(
      "Unknown worktree 'wt-gone'."
    )

    expect(h.created).toEqual([])
    expect(h.hubs).toEqual([])
  })

  it('gives a developer of a repo its own new worktree on a slug of its name', async () => {
    const h = setup()

    const info = await h.service.createDeveloper({ name: 'Ada Lovelace', repoId: 'repo-7' })

    expect(info).toEqual({ id: 'developer-1', name: 'Ada Lovelace', state: 'running' })
    expect(h.worktreeCalls).toEqual([{ repoId: 'repo-7', name: 'office-ada-lovelace' }])
    expect(h.created).toEqual([
      { role: 'developer', name: 'Ada Lovelace', cwd: 'C:\\code\\wt-1', worktreeId: 'wt-1' }
    ])
    expect(h.hubs).toEqual(['developer'])
    expect(h.errors).toEqual([])
  })

  it('keeps the slug short, lowercase and readable', async () => {
    const h = setup()

    await h.service.createDeveloper({ name: 'Ünïcode AND  Spaces!!!', repoId: 'r' })
    await h.service.createDeveloper({ name: '#$%', repoId: 'r' })

    const names = h.worktreeCalls.map((call) => call.name)
    expect(names[0]).toBe('office-n-code-and-spaces')
    expect(names[1]).toBe('office-developer')
    expect(names.every((name) => name.length <= 47)).toBe(true)
  })

  it('reports a worktree that could not be created and does no hub work', async () => {
    const h = setup({ failWorktree: 'git is not installed' })

    await expect(h.service.createDeveloper({ name: 'Ada', repoId: 'repo-7' })).rejects.toThrow(
      'Could not create a worktree for Ada: git is not installed'
    )

    expect(h.created).toEqual([])
    expect(h.hubs).toEqual([])
  })

  it('prefers an existing worktree over the repo', async () => {
    const h = setup()

    await h.service.createDeveloper({ name: 'Ada', worktreeId: 'wt-12', repoId: 'repo-7' })

    expect(h.worktreeCalls).toEqual([])
    expect(h.created[0].worktreeId).toBe('wt-12')
  })

  it('refuses a duplicate name case-insensitively, before any hub or session work', async () => {
    const h = setup({ developers: [{ sessionId: 'dev-1', name: 'Ada Lovelace', state: 'running' }] })

    await expect(h.service.createDeveloper({ name: ' ada lovelace ' })).rejects.toThrow(
      "A developer named 'ada lovelace' already exists."
    )

    expect(h.created).toEqual([])
    expect(h.hubs).toEqual([])
    expect(h.worktreeCalls).toEqual([])
  })

  it('refuses an empty or over-long name', async () => {
    const h = setup()

    await expect(h.service.createDeveloper({ name: '   ' })).rejects.toThrow('required')
    await expect(h.service.createDeveloper({ name: 'x'.repeat(61) })).rejects.toThrow('60')

    expect(h.created).toEqual([])
    expect(h.hubs).toEqual([])
  })

  it('accepts a 60-character name and defaults the cwd to the adviser folder', async () => {
    const h = setup()
    const longest = 'a'.repeat(60)

    await h.service.createDeveloper({ name: longest })
    await h.service.createDeveloper({ name: 'Grace', cwd: 'C:\\code\\wt-9' })

    expect(h.created[0]).toEqual({ role: 'developer', name: longest, cwd: ADVISOR_CWD })
    expect(h.created[1].cwd).toBe('C:\\code\\wt-9')
  })

  it('passes the chosen agent and passes nothing when it is absent', async () => {
    const h = setup()

    await h.service.createDeveloper({ name: 'Ada', agent: 'opencode' })
    await h.service.createDeveloper({ name: 'Grace' })

    expect(h.created[0].agent).toBe('opencode')
    expect('agent' in h.created[1]).toBe(false)
  })
})

describe('advisorSessions', () => {
  it('lists the workflow adviser roles with their session or undefined', () => {
    const techLead: OfficeSessionInfo = { id: 'tl-1', name: 'Tech Lead', state: 'running' }
    const h = setup({
      advisorRoles: ['techlead', 'ba', 'custom-ux'],
      existing: { techlead: techLead }
    })

    expect(h.service.advisorSessions()).toEqual([
      { role: 'techlead', session: techLead },
      { role: 'ba', session: undefined },
      { role: 'custom-ux', session: undefined }
    ])
  })
})
