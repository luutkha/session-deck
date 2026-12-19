// The Office MCP tool the workflow reviewer reports with (D120, D121, D122): office_review_report. Only the
// reviewer the workflow names may call it, and a blocking finding is what sends the work back to the developer.

import { isAdvisorRole, OFFICE_REVIEW_SEVERITIES } from '../../../shared/officeTypes'
import type { McpTool } from '../../jarvis/mcpProtocol'
import { clip, schema, text } from '../../jarvis/toolArgs'
import type { OfficeCaller, OfficeToolDeps } from '../officeContract'
import type { ReviewVerdict } from './args'
import { reviewFilesArg, reviewFindingsArg, reviewVerdictArg } from './args'
import {
  REVIEW_FILE_NOTE_MAX,
  REVIEW_FILE_PATH_MAX,
  REVIEW_FILES_MAX,
  REVIEW_FINDINGS_MAX,
  REVIEW_FINDING_NOTE_MAX,
  REVIEW_SUMMARY_MAX,
  TEST_NOTE_MAX
} from './limits'
import { requireTask, taskIsOnHold } from './taskHelpers'

/**
 * D120: the workflow reviewer records its verdict on the developer's diff. Only that adviser gets the tool (see
 * withReviewTool); the verdict also satisfies office_set_task_status's reviewer gate.
 */
