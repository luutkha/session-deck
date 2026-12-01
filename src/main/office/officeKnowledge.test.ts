// Office mode (D103): unit tests for the knowledge file, the build store and the instructions Jarvis follows.
import { describe, expect, it } from 'vitest'
import type { OfficeKnowledgeEntry } from '../../shared/officeTypes'
import {
  KNOWLEDGE_FOLDER_MAX,
  KNOWLEDGE_SUMMARY_MAX,
  ROLE_FOCUS,
  buildKnowledgeInstruction,
  createKnowledgeStore,
  parseKnowledge,
  serializeKnowledge,
  type KnowledgeTarget
} from './officeKnowledge'

const FILE = 'C:\\data\\office\\knowledge.json'

function entry(overrides: Partial<OfficeKnowledgeEntry> = {}): OfficeKnowledgeEntry {
  return { folder: 'C:\\work\\app', status: 'ready', startedAt: 100, ...overrides }
}

function store(initial: Record<string, string> = {}, options: { failRead?: boolean; backup?: string | null } = {}) {
  const files = new Map<string, string>(Object.entries(initial))
  let clock = 1000
  let failRead = options.failRead ?? false
  const errors: string[] = []
  const changes: (readonly OfficeKnowledgeEntry[])[] = []
  const writes: string[] = []
  const mkdirs: string[] = []
  const backups: string[] = []

  const svc = createKnowledgeStore({
    getPath: () => FILE,
    readFile: async (filePath) => {
      if (failRead) throw new Error('EACCES: permission denied')
      return files.get(filePath) ?? null
    },
    writeFile: async (filePath, data) => {
      writes.push(filePath)
      files.set(filePath, data)
    },
    mkdirFor: async (filePath) => {
      mkdirs.push(filePath)
    },
    now: () => clock,
    onError: (message) => {
      errors.push(message)
    },
    onChange: (entries) => {
      changes.push(entries)
    },
    backup: async (filePath) => {
      backups.push(filePath)
      return options.backup === undefined ? `${filePath}.broken-20261129-130509.json` : options.backup
    }
  })

  return {
    svc,
    files,
    errors,
    changes,
    writes,
    mkdirs,
    backups,
    setFailRead: (next: boolean) => {
      failRead = next
    },
    setClock: (next: number) => {
      clock = next
    }
  }
}

function targets(): readonly KnowledgeTarget[] {
  return [
    { role: 'ba', title: 'Business Analyst', summary: 'Requirements.', hubPath: 'C:\\hubs\\ba' },
    { role: 'dba', title: 'Database Administrator', summary: 'Data.', hubPath: 'C:\\hubs\\dba' },
    {
      role: 'custom-ux',
      title: 'UX Expert',
      summary: 'Designs the screens and the flows.',
      hubPath: 'C:\\hubs\\custom-ux'
    }
  ]
}

describe('parseKnowledge and serializeKnowledge', () => {
  it('round-trips entries and keeps every field', () => {
    const entries = [
      entry(),
      entry({ folder: 'C:\\work\\other', status: 'building', startedAt: 50, summary: undefined })
    ]
    const text = serializeKnowledge(entries)
    expect(text.endsWith('\n')).toBe(true)
    expect(parseKnowledge(JSON.parse(text))).toEqual(entries)
  })

  it('reads an empty or unrelated file as no entries', () => {
    expect(parseKnowledge(null)).toEqual([])
    expect(parseKnowledge({})).toEqual([])
    expect(parseKnowledge({ version: 2, entries: [entry()] })).toEqual([])
    expect(parseKnowledge({ version: 1, entries: 'nope' })).toEqual([])
    expect(parseKnowledge({ version: 1, entries: [] })).toEqual([])
  })

  it('drops broken entries one by one instead of the whole file', () => {
    const parsed = parseKnowledge({
      version: 1,
      entries: [
        entry({ folder: 'C:\\good' }),
        null,
        'text',
        { folder: '', status: 'ready', startedAt: 1 },
        { folder: 'C:\\x', status: 'done', startedAt: 1 },
        { folder: 'C:\\x', status: 'ready', startedAt: 'yesterday' },
        { folder: 'C:\\x', status: 'ready', startedAt: 1, finishedAt: 'now' },
        { folder: 'C:\\x', status: 'ready', startedAt: 1, summary: 42 },
        { folder: 'C:\\' + 'a'.repeat(KNOWLEDGE_FOLDER_MAX), status: 'ready', startedAt: 1 }
      ]
    })
    expect(parsed.map((item) => item.folder)).toEqual(['C:\\good'])
  })

  it('trims the folder and cuts a hand-edited summary', () => {
    const parsed = parseKnowledge({
      version: 1,
      entries: [entry({ folder: '  C:\\work\\app  ', summary: `  ${'s'.repeat(KNOWLEDGE_SUMMARY_MAX + 10)}  ` })]
    })
    expect(parsed[0]?.folder).toBe('C:\\work\\app')
    expect(parsed[0]?.summary).toHaveLength(KNOWLEDGE_SUMMARY_MAX)
  })

  it('keeps at most 50 entries, newest last', () => {
    const entries = Array.from({ length: 60 }, (_, index) => entry({ folder: `C:\\p${String(index)}`, startedAt: index }))
    const parsed = parseKnowledge(JSON.parse(serializeKnowledge(entries)))
    expect(parsed).toHaveLength(50)
    expect(parsed[0]?.folder).toBe('C:\\p10')
    expect(parsed.at(-1)?.folder).toBe('C:\\p59')
  })
})

