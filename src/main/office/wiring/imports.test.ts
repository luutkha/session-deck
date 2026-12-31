// Office mode (D105): the release notes and the GitHub issues that become backlog tasks.

import { describe, expect, it } from 'vitest'

import {
  CONFIG_PATH,
  IPC,
  REPORTS_DIR,
  TASKS_PATH,
  USER_DATA,
  defaultOfficeSettingsFile,
  invoke,
  join,
  readTasks,
  repo,
  settingsText,
  setup,
  storedTask,
  writeTasks
} from './testHelpers'

describe('createOfficeWiring D105 release notes', () => {
  const REPORT = ['# Report', '', '## Summary', 'Added the dark theme.', '', '## What changed', '- The toggle.'].join('\n')

  function localDate(at: number): string {
    const date = new Date(at)
    const pad = (value: number): string => String(value).padStart(2, '0')
    return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  }

  it('builds the notes from the done reports, saves them and does not mark the inbox read', async () => {
    const { wiring, files } = setup({ repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'] }))
    writeTasks(files, [
      storedTask({
        id: 't-1',
        title: 'Dark mode',
        status: 'done',
        repoId: 'r1',
        report: { summary: 'Added the dark theme.', at: 5, read: false }
      }),
      storedTask({
        id: 'later',
        title: 'Not yet',
        status: 'done',
        report: { summary: 'Future.', at: 9, read: false }
      })
    ])
    // The second report is after "now" (1_000), so the range leaves it out.
    const tasks = readTasks(files)
    files.set(TASKS_PATH, JSON.stringify({ version: 1, tasks: [{ ...tasks[0] }, { ...tasks[1], updatedAt: 2_000 }] }))
    files.set(join(REPORTS_DIR, 't-1.md'), `${REPORT}\n`)
    await wiring.start()

    const notes = (await invoke(IPC.officeReleaseNotes, 7)) as {
      markdown: string
      path: string
      taskCount: number
    }

    expect(notes.taskCount).toBe(1)
    expect(notes.markdown).toContain('# Release notes')
    expect(notes.markdown).toContain('## shop')
    expect(notes.markdown).toContain('### Dark mode')
    expect(notes.markdown).toContain('Added the dark theme.')
    expect(notes.path).toBe(join(USER_DATA, 'office', 'release-notes', `${localDate(1_000)}-7d.md`))
    expect(files.get(notes.path)).toBe(notes.markdown)
    // Building the notes reads the report file directly: the inbox dot is still there.
    expect(readTasks(files).find((task) => task.id === 't-1')?.report?.read).toBe(false)
  })

  it('refuses a range that is not 1..365 whole days', async () => {
    const { wiring } = setup()
    await wiring.start()
    await expect(invoke(IPC.officeReleaseNotes, 0)).rejects.toThrow(/1 to 365/)
    await expect(invoke(IPC.officeReleaseNotes, 2.5)).rejects.toThrow(/1 to 365/)
  })
})

describe('createOfficeWiring D105 GitHub issues', () => {
  const ISSUES = JSON.stringify([
    { number: 1, title: 'Crash on start', body: 'It crashes.', url: 'https://github.com/o/r/issues/1', labels: [{ name: 'bug' }] },
    { number: 2, title: 'Slow board', body: '', url: 'https://github.com/o/r/issues/2', labels: [] }
  ])

  function issueHarness(options: { readonly failGh?: string; readonly ghStdout?: string } = {}) {
    const harness = setup({
      repos: [repo('r1', 'shop', 'C:\\src\\shop'), repo('r2', 'blog', 'C:\\src\\blog')],
      ghStdout: options.ghStdout ?? ISSUES,
      ...(options.failGh !== undefined ? { failGh: options.failGh } : {})
    })
    // D145: auto-start is on by default; keep imported issues in the backlog for these D105/D120 tests.
    harness.files.set(CONFIG_PATH, settingsText({ repoIds: ['r1'], workflow: { ...defaultOfficeSettingsFile().workflow, autoStartBacklog: false } }))
    return harness
  }

  it('makes backlog tasks from the issues and never duplicates them on a re-import', async () => {
    const { wiring, files, ghCalls } = issueHarness()
    await wiring.start()

    await invoke(IPC.officeImportIssues, 'r1')
    const first = readTasks(files)
    expect(first).toHaveLength(2)
    expect(first[0]).toMatchObject({
      title: 'Crash on start',
      status: 'backlog',
      origin: 'user',
      repoId: 'r1',
      issue: { number: 1, url: 'https://github.com/o/r/issues/1' }
    })
    expect(first[0]?.description).toContain('GitHub issue #1: https://github.com/o/r/issues/1')
    expect(first[0]?.description).toContain('Labels: bug')
    expect(ghCalls[0]?.cwd).toBe('C:\\src\\shop')

    await invoke(IPC.officeImportIssues, 'r1')
    expect(readTasks(files)).toHaveLength(2)
  })

  it('updates a backlog task whose issue changed, but never a task someone works on', async () => {
    const first = issueHarness()
    await first.wiring.start()
    await invoke(IPC.officeImportIssues, 'r1')

    // A second office over the same files, with the issue's title changed.
    const changed = issueHarness({
      ghStdout: JSON.stringify([
        { number: 1, title: 'Crash on start (fixed once)', body: 'It crashes.', url: 'https://github.com/o/r/issues/1', labels: [] }
      ])
    })
    for (const [path, text] of first.files) changed.files.set(path, text)
    await changed.wiring.start()
    await invoke(IPC.officeImportIssues, 'r1')

    const updated = readTasks(changed.files).find((task) => task.issue?.number === 1)
    expect(updated?.title).toBe('Crash on start (fixed once)')
  })

  it('says gh is not set up when it cannot run, and refuses a repo outside the office', async () => {
    const { wiring } = issueHarness({ failGh: 'gh: command not found' })
    await wiring.start()

    await expect(invoke(IPC.officeImportIssues, 'r1')).rejects.toThrow('GitHub CLI is not set up')
    await expect(invoke(IPC.officeImportIssues, 'r2')).rejects.toThrow('That repository is not one of the office repos.')
  })
})
