// The Office MCP tools for the Tester (D103, D114, D117, D120, D122): office_request_test and office_test_report.
// The verdict needs proof and names the dispatch it answers, so an older Tester cannot close a newer attempt.

import { OFFICE_COMMAND_OUTPUT_MAX } from '../../../shared/officeTypes'
import type { McpTool } from '../../jarvis/mcpProtocol'
import { clip, optionalText, schema, text } from '../../jarvis/toolArgs'
import type { OfficeCaller, OfficeToolDeps } from '../officeContract'
import {
  attemptArg,
  commandRunsArg,
  criterionResultsArg,
  requireCurrentAttempt,
  testVerdictArg
} from './args'
import {
  COMMAND_MAX,
  CRITERION_NOTE_MAX,
  PARENT_HOLD_SKIP,
  TEST_EVIDENCE_MAX,
  TEST_NOTE_MAX,
  TEST_SUMMARY_MAX,
  TEST_SUMMARY_SAVED_MAX,
  TEST_VERDICTS
} from './limits'
import { requireTask, taskIsOnHold, testRequestPrompt } from './taskHelpers'
import { ensureCallerOwnsTesterTask } from './testerClaim'

export function requestTestTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_request_test',
    description:
      'Asks the Tester to test a task a developer worked on: it receives the task, its acceptance criteria, the developer\'s folder and its latest reports, runs the project\'s tests there and reports a pass/fail verdict with office_test_report. The task must have a developer and must not be on hold for the real person. Use it before closing the task when the workflow requires a passing test, and whenever the change deserves a real check.',
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task to test.' },
        instructions: { type: 'string', description: 'What the Tester should focus on, in your words (optional).' }
      },
      ['task_id']
    ),
    run: async (args) => {
      const taskId = text(args, 'task_id').trim()
      const instructions = optionalText(args, 'instructions')?.trim()
      const task = await requireTask(deps, taskId)
      if (task.developerSession === undefined) {
        throw new Error(`Task ${task.id} has no developer work to test yet.`)
      }
      // Same hold as office_assign: the person's answer may change what is being tested.
      if (await taskIsOnHold(deps, task)) {
        throw new Error(
          `Task ${task.id} is pending the real person's answer; resume it with office_resume_task before requesting a test.`
        )
      }

      // A rejection here is the real reason (e.g. the Tester is switched off), so it is passed on as it is.
      const tester = await deps.ensureTester(task)
      const folder = deps.developerFolder(task.developerSession)
      if (folder === undefined) throw new Error("The developer's folder is not known.")

      // D120: the test request is a dispatch too, so its verdict names the attempt.
      const attempt = (task.attempt ?? 0) + 1
      await deps.sendStep(
        task.id,
        tester.sessionId,
        'Test request to Tester',
        testRequestPrompt(task, folder, instructions, attempt)
      )
      await deps.tasks.update(task.id, {
        note: 'Test requested from the Tester',
        attempt,
        ...(tester.created ? { testerSession: tester.sessionId } : {})
      })
      deps.log('office_request_test', `${caller.role} asked ${tester.name} to test ${task.id} (attempt ${attempt})`, task.id)
      return `Asked ${tester.name} to test task ${task.id}; the verdict will arrive with office_test_report.`
    }
  }
}

/**
 * Builds the Reports-inbox markdown for a Tester verdict. Keeps an existing heading; otherwise adds a QA title line.
 */
export function qaReportMarkdown(
  task: { readonly title: string; readonly ticketId?: string },
  label: string,
  summary: string
): string {
  const trimmed = summary.trim()
  if (trimmed.startsWith('#')) return trimmed
  const subject = task.ticketId?.trim().length ? task.ticketId.trim() : task.title
  return `# QA ${subject}: ${label}\n\n${trimmed}`
}

