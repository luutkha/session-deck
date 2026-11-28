import { describe, expect, it } from 'vitest'
import type { OfficeAdvisorRole, OfficeRole } from '../../shared/officeTypes'
import { ADVISOR_ROLES } from '../../shared/officeTypes'
import type { OfficeDeveloperInfo, OfficeServiceDeps, OfficeSessionInfo, OfficeSessionsApi } from './officeContract'
import { createOfficeService } from './officeService'

const ADVISOR_CWD = 'C:\\office\\advisers'

const TITLES: Readonly<Record<OfficeRole, string>> = {
  ba: 'Business Analyst',
  sa: 'Solution Architect',
  techlead: 'Tech Lead',
  dba: 'Database Administrator',
  developer: 'Developer'
}

/** One createSession call, exactly as the service passed it to the session API. */
interface CreatedInput {
  readonly role: OfficeRole
  readonly name: string
  readonly cwd: string
  readonly worktreeId?: string
}

interface SetupOptions {
  readonly existing?: Partial<Record<OfficeAdvisorRole, OfficeSessionInfo>>
  readonly developers?: readonly OfficeDeveloperInfo[]
  readonly failHubFor?: Iterable<OfficeRole>
  readonly failCreateFor?: Iterable<OfficeRole>
  /** Holds every ensureHub call until releaseHub() runs, so a test can observe the in-flight state. */
  readonly holdHub?: boolean
}

function setup(options: SetupOptions = {}) {
  const advisors = new Map<OfficeAdvisorRole, OfficeSessionInfo>(
    Object.entries(options.existing ?? {}) as [OfficeAdvisorRole, OfficeSessionInfo][]
  )
  const created: CreatedInput[] = []
  const revived: string[] = []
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
      if ((ADVISOR_ROLES as readonly string[]).includes(input.role)) {
        advisors.set(input.role as OfficeAdvisorRole, info)
      }
      return info
    },
    revive: (id) => {
      revived.push(id)
    },
    developers: () => developers
  }

  const deps: OfficeServiceDeps = {
    getConfig: () => ({ hubRoot: '', questionHubPath: '', templates: {} }),
    template: (role) => ({
      role,
      title: TITLES[role],
      summary: '',
      singleton: role !== 'developer',
      systemPrompt: '',
      hubFolder: role,
      mayAsk: []
    }),
    ensureHub: async (role) => {
      hubs.push(role)
      await hubGate
      if (failHub.has(role)) throw new Error(`hub folder for ${role} is not writable`)
      return `C:\\office\\hubs\\${role}`
    },
    sessions,
    advisorCwd: () => ADVISOR_CWD,
    onError: (message) => {
      errors.push(message)
    }
  }

  return {
    service: createOfficeService(deps),
    created,
    revived,
    errors,
    hubs,
    developers,
    failCreate,
    releaseHub: () => releaseHub()
  }
}

describe('ensureAdvisor', () => {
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

    expect(h.created).toEqual([{ role: 'techlead', name: 'Tech Lead', cwd: ADVISOR_CWD }])
    expect(h.hubs).toEqual(['techlead'])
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
  it('starts techlead, ba, sa, dba in that order, one after another', async () => {
    const h = setup()

    const sessions = await h.service.ensureAllAdvisors()

    expect(h.hubs).toEqual(['techlead', 'ba', 'sa', 'dba'])
    expect(h.created.map((input) => input.role)).toEqual(['techlead', 'ba', 'sa', 'dba'])
    expect(sessions.map((session) => session.id)).toEqual(['techlead-1', 'ba-2', 'sa-3', 'dba-4'])
    expect(h.errors).toEqual([])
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
    expect(h.created).toEqual([{ role: 'developer', name: 'Ada', cwd: ADVISOR_CWD, worktreeId: 'wt-12' }])
    expect(h.hubs).toEqual(['developer'])
    expect(h.errors).toEqual([])
  })

  it('refuses a duplicate name case-insensitively, before any hub or session work', async () => {
    const h = setup({ developers: [{ sessionId: 'dev-1', name: 'Ada Lovelace', state: 'running' }] })

    await expect(h.service.createDeveloper({ name: ' ada lovelace ' })).rejects.toThrow(
      "A developer named 'ada lovelace' already exists."
    )

    expect(h.created).toEqual([])
    expect(h.hubs).toEqual([])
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
})

describe('advisorSessions', () => {
  it('lists every adviser role in ADVISOR_ROLES order with its session or undefined', () => {
    const techLead: OfficeSessionInfo = { id: 'tl-1', name: 'Tech Lead', state: 'running' }
    const h = setup({ existing: { techlead: techLead } })

    expect(h.service.advisorSessions()).toEqual([
      { role: 'ba', session: undefined },
      { role: 'sa', session: undefined },
      { role: 'techlead', session: techLead },
      { role: 'dba', session: undefined }
    ])
  })
})
