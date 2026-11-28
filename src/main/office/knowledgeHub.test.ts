// Office mode (D101): unit tests for the per-role knowledge hub. An in-memory fake fs (Map + Set) stands in for the
// disk; join/resolve/sep are a small POSIX-like path layer, so the tests never touch the real file system.
import { describe, expect, it } from 'vitest'
import { createKnowledgeHub } from './knowledgeHub'
import type { KnowledgeHubDeps } from './knowledgeHub'

const joinPath = (...parts: string[]): string => parts.filter((part) => part !== '').join('/')

/** Absolute, normalised POSIX-like path: collapses "", "." and "..". */
const normalise = (path: string): string => {
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      parts.pop()
      continue
    }
    parts.push(part)
  }
  return `/${parts.join('/')}`
}

const resolvePath = (...parts: string[]): string => normalise(parts.join('/'))

interface FakeFlags {
  failMkdir: Error | null
  failReadFile: Error | null
  failReaddir: Error | null
}

function setup(options: { hubRoot?: string; defaultRoot?: string } = {}): {
  hub: ReturnType<typeof createKnowledgeHub>
  deps: KnowledgeHubDeps
  files: Map<string, string>
  folders: Set<string>
  writes: { path: string; data: string }[]
  errors: string[]
  flags: FakeFlags
  setHubRoot: (value: string) => void
} {
  const files = new Map<string, string>()
  const folders = new Set<string>()
  const writes: { path: string; data: string }[] = []
  const errors: string[] = []
  const flags: FakeFlags = { failMkdir: null, failReadFile: null, failReaddir: null }
  let hubRoot = options.hubRoot ?? ''

  const fs: KnowledgeHubDeps['fs'] = {
    async mkdir(path: string): Promise<void> {
      if (flags.failMkdir !== null) throw flags.failMkdir
      const parts = normalise(path).split('/').filter(Boolean)
      for (let i = 1; i <= parts.length; i += 1) folders.add(`/${parts.slice(0, i).join('/')}`)
    },
    async readFile(path: string): Promise<string | null> {
      if (flags.failReadFile !== null) throw flags.failReadFile
      const key = normalise(path)
      return files.has(key) ? (files.get(key) as string) : null
    },
    async writeFile(path: string, data: string): Promise<void> {
      const key = normalise(path)
      const parent = key.slice(0, key.lastIndexOf('/'))
      // Like the real fs: a missing parent folder makes the write fail.
      if (!folders.has(parent)) throw new Error(`ENOENT: no such folder, mkdir '${parent}'`)
      files.set(key, data)
      writes.push({ path: key, data })
    },
    async readdir(path: string): Promise<readonly string[]> {
      if (flags.failReaddir !== null) throw flags.failReaddir
      const dir = normalise(path)
      const names = new Set<string>()
      for (const key of files.keys()) {
        if (!key.startsWith(`${dir}/`)) continue
        names.add(key.slice(dir.length + 1).split('/')[0])
      }
      return [...names]
    }
  }

  const deps: KnowledgeHubDeps = {
    defaultRoot: options.defaultRoot ?? '/default-hubs',
    getConfig: () => ({ hubRoot }),
    fs,
    join: joinPath,
    resolve: resolvePath,
    sep: '/',
    onError: (message) => errors.push(message)
  }

  return { hub: createKnowledgeHub(deps), deps, files, folders, writes, errors, flags, setHubRoot: (value) => (hubRoot = value) }
}

describe('knowledgeHub root', () => {
  it('uses the default root while hubRoot is empty or blank', () => {
    const { hub, setHubRoot } = setup()
    expect(hub.hubPath('ba')).toBe('/default-hubs/ba')
    setHubRoot('   ')
    expect(hub.hubPath('ba')).toBe('/default-hubs/ba')
  })

  it('uses the configured root and re-reads the config on every call', () => {
    const { hub, setHubRoot } = setup({ hubRoot: '/custom-hubs' })
    expect(hub.hubPath('techlead')).toBe('/custom-hubs/techlead')
    setHubRoot('/other-hubs')
    expect(hub.hubPath('techlead')).toBe('/other-hubs/techlead')
  })

  it('sanitises the folder name so a folder cannot escape the root', () => {
    const { hub } = setup()
    expect(hub.hubPath('../evil')).toBe('/default-hubs/evil')
    expect(hub.hubPath('..\\..\\evil')).toBe('/default-hubs/evil')
    expect(hub.hubPath('BA Team!')).toBe('/default-hubs/ba-team')
    expect(hub.hubPath('')).toBe('/default-hubs/role')
    expect(hub.hubPath('---')).toBe('/default-hubs/role')
    expect(hub.hubPath('Developer_2')).toBe('/default-hubs/developer_2')
  })

  it('writes only inside the sanitised hub folder', async () => {
    const { hub, files, folders } = setup()
    const folder = await hub.ensure('../evil')
    expect(folder).toBe('/default-hubs/evil')
    await hub.write('../evil', 'notes.md', 'inside')
    expect([...files.keys()]).toEqual(['/default-hubs/evil/README.md', '/default-hubs/evil/notes.md'])
    expect(folders.has('/default-hubs/evil')).toBe(true)
  })
})

