// Office mode (D106): the config export and import — what would change (D109).

import { describe, expect, it } from 'vitest'

import {
  CONFIG_PATH,
  IPC,
  buildConfigExport,
  defaultOfficeSettingsFile,
  invoke,
  join,
  settingsText,
  setup
} from './testHelpers'
import type {
  OfficeConfigImportPreview
} from './testHelpers'

describe('createOfficeWiring D106 config export/import', () => {
  const EXPORT_PATH = join('C:\\backup', 'office-config.json')
  const IMPORT_PATH = join('C:\\backup', 'imported.json')

  it('writes the config to the file the person picked and returns its path', async () => {
    const { wiring, files, saveDefaults } = setup({ saveFile: EXPORT_PATH })
    files.set(CONFIG_PATH, settingsText({ workflowPrompt: 'My flow: {{TASK_ID}}' }))
    await wiring.start()

    await expect(invoke(IPC.officeExportConfig)).resolves.toBe(EXPORT_PATH)

    expect(saveDefaults).toEqual(['sessiondeck-office-config.json'])
    const text = files.get(EXPORT_PATH) ?? ''
    expect(text.endsWith('\n')).toBe(true)
    const saved = JSON.parse(text) as {
      kind: string
      workflowPrompt: string
      developer: { agent: string }
      repoIds?: unknown
    }
    expect(saved.kind).toBe('sessiondeck-office-config')
    expect(saved.workflowPrompt).toBe('My flow: {{TASK_ID}}')
    expect(saved.developer.agent).toBe('claude')
    // Paths, repos and budgets belong to one PC, so they never leave it.
    expect(saved.repoIds).toBeUndefined()
  })

  it('returns null when the Save dialog is cancelled and writes nothing', async () => {
    const { wiring, files } = setup()
    await wiring.start()

    await expect(invoke(IPC.officeExportConfig)).resolves.toBeNull()
    expect([...files.keys()].some((path) => path.endsWith('office-config.json'))).toBe(false)
  })

  it('reads a config file and lists what would change, saving nothing', async () => {
    const { wiring, files } = setup({ openFile: IMPORT_PATH })
    const imported = buildConfigExport({ ...defaultOfficeSettingsFile(), workflowPrompt: 'New flow' }, 500)
    files.set(IMPORT_PATH, JSON.stringify(imported))
    await wiring.start()

    const preview = (await invoke(IPC.officeReadConfigFile)) as OfficeConfigImportPreview

    expect(preview.path).toBe(IMPORT_PATH)
    expect(preview.config.workflowPrompt).toBe('New flow')
    expect(preview.changes).toContain('Workflow prompt replaced')
    // Nothing is applied here: the renderer saves the settings itself.
    expect(files.get(CONFIG_PATH)).toBeUndefined()
  })

  it('returns null when the Open dialog is cancelled', async () => {
    const { wiring } = setup()
    await wiring.start()

    await expect(invoke(IPC.officeReadConfigFile)).resolves.toBeNull()
  })

  it('throws a plain error for a file that is not an Office config', async () => {
    const { wiring, files } = setup({ openFile: IMPORT_PATH })
    files.set(IMPORT_PATH, '{"kind":"something-else"}')
    await wiring.start()

    await expect(invoke(IPC.officeReadConfigFile)).rejects.toThrow('This is not a SessionDeck Office config file.')
  })
})
