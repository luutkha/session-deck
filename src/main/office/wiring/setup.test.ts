// Office mode (D119): the Jira-go confirm closes the test-only task once the person answered.

import { describe, expect, it } from 'vitest'

import {
  CONFIG_PATH,
  IPC,
  QUESTIONS_PATH,
  defaultOfficeSettingsFile,
  invoke,
  readTasks,
  session,
  settingsText,
  setup,
  storedTask,
  writeTasks
} from './testHelpers'

describe('createOfficeWiring D119 Jira go closes a test-only task', () => {
  const tester = session({ id: 'tester-1', name: 'Tester · SHGHL-9 · genera', officeRole: 'tester' })

  it('plays one "Test passed" notice, then closes the task done after the answer', async () => {
    const harness = setup({ sessions: [tester] })
    // D120: the Jira go question exists only once the person wrote a Jira guide.
    harness.files.set(CONFIG_PATH, settingsText({ jiraGuide: 'Use jira-cli: jira issue comment add <ID>' }))
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'QA the fix',
        status: 'review',
        intent: 'test',
        ownerRole: 'tester',
        ticketId: 'SHGHL-9',
        testerSession: 'tester-1',
        report: { summary: 'QA PASS', at: 1, read: false },
        test: { verdict: 'pass', summary: 'All green.', at: 1 }
      })
    ])
    await harness.wiring.start()

    await harness.callTool('tester', 'tester-1', 'office_test_report', {
      task_id: 't-1',
      verdict: 'pass',
      summary: 'All green.'
    })

    // D119: not "task done" plus a question: the one Jira notice carries the question.
    expect(harness.notices.some((notice) => notice.title === 'Office: task done')).toBe(false)
    expect(harness.notices.some((notice) => notice.title === 'Test passed: one answer needed')).toBe(true)

    const question = (
      JSON.parse(harness.files.get(QUESTIONS_PATH) ?? '{}') as {
        questions: { id: string; status: string; text: string }[]
      }
    ).questions[0]
    expect(question?.text).toContain('Post the QA comment to Jira for SHGHL-9?')

    await invoke(IPC.officeAnswerQuestions, [{ questionId: question?.id ?? '', selected: ['yes'], text: '' }])

    const task = readTasks(harness.files)[0]
    expect(task?.status).toBe('done')
    expect(task?.notes).toContain('Closed after the Jira answer')
    // The Tester heard the answer first, then (D120) the person's Jira guide to post the comment with.
    const sends = harness.toolCalls.filter((call) => call.name === 'send_prompt')
    expect(sends.some((call) => String(call.args.text).includes('All questions for task t-1 are answered; continue the task now.'))).toBe(true)
    expect(String(sends.at(-1)?.args.text)).toContain('jira issue comment add')
  })

  it('D120: without a Jira guide a test-only PASS closes done with no Jira question', async () => {
    const harness = setup({ sessions: [tester] })
    writeTasks(harness.files, [
      storedTask({
        id: 't-1',
        title: 'QA the fix',
        status: 'review',
        intent: 'test',
        ownerRole: 'tester',
        ticketId: 'SHGHL-9',
        testerSession: 'tester-1',
        report: { summary: 'QA PASS', at: 1, read: false }
      })
    ])
    await harness.wiring.start()

    await harness.callTool('tester', 'tester-1', 'office_test_report', { task_id: 't-1', verdict: 'pass', summary: 'All green.' })

    const questions = (JSON.parse(harness.files.get(QUESTIONS_PATH) ?? '{"questions":[]}') as { questions: unknown[] }).questions
    expect(questions).toEqual([])
    expect(readTasks(harness.files)[0]?.status).toBe('done')
  })

  it('D120: Jira import is refused without a guide, then creates backlog tasks once and never duplicates', async () => {
    const harness = setup({ sessions: [tester] })
    await harness.wiring.start()
    await expect(invoke(IPC.officeImportJira, ['ABC-1'], null)).rejects.toThrow('Write a Jira guide in Office setup first.')

    harness.files.set(
      CONFIG_PATH,
      settingsText({ jiraGuide: 'Read with jira-cli.', workflow: { ...defaultOfficeSettingsFile().workflow, autoStartBacklog: false } })
    )
    await invoke(IPC.officeImportJira, ['ABC-1', 'ABC-2'], null)
    await invoke(IPC.officeImportJira, ['ABC-1'], null)

    const tasks = readTasks(harness.files)
    expect(tasks.map((task) => task.ticketId).sort()).toEqual(['ABC-1', 'ABC-2'])
    expect(tasks.every((task) => task.status === 'backlog')).toBe(true)
  })
})