describe('createKnowledgeStore', () => {
  it('starts a build, writes the file and fires onChange', async () => {
    const { svc, files, changes, mkdirs, errors, writes } = store()
    const started = await svc.start('C:\\work\\app')

    expect(started).toEqual({ folder: 'C:\\work\\app', status: 'building', startedAt: 1000 })
    expect(writes).toEqual([FILE])
    expect(mkdirs).toEqual([FILE])
    expect(errors).toEqual([])
    expect(changes).toEqual([[started]])
    expect(await svc.list()).toEqual([started])
    expect(parseKnowledge(JSON.parse(files.get(FILE) ?? 'null'))).toEqual([started])
  })

  it('finishes a build with the summary and keeps its start time', async () => {
    const { svc, setClock } = store()
    await svc.start('C:\\work\\app')
    setClock(2000)
    const finished = await svc.finish('C:\\work\\app', '  Wrote an overview and the data model.  ')

    expect(finished).toEqual({
      folder: 'C:\\work\\app',
      status: 'ready',
      startedAt: 1000,
      finishedAt: 2000,
      summary: 'Wrote an overview and the data model.'
    })
    expect(await svc.list()).toEqual([finished])
  })

  it('clears the old result when a folder is rebuilt', async () => {
    const { svc, setClock } = store()
    await svc.start('C:\\work\\app')
    setClock(2000)
    await svc.finish('C:\\work\\app', 'Done once.')
    setClock(3000)

    const restarted = await svc.start('C:\\work\\app')
    expect(restarted).toEqual({ folder: 'C:\\work\\app', status: 'building', startedAt: 3000 })
    expect(await svc.list()).toEqual([restarted])
  })

  it('matches folders ignoring case and a trailing separator, the Windows way', async () => {
    const { svc, setClock } = store()
    await svc.start('C:\\Work\\App\\')
    setClock(2000)
    await svc.finish('c:\\work\\app', 'Covered.')

    const list = await svc.list()
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ folder: 'C:\\Work\\App\\', status: 'ready', summary: 'Covered.' })
  })

  it('records a ready entry for a folder that never started', async () => {
    const { svc } = store()
    const finished = await svc.finish('C:\\work\\app', 'Wrote the notes.')
    expect(finished).toEqual({
      folder: 'C:\\work\\app',
      status: 'ready',
      startedAt: 1000,
      finishedAt: 1000,
      summary: 'Wrote the notes.'
    })
  })

  it('cuts a summary at 2000 characters and keeps the start time', async () => {
    const { svc } = store()
    await svc.start('C:\\work\\app')
    const finished = await svc.finish('C:\\work\\app', 's'.repeat(KNOWLEDGE_SUMMARY_MAX + 500))
    expect(finished.summary).toHaveLength(KNOWLEDGE_SUMMARY_MAX)
    expect(finished.startedAt).toBe(1000)
  })

  it('refuses an empty or overlong folder before writing anything', async () => {
    const { svc, writes, changes } = store()
    await expect(svc.start('   ')).rejects.toThrow('needs the folder')
    await expect(svc.start('C:\\' + 'a'.repeat(KNOWLEDGE_FOLDER_MAX))).rejects.toThrow(
      `longer than ${String(KNOWLEDGE_FOLDER_MAX)} characters`
    )
    expect(writes).toEqual([])
    expect(changes).toEqual([])
  })

  it('serializes concurrent starts so neither is lost', async () => {
    const { svc, changes } = store()
    await Promise.all([svc.start('C:\\one'), svc.start('D:\\two')])
    expect((await svc.list()).map((item) => item.folder)).toEqual(['C:\\one', 'D:\\two'])
    expect(changes).toHaveLength(2)
    expect(changes[1]).toHaveLength(2)
  })

  it('keeps at most 50 folders, dropping the oldest', async () => {
    const { svc } = store()
    for (let index = 0; index < 55; index += 1) await svc.start(`C:\\p${String(index)}`)
    const list = await svc.list()
    expect(list).toHaveLength(50)
    expect(list[0]?.folder).toBe('C:\\p5')
    expect(list.at(-1)?.folder).toBe('C:\\p54')
  })

  it('reports an unreadable file and starts empty, but a change never writes over it', async () => {
    const { svc, errors, files, writes, setFailRead } = store({}, { failRead: true })
    expect(await svc.list()).toEqual([])
    expect(errors[0]).toContain('could not be read')

    await expect(svc.start('C:\\work\\app')).rejects.toThrow('could not be read')
    await expect(svc.finish('C:\\work\\app', 'done')).rejects.toThrow('could not be read')
    expect(files.size).toBe(0)
    expect(writes).toEqual([])

    setFailRead(false)
    expect((await svc.start('C:\\work\\app')).status).toBe('building')
  })

  it('D105: copies a replaced file aside and reports it', async () => {
    const { svc, errors, backups } = store({ [FILE]: JSON.stringify({ hello: 'world' }) })
    expect(await svc.list()).toEqual([])
    expect(backups).toEqual([FILE])
    expect(errors[0]).toContain('unreadable')
    expect(errors[0]).toContain(`a copy was saved to ${FILE}.broken-20261129-130509.json`)
  })

  it('D105: reports a copy that could not be kept and starts empty all the same', async () => {
    const { svc, errors } = store({ [FILE]: '{ not json' }, { backup: null })
    expect(await svc.list()).toEqual([])
    expect(errors[0]).toContain('could not be copied')
    expect(errors[0]).toContain('Starting empty')
  })
})

