// Office mode (D103): the knowledge builds — the folder Jarvis scans into every adviser's hub.

import { describe, expect, it } from 'vitest'

import {
  CONFIG_PATH,
  HUB_ROOT,
  IPC,
  KNOWLEDGE_PATH,
  invoke,
  join,
  settingsText,
  setup
} from './testHelpers'
import type {
  OfficeSnapshot
} from './testHelpers'

describe('createOfficeWiring knowledge', () => {
  const FOLDER = 'C:\\src\\shop'

  /** The build records as the file holds them (an unknown file is no record, like a fresh office). */
  function knowledgeEntries(files: ReadonlyMap<string, string>): unknown {
    const text = files.get(KNOWLEDGE_PATH)
    return text === undefined ? [] : (JSON.parse(text) as { entries: unknown }).entries
  }

  it('startBuild marks the folder building and lists every active adviser and the developer', async () => {
    const { wiring, files } = setup({ folders: [FOLDER] })
    await wiring.start()

    const text = await wiring.knowledge.startBuild(FOLDER)

    expect(text).toContain(`Folder to scan: \`${FOLDER}\``)
    for (const role of ['techlead', 'ba', 'sa', 'dba', 'tester', 'developer']) {
      expect(text).toContain(`hub \`${join(HUB_ROOT, role)}\``)
    }
    expect(text).toContain('Business Analyst (ba)')
    expect(text).toContain('Developer (developer)')
    expect(knowledgeEntries(files)).toEqual([{ folder: FOLDER, status: 'building', startedAt: 1_000 }])
  })

  it('leaves out an adviser the workflow switched off', async () => {
    const { wiring, files } = setup({ folders: [FOLDER] })
    files.set(
      CONFIG_PATH,
      settingsText({
        workflow: { intake: [], testBeforeDone: false, disabledRoles: ['sa'], routing: [], reviewer: '', approvePlan: false, reviewBeforeLand: false }
      })
    )
    await wiring.start()

    const text = await wiring.knowledge.startBuild(FOLDER)

    expect(text).toContain(`hub \`${join(HUB_ROOT, 'ba')}\``)
    expect(text).not.toContain('Solution Architect')
    expect(text).not.toContain(join(HUB_ROOT, 'sa'))
    expect(files.has(KNOWLEDGE_PATH)).toBe(true)
  })

  it('refuses a folder that does not exist or is not a full path', async () => {
    const { wiring, files } = setup()
    await wiring.start()

    await expect(wiring.knowledge.startBuild('C:\\missing')).rejects.toThrow('The folder C:\\missing does not exist.')
    await expect(wiring.knowledge.startBuild('shop')).rejects.toThrow('The folder shop does not exist.')
    expect(knowledgeEntries(files)).toEqual([])
  })

  it('finishBuild marks the folder ready with the summary and announces it', async () => {
    const { wiring, files, notices } = setup({ folders: [FOLDER] })
    await wiring.start()
    await wiring.knowledge.startBuild(FOLDER)

    const message = await wiring.knowledge.finishBuild(FOLDER, ' Wrote the overview for every role. ')

    expect(message).toBe('Recorded. The advisers will read the new notes from their INDEX.md.')
    expect(knowledgeEntries(files)).toEqual([
      { folder: FOLDER, status: 'ready', startedAt: 1_000, finishedAt: 1_000, summary: 'Wrote the overview for every role.' }
    ])
    expect(notices).toEqual([{ title: 'Office: knowledge ready', body: 'shop' }])
  })

  it('lists the build in the snapshot', async () => {
    const { wiring } = setup({ folders: [FOLDER] })
    await wiring.start()
    await wiring.knowledge.startBuild(FOLDER)

    const snapshot = await wiring.snapshot()

    expect(snapshot.knowledge).toEqual([{ folder: FOLDER, status: 'building', startedAt: 1_000 }])
  })

  it('the Build knowledge IPC asks Jarvis and does not mark the folder building itself', async () => {
    const { wiring, files, askedJarvis } = setup({ folders: [FOLDER] })
    await wiring.start()

    const snapshot = (await invoke(IPC.officeBuildKnowledge, FOLDER)) as OfficeSnapshot

    expect(askedJarvis).toEqual([
      `Build the Office knowledge from ${FOLDER}: call office_build_knowledge with that folder and follow its instructions, then call office_knowledge_done.`
    ])
    expect(snapshot.knowledge).toEqual([])
    expect(files.has(KNOWLEDGE_PATH)).toBe(false)
  })

  it('refuses a missing folder, a blank or oversized folder, and one already building', async () => {
    const { wiring, files, askedJarvis } = setup({ folders: [FOLDER] })
    await wiring.start()

    await expect(invoke(IPC.officeBuildKnowledge, 'C:\\missing')).rejects.toThrow('The folder C:\\missing does not exist.')
    await expect(invoke(IPC.officeBuildKnowledge, '   ')).rejects.toThrow(/folder/)
    await expect(invoke(IPC.officeBuildKnowledge, `C:\\${'x'.repeat(500)}`)).rejects.toThrow(/folder/)
    expect(askedJarvis).toEqual([])

    // Case and a trailing separator name the same folder, so it counts as already building.
    files.set(
      KNOWLEDGE_PATH,
      JSON.stringify({ version: 1, entries: [{ folder: 'c:\\SRC\\shop\\', status: 'building', startedAt: 1 }] })
    )
    await expect(invoke(IPC.officeBuildKnowledge, FOLDER)).rejects.toThrow(
      'Jarvis is already building the knowledge for this folder.'
    )
    expect(askedJarvis).toEqual([])
  })

  it('says Jarvis could not be reached when the ask fails', async () => {
    const { wiring } = setup({ folders: [FOLDER], failAskJarvis: 'Jarvis is asleep' })
    await wiring.start()

    await expect(invoke(IPC.officeBuildKnowledge, FOLDER)).rejects.toThrow('Could not reach Jarvis: Jarvis is asleep')
  })
})
