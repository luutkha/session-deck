// Office mode (D102): the completion reports and the project memory (D104) — the lessons of the
// finished tasks.

import { describe, expect, it } from 'vitest'

import {
  HUB_ROOT,
  IPC,
  REPORTS_DIR,
  TASKS_PATH,
  createOfficeTasks,
  handOffToTechLead,
  invoke,
  join,
  readTaskReport,
  readTasks,
  repo,
  saveTaskReport,
  session,
  setup,
  storedTask,
  techLeadPrompt,
  writeTasks
} from './testHelpers'
import type {
  OfficeReportDeps
} from './testHelpers'

describe('createOfficeWiring reports', () => {
  function reportHarness() {
    const harness = setup()
    writeTasks(harness.files, [storedTask({ id: 't-1', title: 'Add dark mode', status: 'done' })])
    const tasks = createOfficeTasks({
      getPath: () => TASKS_PATH,
      readFile: async (path) => harness.files.get(path) ?? null,
      writeFile: async (path, text) => {
        harness.files.set(path, text)
      },
      mkdirFor: async () => {},
      now: () => 2_000,
      newId: () => 'id',
      onError: () => {},
      onChange: () => {}
    })
    const deps: OfficeReportDeps = {
      reportsDir: REPORTS_DIR,
      join,
      readFile: async (path) => harness.files.get(path) ?? null,
      writeFile: async (path, text) => {
        harness.files.set(path, text)
      },
      mkdir: async () => {},
      tasks,
      now: () => 2_000,
      notify: (title, body) => {
        harness.notices.push({ title, body })
      },
      reportSound: () => true,
      playSound: (event) => {
        harness.sounds.push(event)
      }
    }
    return { ...harness, deps, tasks }
  }

  const MARKDOWN = '# Report\n\n## Summary\nImplemented the dark theme.\n\n## Tests\n48 unit tests pass.'

  it('D145: writes reports/<id>.md, marks unread and notes it, without sound or desktop notice', async () => {
    const { deps, files, notices, sounds, tasks } = reportHarness()

    await saveTaskReport(deps, 't-1', MARKDOWN)

    const reportPath = join(REPORTS_DIR, 't-1.md')
    expect(files.get(reportPath)).toBe(`${MARKDOWN}\n`)
    const task = await tasks.get('t-1')
    expect(task?.report).toEqual({ summary: 'Implemented the dark theme. 48 unit tests pass.', at: 2_000, read: false })
    expect(task?.notes).toContain('Report ready')
    expect(notices).toEqual([])
    expect(sounds).toEqual([])
  })

  it('reads the report and marks it read; a missing one says so', async () => {
    const { deps, tasks } = reportHarness()
    await saveTaskReport(deps, 't-1', MARKDOWN)

    await expect(readTaskReport(deps, 't-1')).resolves.toBe(`${MARKDOWN}\n`)
    expect((await tasks.get('t-1'))?.report?.read).toBe(true)

    await expect(readTaskReport(deps, 'nope')).resolves.toBe('No report for this task.')
  })

  it('serves the report through the readReport IPC call and marks it read there too', async () => {
    const { wiring, deps, files } = reportHarness()
    await saveTaskReport(deps, 't-1', MARKDOWN)
    // Put the inbox dot back: main marks it read when the person opens the report, not when it arrives.
    writeTasks(files, [{ ...storedTask({ id: 't-1', title: 'Add dark mode', status: 'done' }), report: { summary: 'Done', at: 1, read: false } }])
    await wiring.start()

    await expect(invoke(IPC.officeReadReport, 't-1')).resolves.toBe(`${MARKDOWN}\n`)
    const task = readTasks(files)[0]
    expect(task?.report?.read).toBe(true)
  })

  it('refuses an empty report and an unknown task', async () => {
    const { deps } = reportHarness()
    await expect(saveTaskReport(deps, 't-1', '   ')).rejects.toThrow('A report needs its text.')
    await expect(saveTaskReport(deps, 'nope', MARKDOWN)).rejects.toThrow('No task with id nope.')
  })
})

describe('createOfficeWiring lessons', () => {
  const techLead = session({ id: 'tl-1', name: 'Tech Lead', officeRole: 'techlead' })
  const pm = session({ id: 'pm-1', name: 'Project Manager', officeRole: 'pm' })
  const MEMORY_PATH = join(HUB_ROOT, 'techlead', 'project-memory.md')

  it('saves the lessons of a closed task to the Tech Lead hub, dated and tagged with its repo', async () => {
    const { wiring, files, callTool } = setup({ sessions: [techLead], repos: [repo('r1', 'shop', 'C:\\src\\shop')] })
    writeTasks(files, [
      storedTask({ id: 't-1', title: 'Dark mode', status: 'in-progress', origin: 'techlead', repoId: 'r1' })
    ])
    await wiring.start()

    await callTool('techlead', 'tl-1', 'office_set_task_status', {
      task_id: 't-1',
      status: 'done',
      lessons: ['Run the tests\nfirst.', 'Keep commits small.']
    })

    expect(files.get(MEMORY_PATH)).toBe(
      [
        '# Project memory (lessons from finished tasks)',
        '- 1970-01-01 [shop] Run the tests first.',
        '- 1970-01-01 [shop] Keep commits small.',
        ''
      ].join('\n')
    )
    const snapshot = await wiring.snapshot()
    expect(snapshot.lessonsCount).toBe(2)
  })

  it('counts a missing memory file as no lessons', async () => {
    const { wiring } = setup()
    await wiring.start()
    const snapshot = await wiring.snapshot()
    expect(snapshot.lessonsCount).toBe(0)
  })

  it('carries at most 8 lessons, only those sharing a word with the task (D144)', async () => {
    const harness = setup({ sessions: [pm, techLead] })
    const { wiring, files } = harness
    const lines = [
      ...Array.from({ length: 10 }, (_, index) => `- 2026-11-01 [general] theme lesson ${String(index + 1).padStart(2, '0')}`),
      '- 2026-11-02 [general] invoices need a totals row'
    ]
    files.set(MEMORY_PATH, ['# Project memory (lessons from finished tasks)', ...lines, ''].join('\n'))
    await wiring.start()

    await wiring.submitTask({ title: 'Add dark mode', description: 'Follow the system theme.' })
    // D104/D111: the lessons ride on the Tech Lead's brief, which the PM sends at the handoff.
    await handOffToTechLead(harness, readTasks(files)[0]?.id ?? '')

    const prompt = techLeadPrompt(harness)
    expect(prompt).toContain('Project memory (lessons from earlier tasks):')
    expect(prompt).toContain('theme lesson 10')
    expect(prompt).toContain('theme lesson 03')
    expect(prompt).not.toContain('theme lesson 02')
    expect(prompt).not.toContain('totals row')
  })
})