export function testReportTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_test_report',
    description:
      'Reports the Tester\'s verdict on a task: "pass" or "fail" plus the evidence (what you ran and what happened). Each command may carry its output (the last lines it printed, kept to the last 2000 characters); a PASS on a task with a repo needs at least one command with a non-empty output as proof. The verdict is saved on the task and the Tech Lead (or PM for test-only) is told what to do next. For a test-only task you own, the summary is also written to the Reports inbox; a PASS with a ticket id auto-raises a Question-hub confirm asking whether to post the Jira QA comment (never ask that in your session). A failed verdict means the developer should fix it and the task be tested again. Use the exact commands you ran and the real failures; never edit code or commit.',
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task you tested.' },
        verdict: { type: 'string', enum: [...TEST_VERDICTS], description: 'pass when every acceptance criterion holds, otherwise fail.' },
        summary: {
          type: 'string',
          description: `The evidence: commands run, what passed, what failed (test name, message, how to reproduce). Up to ${TEST_SUMMARY_MAX} characters.`
        },
        attempt: {
          type: 'integer',
          minimum: 1,
          description: 'The dispatch attempt named in the test request (optional; a newer request makes this verdict stale).'
        },
        criteria: {
          type: 'array',
          maxItems: TEST_EVIDENCE_MAX,
          description: `One result per acceptance criterion (optional; up to ${TEST_EVIDENCE_MAX}). A pass needs every criterion present and passing.`,
          items: {
            type: 'object',
            properties: {
              index: { type: 'integer', minimum: 0, description: '0-based index into the task acceptance list.' },
              pass: { type: 'boolean', description: 'Whether the criterion held.' },
              note: { type: 'string', description: `Short evidence (up to ${CRITERION_NOTE_MAX} characters).` }
            },
            required: ['index', 'pass'],
            additionalProperties: false
          }
        },
        commands: {
          type: 'array',
          maxItems: TEST_EVIDENCE_MAX,
          description: `The commands you ran and their exit codes (optional; up to ${TEST_EVIDENCE_MAX}). A pass on a task with a repo needs at least one command output.`,
          items: {
            type: 'object',
            properties: {
              command: { type: 'string', description: `The exact command (up to ${COMMAND_MAX} characters).` },
              exitCode: { type: 'integer', description: 'Its exit code.' },
              output: {
                type: 'string',
                description: `The last lines the command printed (optional; kept to the last ${OFFICE_COMMAND_OUTPUT_MAX} characters).`
              }
            },
            required: ['command', 'exitCode'],
            additionalProperties: false
          }
        }
      },
      ['task_id', 'verdict', 'summary']
    ),
    run: async (args) => {
      const taskId = text(args, 'task_id').trim()
      const verdict = testVerdictArg(args)
      const summary = text(args, 'summary').trim()
      if (summary.length > TEST_SUMMARY_MAX) {
        throw new Error(`"summary" must be at most ${TEST_SUMMARY_MAX} characters.`)
      }
      const attempt = attemptArg(args)
      const criteria = criterionResultsArg(args)
      const commands = commandRunsArg(args)
      let task = await requireTask(deps, taskId)
      task = await ensureCallerOwnsTesterTask(caller, task, deps)
      if (task.testerSession !== undefined && task.testerSession !== caller.sessionId) {
        throw new Error(`Task ${task.id} is bound to another Tester session.`)
      }
      requireCurrentAttempt(task, attempt)
      // D122: a pass on a task with a repo must rest on real command output, not only a summary.
      if (verdict === 'pass' && task.repoId !== undefined) {
        const withOutput = (commands ?? []).some((run) => run.output !== undefined && run.output.trim().length > 0)
        if (!withOutput) {
          throw new Error(
            'A pass on a task with a repo needs the output of at least one command as proof: rerun the tests and call office_test_report again with commands[].output filled in.'
          )
        }
      }
      // D120: a pass must cover every criterion the task named; a missing or failing one is not a pass.
      const acceptance = task.acceptance ?? []
      if (verdict === 'pass' && acceptance.length > 0) {
        const results = criteria ?? []
        const missing = acceptance
          .map((_, index) => index)
          .filter((index) => !results.some((result) => result.index === index && result.pass))
        if (missing.length > 0) {
          throw new Error(
            `A pass needs every acceptance criterion passing: missing/failing ${missing.map((index) => `#${String(index)}`).join(', ')}.`
          )
        }
      }
      const label = verdict === 'pass' ? 'PASS' : 'FAIL'
      const testOnlyOwned = task.intent === 'test' && task.ownerRole === 'tester'
      const ticketId = task.ticketId?.trim()
      // D120: absent = Jira is on (old configs keep D114); false = no Jira guide, so no go question.
      const jiraOn = deps.jiraEnabled === undefined ? true : deps.jiraEnabled() !== false
      const askJiraGo =
        testOnlyOwned && verdict === 'pass' && ticketId !== undefined && ticketId.length > 0 && jiraOn
      let updated = await deps.tasks.update(task.id, {
        test: {
          verdict,
          summary: summary.slice(0, TEST_SUMMARY_SAVED_MAX),
          at: Date.now(),
          ...(criteria !== undefined ? { criteria } : {}),
          ...(commands !== undefined ? { commands } : {})
        },
        note: `Tested by Tester: ${label} — ${clip(summary, TEST_NOTE_MAX)}`,
        // Test-only: pass → review (or pending-question after the Jira go ask); fail stays in progress for a retest.
        ...(testOnlyOwned
          ? {
              status: verdict === 'pass' ? 'review' : 'in-progress',
              ...(verdict === 'pass' ? { stuck: null } : {})
            }
          : {})
      })

      // D114: test-only verdicts land in the Reports inbox so the person sees the evidence without a Tech Lead close.
      let reportSaved = false
      if (testOnlyOwned) {
        try {
          await deps.saveReport(task.id, qaReportMarkdown(task, label, summary))
          reportSaved = true
          const refreshed = await deps.tasks.get(task.id)
          if (refreshed !== undefined) updated = refreshed
        } catch {
          // A failed inbox write must not drop the verdict itself.
        }
      }

      // D121: the person's flow may take a test-only PASS on itself. The verdict and the inbox write are saved by now,
      // so a handled flow skips the Jira-go question and the no-Jira close below.
      let flowText = ''
      let flowHandled = false
      if (testOnlyOwned && verdict === 'pass' && deps.flowEvent !== undefined) {
        try {
          const outcome = await deps.flowEvent({ kind: 'test-verdict', taskId: task.id, verdict, summary })
          if (outcome.handled) {
            flowHandled = true
            flowText = outcome.text
          }
        } catch {
          // A broken flow must not lose the verdict; fall back to the D114/D120 logic.
        }
      }

      let jiraHubNote = ''
      if (!flowHandled && askJiraGo && ticketId !== undefined) {
        try {
          const raised = await deps.questions.raiseBatch({
            task: task.id,
            askedBy: caller.role,
            context: `Tester filed PASS for ${ticketId}. The QA report is in the Reports inbox. Posting a Jira QA comment needs your go.`,
            questions: [
              {
                text: `Post the QA comment to Jira for ${ticketId}?`,
                kind: 'confirm',
                recommended: 'yes'
              }
            ]
          })
          const questionId = raised[0]?.id ?? 'question'
          updated = await deps.tasks.update(task.id, {
            status: 'pending-question',
            note: `Question ${questionId} raised to the Question hub: Post the QA comment to Jira for ${ticketId}?`
          })
          const parent = task.parentId === undefined ? undefined : await deps.tasks.get(task.parentId)
          if (parent !== undefined && !PARENT_HOLD_SKIP.includes(parent.status)) {
            await deps.tasks.update(parent.id, {
              status: 'pending-question',
              note: `On hold: sub-task ${task.id} waits for your answers`
            })
          }
          jiraHubNote =
            ' Question hub is waiting for go to post the Jira QA comment — do not ask in your session; when the answer is yes, post with your QA Jira recipes; when no, leave it unposted.'
        } catch {
          jiraHubNote =
            ' Could not raise the Jira go question; call office_raise_question with kind confirm yourself.'
        }
      }

      // D120: with no Jira guide a test-only PASS needs no go question, so a saved report closes the task at once.
      let closedNoJira = false
      if (!flowHandled && testOnlyOwned && verdict === 'pass' && !jiraOn && reportSaved) {
        updated = await deps.tasks.update(task.id, {
          status: 'done',
          note: 'Closed: test-only PASS, report in the Reports inbox'
        })
        closedNoJira = true
      }

      deps.log('office_test_report', `${caller.role} reported ${label} on ${task.id}`, task.id)
      // D120: the app's flow may send a build task's verdict on by itself; when it did, the Tech Lead is not woken.
      if (!testOnlyOwned && deps.flowEvent !== undefined) {
        try {
          const outcome = await deps.flowEvent({ kind: 'test-verdict', taskId: task.id, verdict, summary })
          if (outcome.handled) {
            flowHandled = true
            flowText = outcome.text
          }
        } catch {
          // A broken flow must not lose the verdict; fall back to telling the Tech Lead.
        }
      }
      const notifySession = testOnlyOwned
        ? deps.pmSession() ?? deps.techLeadSession()
        : deps.techLeadSession()
      let told = false
      if (!flowHandled && !closedNoJira && notifySession !== undefined) {
        const next =
          verdict === 'fail'
            ? testOnlyOwned
              ? 'Retest after the fix, or re-route if this needs a developer.'
              : 'Send the failures to the developer and request a new test after the fix.'
            : askJiraGo
              ? 'PASS is in the Reports inbox; Waiting for you on whether to post the Jira QA comment.'
              : testOnlyOwned
                ? reportSaved
                  ? 'Test-only PASS is in the Reports inbox and in review; close it when you are satisfied.'
                  : 'Test-only task is in review; close it when you are satisfied.'
                : 'You may close the task when everything else is done.'
        try {
          await deps.sendStep(
            task.id,
            notifySession,
            'Tester verdict',
            `[Office] Tester verdict on ${task.id}: ${label}\n${summary}\n${next}`
          )
          told = true
        } catch {
          // A failed send must not fail the report.
        }
      }
      const hubBits = [
        reportSaved ? ' Reports inbox updated.' : '',
        closedNoJira ? ' Test-only PASS closed the task; the report is in the Reports inbox.' : '',
        jiraHubNote,
        !askJiraGo && !closedNoJira && testOnlyOwned && verdict === 'pass'
          ? ' Any other human decision still needs office_raise_question.'
          : ''
      ].join('')
      if (flowHandled) {
        return `Recorded task ${updated.id}: ${label}.${flowText.length > 0 ? ` ${flowText}` : ''}`
      }
      return told
        ? `Recorded task ${updated.id}: ${label}. The office was told.${hubBits}`
        : `Recorded task ${updated.id}: ${label}.${hubBits}`
    }
  }
}