describe('knowledgeHub ensure', () => {
  it('creates the role folder and a README, and does not write the README twice', async () => {
    const { hub, folders, files, writes } = setup()
    await expect(hub.ensure('ba')).resolves.toBe('/default-hubs/ba')
    expect(folders.has('/default-hubs/ba')).toBe(true)
    const readme = files.get('/default-hubs/ba/README.md') ?? ''
    expect(readme.startsWith('# Knowledge hub\n')).toBe(true)
    expect(readme.split('\n').filter((line) => line.trim() !== '')).toHaveLength(4)
    expect(writes).toHaveLength(1)

    await hub.ensure('ba')
    expect(writes).toHaveLength(1)
  })

  it('keeps an existing README', async () => {
    const { hub, files, folders, writes } = setup()
    folders.add('/default-hubs/ba')
    files.set('/default-hubs/ba/README.md', '# Our own notes\n')
    await hub.ensure('ba')
    expect(files.get('/default-hubs/ba/README.md')).toBe('# Our own notes\n')
    expect(writes).toHaveLength(0)
  })

  it('reports an fs failure and rethrows a plain error', async () => {
    const { hub, errors, flags } = setup()
    flags.failMkdir = new Error('disk full')
    await expect(hub.ensure('ba')).rejects.toThrow('Knowledge hub: creating /default-hubs/ba failed: disk full')
    expect(errors).toHaveLength(1)
  })
})

describe('knowledgeHub list', () => {
  it('returns only .md names, sorted', async () => {
    const { hub, files, folders } = setup()
    folders.add('/default-hubs/ba')
    for (const name of ['zeta.md', 'alpha.md', 'notes.txt', 'image.png', 'Mid.md']) {
      files.set(`/default-hubs/ba/${name}`, 'x')
    }
    await expect(hub.list('ba')).resolves.toEqual(['Mid.md', 'alpha.md', 'zeta.md'])
  })

  it('returns [] for a missing folder', async () => {
    const { hub, errors } = setup()
    await expect(hub.list('missing')).resolves.toEqual([])
    expect(errors).toEqual([])
  })

  it('reports an fs failure and returns []', async () => {
    const { hub, errors, flags } = setup()
    flags.failReaddir = new Error('denied')
    await expect(hub.list('ba')).resolves.toEqual([])
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('listing /default-hubs/ba failed')
  })
})

describe('knowledgeHub read', () => {
  it('returns null for a missing file without reporting an error', async () => {
    const { hub, errors } = setup()
    await hub.ensure('ba')
    await expect(hub.read('ba', 'missing.md')).resolves.toBeNull()
    expect(errors).toEqual([])
  })

  it('returns the file text and reports fs failures as null', async () => {
    const { hub, files, folders, errors, flags } = setup()
    folders.add('/default-hubs/ba')
    files.set('/default-hubs/ba/notes.md', 'hello')
    await expect(hub.read('ba', 'notes.md')).resolves.toBe('hello')

    flags.failReadFile = new Error('locked')
    await expect(hub.read('ba', 'notes.md')).resolves.toBeNull()
    expect(errors).toHaveLength(1)
  })
})

describe('knowledgeHub write and append', () => {
  it('writes a file', async () => {
    const { hub, files } = setup()
    await hub.ensure('ba')
    await hub.write('ba', 'notes.md', '# Notes\n')
    expect(files.get('/default-hubs/ba/notes.md')).toBe('# Notes\n')
    await expect(hub.read('ba', 'notes.md')).resolves.toBe('# Notes\n')
  })

  it('appends after a newline and creates the file when missing', async () => {
    const { hub, files } = setup()
    await hub.ensure('ba')
    await hub.append('ba', 'log.md', 'first')
    expect(files.get('/default-hubs/ba/log.md')).toBe('first')
    await hub.append('ba', 'log.md', 'second')
    expect(files.get('/default-hubs/ba/log.md')).toBe('first\nsecond')
    await hub.write('ba', 'notes.md', 'one')
    await hub.append('ba', 'notes.md', 'two')
    expect(files.get('/default-hubs/ba/notes.md')).toBe('one\ntwo')
  })

  it('reports a write failure as a plain error', async () => {
    const { hub } = setup()
    // No ensure(): the fake fs has no folder, so the write fails like a real one.
    await expect(hub.write('ba', 'notes.md', 'x')).rejects.toThrow('Knowledge hub: writing /default-hubs/ba/notes.md failed')
  })
})

describe('knowledgeHub file name and size rules', () => {
  const badNames = ['../x.md', 'a/b.md', 'a\\b.md', 'x.txt', '', 'C:x.md', `${'a'.repeat(98)}.md`, 'a..b.md', 'nul\0.md']

  it.each(badNames)('rejects the file name %j', async (name) => {
    const { hub, files } = setup()
    await hub.ensure('ba')
    const before = new Map(files)
    await expect(hub.write('ba', name, 'x')).rejects.toThrow(/Invalid knowledge hub file name/)
    await expect(hub.append('ba', name, 'x')).rejects.toThrow(/Invalid knowledge hub file name/)
    await expect(hub.read('ba', name)).rejects.toThrow(/Invalid knowledge hub file name/)
    expect(files).toEqual(before)
  })

  it('accepts a 100-character .md name', async () => {
    const { hub, files } = setup()
    await hub.ensure('ba')
    const name = `${'a'.repeat(97)}.md`
    await hub.write('ba', name, 'ok')
    expect(files.has(`/default-hubs/ba/${name}`)).toBe(true)
  })

  it('rejects content over 200000 characters but accepts the limit', async () => {
    const { hub, files } = setup()
    await hub.ensure('ba')
    await expect(hub.write('ba', 'big.md', 'x'.repeat(200_001))).rejects.toThrow(/too large/)
    await expect(hub.append('ba', 'big.md', 'x'.repeat(200_001))).rejects.toThrow(/too large/)
    expect(files.has('/default-hubs/ba/big.md')).toBe(false)

    await hub.write('ba', 'big.md', 'x'.repeat(200_000))
    expect(files.get('/default-hubs/ba/big.md')).toHaveLength(200_000)
  })
})
