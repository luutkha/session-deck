// Office mode (D105): the saved task templates.

import { describe, expect, it } from 'vitest'

import {
  IPC,
  USER_DATA,
  invoke,
  join,
  repo,
  setup,
  storedTask,
  writeTasks
} from './testHelpers'
import type {
  OfficeSnapshot
} from './testHelpers'

describe('createOfficeWiring D105 templates', () => {
  const TEMPLATES_PATH = join(USER_DATA, 'office', 'templates.json')

  it('saves a task as a template and serves it in the snapshot', async () => {
    const { wiring, files } = setup({ repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'Dark mode', description: 'Follow the system theme.', status: 'planning', repoId: 'r1', priority: 2 })
    ])
    await wiring.start()

    const snapshot = (await invoke(IPC.officeSaveTemplate, 't-1')) as OfficeSnapshot

    expect(JSON.parse(files.get(TEMPLATES_PATH) ?? '{}')).toEqual({
      version: 1,
      templates: [
        { id: 'generated-id', title: 'Dark mode', description: 'Follow the system theme.', repoId: 'r1', priority: 2 }
      ]
    })
    expect(snapshot.templates).toEqual([
      { id: 'generated-id', title: 'Dark mode', description: 'Follow the system theme.', repoId: 'r1', priority: 2 }
    ])
  })

  it('deletes a template and ignores an unknown id', async () => {
    const { wiring, files } = setup()
    const templates = [
      { id: 'keep', title: 'Keep', description: '' },
      { id: 'drop', title: 'Drop', description: '' }
    ]
    files.set(TEMPLATES_PATH, JSON.stringify({ version: 1, templates }))
    await wiring.start()

    const snapshot = (await invoke(IPC.officeDeleteTemplate, 'drop')) as OfficeSnapshot
    expect(snapshot.templates).toEqual([{ id: 'keep', title: 'Keep', description: '' }])
    await expect(invoke(IPC.officeDeleteTemplate, 'nope')).resolves.toBeDefined()
  })

  it('drops a broken stored template instead of failing the snapshot', async () => {
    const { wiring, files } = setup()
    files.set(
      TEMPLATES_PATH,
      JSON.stringify({ version: 1, templates: [{ id: 'ok', title: 'Good', description: '' }, { id: '', title: 'Bad' }] })
    )
    await wiring.start()

    const snapshot = await wiring.snapshot()
    expect(snapshot.templates).toEqual([{ id: 'ok', title: 'Good', description: '' }])
  })
})
