// Office mode (D102): the office repos — the person adds one and removes it again.

import { describe, expect, it } from 'vitest'

import {
  CONFIG_PATH,
  IPC,
  invoke,
  repo,
  settingsText,
  setup
} from './testHelpers'

describe('createOfficeWiring repos', () => {
  it('adds a repo through deps.addRepo and saves its id in the office settings, without duplicates', async () => {
    const { wiring, files, addedRepoFolders } = setup({ newRepoId: 'repo-new' })
    await wiring.start()

    const snapshot = (await invoke(IPC.officeAddRepo, 'C:\\src\\shop')) as { repos: { id: string }[] }
    expect(addedRepoFolders).toEqual(['C:\\src\\shop'])
    expect(JSON.parse(files.get(CONFIG_PATH) ?? '{}').repoIds).toEqual(['repo-new'])
    expect(snapshot.repos.map((entry) => entry.id)).toEqual(['repo-new'])

    await invoke(IPC.officeAddRepo, 'C:\\src\\shop')
    expect(JSON.parse(files.get(CONFIG_PATH) ?? '{}').repoIds).toEqual(['repo-new'])
    expect(addedRepoFolders).toHaveLength(2)
  })

  it('removes a repo from the office list only, leaving it available in Code mode', async () => {
    const { wiring, files } = setup({ repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    await wiring.start()

    const snapshot = (await invoke(IPC.officeRemoveRepo, 'r1')) as {
      repos: { id: string }[]
      availableRepos: { id: string }[]
    }
    expect(JSON.parse(files.get(CONFIG_PATH) ?? '{}').repoIds).toEqual([])
    expect(snapshot.repos).toEqual([])
    expect(snapshot.availableRepos.map((entry) => entry.id)).toEqual(['r1'])
  })

  it('refuses an empty folder and ignores removing a repo that is not in the office list', async () => {
    const { wiring, files } = setup()
    await wiring.start()
    await expect(invoke(IPC.officeAddRepo, '')).rejects.toThrow(/folder/)
    await expect(invoke(IPC.officeRemoveRepo, 'nope')).resolves.toBeDefined()
    expect(files.get(CONFIG_PATH)).toBeUndefined()
  })
})