describe('ROLE_FOCUS', () => {
  it('says what every built-in role needs from a project', () => {
    expect(Object.keys(ROLE_FOCUS).sort()).toEqual(['ba', 'dba', 'developer', 'pm', 'sa', 'techlead', 'tester'])
    expect(ROLE_FOCUS.pm).toContain('routing')
    expect(ROLE_FOCUS.tester).toContain('end-to-end')
    expect(ROLE_FOCUS.dba).toContain('migrations')
    expect(ROLE_FOCUS.developer).toContain('commit rules')
  })
})

describe('buildKnowledgeInstruction', () => {
  it('names the folder and lists every target with its hub and focus', () => {
    const text = buildKnowledgeInstruction({ folder: 'C:\\work\\My App', targets: targets() })
    expect(text).toContain('C:\\work\\My App')
    expect(text).toContain('- Business Analyst (ba): hub `C:\\hubs\\ba`; focus: ' + ROLE_FOCUS.ba)
    expect(text).toContain('- Database Administrator (dba): hub `C:\\hubs\\dba`; focus: ' + ROLE_FOCUS.dba)
    // A custom role has no built-in focus: its own summary is the focus.
    expect(text).toContain(
      '- UX Expert (custom-ux): hub `C:\\hubs\\custom-ux`; focus: Designs the screens and the flows.'
    )
    expect(text).not.toContain('Technical Lead')
  })

  it('writes the notes under project/<slug of the folder name>', () => {
    const text = buildKnowledgeInstruction({ folder: 'C:\\work\\My App', targets: targets() })
    expect(text).toContain('<hub>/project/my-app/')
    expect(text).toContain('`overview.md`')
    expect(text).toContain('under ~300 lines')
    expect(text).toContain('Cite the source file paths')
  })

  it('falls back to a project slug when the folder has no usable name', () => {
    expect(buildKnowledgeInstruction({ folder: 'C:\\', targets: [] })).toContain('<hub>/project/project/')
  })

  it('says what to skip and that secrets must never be copied', () => {
    const text = buildKnowledgeInstruction({ folder: 'C:\\work\\app', targets: targets() })
    expect(text).toContain('SKIP `.git`, `node_modules`, build output (`build`, `dist`, `out`)')
    expect(text).toContain('vendored')
    expect(text).toContain('binary files')
    expect(text).toContain('Never copy secrets')
    expect(text).toContain('no `.env` values, keys, tokens or passwords')
  })

  it('protects every manual/ folder and indexes every project/', () => {
    const text = buildKnowledgeInstruction({ folder: 'C:\\work\\app', targets: targets() })
    expect(text).toContain('`<hub>/manual/`')
    expect(text).toContain('`<hub>/INDEX.md`')
    expect(text).toContain('every file under `project/`')
    expect(text).toContain('Keep the lines for other projects')
  })

  it('tells Jarvis to report with office_knowledge_done', () => {
    const text = buildKnowledgeInstruction({ folder: 'C:\\work\\app', targets: targets() })
    expect(text).toContain('office_knowledge_done')
    expect(text).toContain('one-paragraph summary')
    expect(text).toContain('C:\\work\\app')
  })

  it('tells a role with nothing relevant to write a short overview saying so', () => {
    const text = buildKnowledgeInstruction({ folder: 'C:\\work\\app', targets: targets() })
    expect(text).toContain('nothing relevant in this project')
    expect(text).toContain('short `overview.md` that says so')
  })

  it('handles an office with no adviser yet', () => {
    const text = buildKnowledgeInstruction({ folder: 'C:\\work\\app', targets: [] })
    expect(text).toContain('no adviser to build for')
  })
})