export function reviewReportTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_review_report',
    description:
      'Records your review of the developer\'s diff for a task: verdict "approve" or "changes", a summary of what you checked, and optionally a verdict and note per file. You may also list "findings" (path, severity blocking/should/minor, note): with findings, the effective verdict is "changes" only when at least one finding is blocking, whatever verdict you passed. Use it only when your role is the workflow reviewer; the task must have a developer, must not be done/cancelled and must not be on hold. An approve satisfies the reviewer requirement for office_set_task_status. The app may act on the verdict by itself (send changes back to the developer); otherwise the Tech Lead is told. Click the diff in your session first; never edit the code.',
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task whose developer diff you reviewed.' },
        verdict: { type: 'string', enum: ['approve', 'changes'], description: 'approve, or changes when the developer must fix it.' },
        summary: { type: 'string', description: `What you checked and why (up to ${REVIEW_SUMMARY_MAX} characters).` },
        files: {
          type: 'array',
          maxItems: REVIEW_FILES_MAX,
          description: `Per-file notes (optional; up to ${REVIEW_FILES_MAX}).`,
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: `The file path (up to ${REVIEW_FILE_PATH_MAX} characters).` },
              verdict: { type: 'string', enum: ['ok', 'change'], description: 'ok, or change when this file needs work.' },
              note: { type: 'string', description: `One line on the file (up to ${REVIEW_FILE_NOTE_MAX} characters).` }
            },
            required: ['path', 'verdict', 'note'],
            additionalProperties: false
          }
        },
        findings: {
          type: 'array',
          maxItems: REVIEW_FINDINGS_MAX,
          description: `Findings with a severity (optional; up to ${REVIEW_FINDINGS_MAX}). Only a blocking one makes the verdict "changes".`,
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: `The file path (up to ${REVIEW_FILE_PATH_MAX} characters).` },
              severity: {
                type: 'string',
                enum: [...OFFICE_REVIEW_SEVERITIES],
                description: 'blocking sends the work back; should and minor are notes.'
              },
              note: { type: 'string', description: `One line on the finding (up to ${REVIEW_FINDING_NOTE_MAX} characters).` }
            },
            required: ['path', 'severity', 'note'],
            additionalProperties: false
          }
        }
      },
      ['task_id', 'verdict', 'summary']
    ),
    run: async (args) => {
      const reviewer = deps.reviewer()
      const by = isAdvisorRole(caller.role) ? caller.role : undefined
      // D121: the flow's review steps are listed too; absent means only the workflow reviewer may review.
      const reviewerRoles = deps.reviewerRoles?.()
      const mayReview =
        by !== undefined &&
        (reviewerRoles !== undefined ? reviewerRoles.includes(by) : reviewer !== '' && by === reviewer)
      if (!mayReview || by === undefined) {
        throw new Error(
          `Only the workflow reviewer may record a review${reviewer === '' ? ' (none is set)' : ` (${reviewer})`}.`
        )
      }
      const taskId = text(args, 'task_id').trim()
      const verdict = reviewVerdictArg(args)
      const summary = text(args, 'summary').trim()
      if (summary.length > REVIEW_SUMMARY_MAX) {
        throw new Error(`"summary" must be at most ${REVIEW_SUMMARY_MAX} characters.`)
      }
      const files = reviewFilesArg(args)
      const findings = reviewFindingsArg(args)
      // D122: with findings, only a blocking one sends the work back; without them the passed verdict stands.
      const effective: ReviewVerdict =
        findings === undefined
          ? verdict
          : findings.some((finding) => finding.severity === 'blocking')
            ? 'changes'
            : 'approve'
      const task = await requireTask(deps, taskId)
      // D121: the person's flow decides which adviser reviews now; any other listed reviewer waits its turn.
      const expected = deps.expectedReviewer?.(task) ?? (reviewer === '' ? undefined : reviewer)
      if (expected !== undefined && by !== expected) {
        throw new Error(`Task ${task.id} waits for ${deps.template(expected).title}'s review, not yours.`)
      }
      if (task.developerSession === undefined) {
        throw new Error(`Task ${task.id} has no developer work to review yet.`)
      }
      if (task.status === 'done' || task.status === 'cancelled') {
        throw new Error(`Task ${task.id} is ${task.status}; there is nothing to review.`)
      }
      if (await taskIsOnHold(deps, task)) {
        throw new Error(`Task ${task.id} is on hold until the real person answers; review it after the answers.`)
      }
      const label = effective === 'approve' ? 'APPROVE' : 'CHANGES'
      const updated = await deps.tasks.update(task.id, {
        review: {
          verdict: effective,
          summary,
          at: Date.now(),
          by,
          ...(files !== undefined ? { files } : {}),
          ...(findings !== undefined ? { findings } : {})
        },
        note: `Reviewed by ${deps.template(by).title}: ${label} — ${clip(summary, TEST_NOTE_MAX)}`
      })
      // D120: the app's flow may send a "changes" verdict straight back to the developer.
      let flowText = ''
      let flowHandled = false
      if (deps.flowEvent !== undefined) {
        try {
          const outcome = await deps.flowEvent({ kind: 'review-verdict', taskId: task.id, verdict: effective, summary })
          if (outcome.handled) {
            flowHandled = true
            flowText = outcome.text
          }
        } catch {
          // A broken flow must not lose the review; fall back to telling the Tech Lead.
        }
      }
      let told = false
      if (!flowHandled) {
        const lead = deps.techLeadSession()
        if (lead !== undefined) {
          try {
            await deps.sendStep(
              task.id,
              lead,
              'Review verdict',
              `[Office] Review of ${task.id}: ${label} — ${summary}`
            )
            told = true
          } catch {
            // A failed send must not fail the review.
          }
        }
      }
      deps.log('office_review_report', `${caller.role} ${label} ${task.id}`, task.id)
      // D122: say when the findings decided the verdict instead of the passed one.
      const verdictNote =
        effective === verdict
          ? ''
          : effective === 'changes'
            ? ' The verdict is CHANGES because a finding is blocking.'
            : ' The verdict is APPROVE because no finding is blocking.'
      if (flowHandled) {
        return `Recorded review of task ${updated.id}: ${label}.${verdictNote}${flowText.length > 0 ? ` ${flowText}` : ''}`
      }
      return told
        ? `Recorded review of task ${updated.id}: ${label}.${verdictNote} The Tech Lead was told.`
        : `Recorded review of task ${updated.id}: ${label}.${verdictNote}`
    }
  }
}
