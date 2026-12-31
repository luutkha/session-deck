// The Office MCP tools for the tasks themselves (D101, D102, D104, D105, D117, D119, D120): the list, the read, the
// creation, the status, the plan and the resume. The caller's role decides which of them a session may call.

import type { OfficeTaskStatus } from '../../../shared/officeTypes'
import {
  OFFICE_ACCEPTANCE_MAX,
  OFFICE_CRITERION_MAX,
  OFFICE_SCOPE_ITEM_MAX,
  OFFICE_SCOPE_MAX
} from '../../../shared/officeTypes'
import type { McpTool } from '../../jarvis/mcpProtocol'
import { clip, optionalText, schema, text } from '../../jarvis/toolArgs'
import type { OfficeCaller, OfficeToolDeps } from '../officeContract'
import {
  acceptanceArg,
  dependsOnArg,
  lessonsArg,
  repoIdsArg,
  repoIdsText,
  scopeArg,
  taskStatusArg
} from './args'
import {
  ANSWER_TEXT_MAX,
  LESSON_MAX,
  LESSONS_MAX,
  LOG_TEXT_MAX,
  PLAN_MARKDOWN_MAX,
  REPORT_MARKDOWN_MAX,
  TASK_STATUSES
} from './limits'
import {
  blockedBy,
  hasReviewNote,
  latestAnswerFor,
  requireTask,
  taskIsOnHold,
  taskLine,
  taskRepos
} from './taskHelpers'
import { ensureCallerOwnsTesterTask } from './testerClaim'

export function listTasksTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_list_tasks',
    description:
      'Lists the office tasks in one line each: id, status, title, priority, parent task, the repos of a task that spans several, whether it is on hold, its pause and its reason, its GitHub issue, whether the test is stale, and the developer working on it. Backlog tasks are listed too, so you can read what the person saved for later. Use it to see what the office is doing; it reads the shared task store, so it is the same for every role.',
    inputSchema: schema({}),
    run: async () => {
      const tasks = await deps.tasks.list()
      deps.log('office_list_tasks', `${caller.role} listed ${tasks.length} tasks`)
      if (tasks.length === 0) return 'No tasks.'
      const names = new Map(deps.listDevelopers().map((developer) => [developer.sessionId, developer.name]))
      const lines: string[] = []
      for (const task of tasks) {
        lines.push(taskLine(names, task, await taskIsOnHold(deps, task), blockedBy(task, tasks)))
      }
      return lines.join('\n')
    }
  }
}

export function getTaskTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_get_task',
    description:
      'Reads one task in full, read-only: id, title, status, intent, ticket, the branch or commit a test-only task tests, the repos by name, the owner role, the parent, the whole description, the last 10 notes, the Tester verdict, the acceptance criteria and their latest results, the review verdict, the PR (url, state, checks), the plan status and the report summary. Use it for the task you are asked about (office_ask names it), or before deciding the next step. Works for every role.',
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task id to read.' }
      },
      ['task_id']
    ),
    run: async (args) => {
      const task = await requireTask(deps, text(args, 'task_id').trim())
      deps.log('office_get_task', `${caller.role} read ${task.id}`, task.id)
      const repos = taskRepos(task)
      const repoNames = repos.map((id) => deps.repos().find((repo) => repo.id === id)?.name ?? id)
      const notes = task.notes.slice(-10)
      const lines = [
        `Task ${task.id}: ${task.title}`,
        `Status: ${task.status}`,
        `Intent: ${task.intent ?? 'none'}`,
        `Ticket: ${task.ticketId ?? 'none'}`,
        `Test ref: ${task.testRef ?? 'none'}`,
        `Repos: ${repoNames.length === 0 ? 'none' : repoNames.join(', ')}`,
        `Owner: ${task.ownerRole ?? 'none'}`,
        `Parent: ${task.parentId ?? 'none'}`,
        // D121: the tool knows the route id, not its name, so the line stays short.
        ...(task.flowRouteId !== undefined
          ? [`Flow: ${task.flowRouteId} step ${String((task.flowStep ?? 0) + 1)}`]
          : []),
        'Description:',
        task.description,
        `Last notes (${notes.length} of ${task.notes.length}):`,
        ...(notes.length === 0 ? ['- none'] : notes.map((note) => `- ${note}`)),
        `Test: ${task.test === undefined ? 'none' : `${task.test.verdict} — ${task.test.summary}`}`,
        `Plan: ${task.plan?.status ?? 'none'}`,
        `Report: ${task.report?.summary ?? 'none'}`
      ]
      // D120: the criteria, their last results, the review and the PR are what the person checks before a close.
      if (task.acceptance !== undefined && task.acceptance.length > 0) {
        lines.push('Acceptance:', ...task.acceptance.map((criterion, index) => `- ${String(index + 1)}. ${criterion}`))
      }
      if (task.test?.criteria !== undefined && task.test.criteria.length > 0) {
        lines.push(
          'Criteria results:',
          ...task.test.criteria.map(
            (result) => `- #${String(result.index)} ${result.pass ? 'pass' : 'fail'}${result.note.length > 0 ? `: ${result.note}` : ''}`
          )
        )
      }
      if (task.review !== undefined) {
        lines.push(`Review: ${task.review.verdict} by ${task.review.by} — ${task.review.summary}`)
      }
      if (task.pr !== undefined) {
        const failing = task.pr.failing === undefined ? '' : ` (failing: ${task.pr.failing.join(', ')})`
        lines.push(`PR: ${task.pr.url}, ${task.pr.state}, checks ${task.pr.checks}${failing}`)
      }
      return lines.join('\n')
    }
  }
}

export function createTaskTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_create_task',
    description:
      'Creates a developer task with a title and a description (goal, acceptance criteria, files or area it touches). It starts in "planning"; assign it with office_assign when a developer is ready. Optionally name the parent task this sub-task belongs to, the repo it is about (repo_id; the parent\'s repo is used by default) or every repo it spans (repo_ids; repo_id, when given, must be one of them and comes first), the tasks it depends on, the acceptance criteria the Tester must check (acceptance), and the files the sub-task will touch (scope: paths or globs, up to 20); a sub-task without a repo_id or repo_ids inherits its parent\'s repos, and the task cannot be assigned until its dependencies are done. Returns the new task id.',
    inputSchema: schema(
      {
        title: { type: 'string', description: 'Short task title.' },
        description: { type: 'string', description: 'What to build, its acceptance criteria and what it touches.' },
        parent_id: { type: 'string', description: 'The user task this sub-task belongs to (optional).' },
        repo_id: { type: 'string', description: 'The repo id the task is about (optional; defaults to the parent\'s repo).' },
        repo_ids: {
          type: 'array',
          description:
            'Every repo id the task spans when it needs several (optional; repo_id, when given, must be one of them and comes first). Each developer then needs a repo_id of its own.',
          items: { type: 'string' }
        },
        depends_on: {
          type: 'array',
          description: 'Task ids that must be done before this one may be assigned (optional).',
          items: { type: 'string' }
        },
        acceptance: {
          type: 'array',
          maxItems: OFFICE_ACCEPTANCE_MAX,
          description: `The acceptance criteria the Tester checks (optional; up to ${OFFICE_ACCEPTANCE_MAX}, ${OFFICE_CRITERION_MAX} characters each).`,
          items: { type: 'string' }
        },
        scope: {
          type: 'array',
          maxItems: OFFICE_SCOPE_MAX,
          description: `The files this sub-task will touch (optional; up to ${OFFICE_SCOPE_MAX} paths or globs, ${OFFICE_SCOPE_ITEM_MAX} characters each).`,
          items: { type: 'string' }
        }
      },
      ['title', 'description']
    ),
    run: async (args) => {
      const title = text(args, 'title').trim()
      const description = text(args, 'description').trim()
      const parentId = optionalText(args, 'parent_id')?.trim()
      const requestedRepoId = optionalText(args, 'repo_id')?.trim()
      const dependsOn = await dependsOnArg(args, deps)
      const acceptance = acceptanceArg(args)
      const scope = scopeArg(args)
      const parent = parentId === undefined ? undefined : await requireTask(deps, parentId)
      const repos = deps.repos()
      const requestedRepoIds = repoIdsArg(args, repos)

      if (requestedRepoId !== undefined && !repos.some((repo) => repo.id === requestedRepoId)) {
        throw new Error(`No repo with id ${requestedRepoId}; choose one of ${repoIdsText(repos)}.`)
      }
      if (requestedRepoId !== undefined && requestedRepoIds !== undefined && !requestedRepoIds.includes(requestedRepoId)) {
        throw new Error(`repo_id ${requestedRepoId} must be one of repo_ids (${requestedRepoIds.join(', ')}).`)
      }

      // D106: a task may span several repos; repoId stays the first so every older reader keeps its repo.
      let repoIds = requestedRepoIds
      if (repoIds !== undefined && requestedRepoId !== undefined) {
        repoIds = [requestedRepoId, ...repoIds.filter((id) => id !== requestedRepoId)]
      }
      let repoId = requestedRepoId ?? repoIds?.[0]
      // A sub-task works on its parent's repos unless the Tech Lead names its own.
      if (repoId === undefined && repoIds === undefined) {
        repoId = parent?.repoId ?? parent?.repoIds?.[0]
        repoIds = parent?.repoIds
      }

      const task = await deps.tasks.create({
        title,
        description,
        origin: 'techlead',
        ...(parentId !== undefined ? { parentId } : {}),
        ...(repoId !== undefined ? { repoId } : {}),
        ...(repoIds !== undefined ? { repoIds } : {}),
        ...(dependsOn !== undefined ? { dependsOn } : {}),
        ...(acceptance !== undefined ? { acceptance } : {}),
        ...(scope !== undefined ? { scope } : {})
      })
      deps.log('office_create_task', `${caller.role} created ${task.id}: ${clip(title, LOG_TEXT_MAX)}`, task.id)
      const blocked = blockedBy(task, await deps.tasks.list())
      return blocked.length === 0
        ? `Created task ${task.id} (${task.status}).`
        : `Created task ${task.id} (${task.status}); blocked by ${blocked.length}: ${blocked.join(', ')}.`
    }
  }
}

/** Statuses the PM may set: close or cancel after review; everything else stays with Tech Lead. */
export const PM_TASK_STATUSES: readonly OfficeTaskStatus[] = ['done', 'cancelled']

export function setTaskStatusTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  const pmOnly = caller.role === 'pm'
  const allowedStatuses = pmOnly ? PM_TASK_STATUSES : TASK_STATUSES
  return {
    name: 'office_set_task_status',
    description: pmOnly
      ? 'Sets a task to "done" or "cancelled" after review. Closing a user-submitted task needs a report unless the Reports inbox already has one (e.g. from office_test_report). While the task is on hold for the real person\'s answers only "cancelled" can be set.'
      : `Sets a task's status directly (${TASK_STATUSES.join(', ')}) and optionally adds a note. Closing a task the user submitted ("done") needs a report (markdown: summary, what changed, branches/worktrees and files, tests run, follow-ups) unless the Reports inbox already has one, and, when the workflow names a reviewer, a saved office_review_report approve (or a note starting "Reviewed by <role>: "). When the workflow requires a test before done, a task a developer worked on also needs a passing Tester verdict (office_request_test). When closing, pass lessons (up to ${LESSONS_MAX} short lines of ${LESSON_MAX} characters): durable commands, conventions and gotchas for future tasks, saved to the project memory. While the task is on hold for the real person's answers only "cancelled" can be set. The backlog cannot be set with this tool: only the person moves a task to the backlog, and a task in the backlog can only be cancelled. "pending-question" cannot be set by hand; raise a question instead.`,
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task id.' },
        status: { type: 'string', enum: [...allowedStatuses], description: 'The new status.' },
        note: { type: 'string', description: 'Short note added to the task log (optional).' },
        report: {
          type: 'string',
          description:
            'Completion report for a task the user submitted (required with "done" unless the task already has a Reports-inbox entry): markdown with the summary, what changed, branches/worktrees and files, tests run and follow-ups (optional otherwise).'
        },
        lessons: {
          type: 'array',
          maxItems: LESSONS_MAX,
          description: `Durable lessons for future tasks when closing (optional): commands, conventions, gotchas. Up to ${LESSONS_MAX}, ${LESSON_MAX} characters each.`,
          items: { type: 'string' }
        }
      },
      ['task_id', 'status']
    ),
    run: async (args) => {
      const taskId = text(args, 'task_id').trim()
      // D105: the backlog is the person's own shelf, so a model may never put a task there.
      if (text(args, 'status').trim() === 'backlog') {
        throw new Error('Only the person moves a task to the backlog.')
      }
      const statusRaw = text(args, 'status').trim()
      if (pmOnly && !(PM_TASK_STATUSES as readonly string[]).includes(statusRaw)) {
        throw new Error('PM may only set status to done or cancelled.')
      }
      const status = taskStatusArg(args)
      const note = optionalText(args, 'note')?.trim()
      const report = optionalText(args, 'report')?.trim()
      const lessons = lessonsArg(args)
      const task = await requireTask(deps, taskId)

      // D105: nobody works a backlog task, so cancelling it is the only change an Office session may make.
      if (task.status === 'backlog' && status !== 'cancelled') {
        throw new Error(`Task ${task.id} is in the backlog; only "cancelled" can be set until the person starts it.`)
      }

      // Cancel stays possible on hold: the person may decide the work is no longer wanted before answering.
      if (status !== 'cancelled' && (await taskIsOnHold(deps, task))) {
        throw new Error(`Task ${task.id} is on hold until the real person answers; only "cancelled" can be set until then.`)
      }

      if (status === 'done') {
        // D103: the workflow may require the Tester's verdict on any task a developer worked on.
        if (deps.testBeforeDone() && task.developerSession !== undefined && task.test?.verdict !== 'pass') {
          throw new Error(`Task ${task.id} needs a passing test from the Tester first: use office_request_test.`)
        }

        const reviewer = deps.reviewer()
        // The review note may arrive in this same call (close and record together) or in an earlier one.
        // D120: a saved approve verdict from the reviewer satisfies the gate just like the note.
        const notes = note === undefined ? task.notes : [...task.notes, note]
        if (reviewer !== '' && !hasReviewNote(notes) && task.review?.verdict !== 'approve') {
          throw new Error(
            `Task ${task.id} must be reviewed by ${reviewer} before it is done: ask ${reviewer} with office_ask, then record the review with office_review_report or office_set_task_status note "Reviewed by ${reviewer}: ...".`
          )
        }

        if (task.origin === 'user') {
          const hasExistingReport = task.report !== undefined
          if ((report === undefined || report.length === 0) && !hasExistingReport) {
            throw new Error(
              'A task the user submitted needs a report: pass "report" with a markdown summary, what changed, the branches/worktrees and files, the tests run and the follow-ups.'
            )
          }
          if (report !== undefined && report.length > REPORT_MARKDOWN_MAX) {
            throw new Error(`A task the user submitted needs a report: "report" must be at most ${REPORT_MARKDOWN_MAX} characters.`)
          }
        }
      }

      // D119: one cancel path for the window and every tool: it withdraws open questions, cancels sub-tasks and stops
      // the sessions, so the tool never patches the status itself (the note is dropped: cancelTask owns the wording).
      if (status === 'cancelled') {
        await deps.cancelTask(task.id, caller.role)
        deps.log('office_set_task_status', `${caller.role} cancelled ${task.id}`, task.id)
        return `Task ${task.id} is now cancelled.`
      }

      const updated = await deps.tasks.update(task.id, { status, ...(note !== undefined ? { note } : {}) })
      // The report belongs to tasks the person submitted; skip rewrite when the Reports inbox already has one and none was passed.
      if (status === 'done' && task.origin === 'user' && report !== undefined && report.length > 0) {
        await deps.saveReport(task.id, report)
      }
      // D104: the close stands even when the project memory cannot be written; the Tech Lead is told what was lost.
      let lessonsNote = ''
      if (status === 'done' && lessons.length > 0) {
        try {
          await deps.saveLessons(task.id, lessons)
        } catch (error) {
          lessonsNote = ` (lessons not saved: ${error instanceof Error ? error.message : String(error)})`
        }
      }
      deps.log('office_set_task_status', `${caller.role} set ${task.id} to ${status}`, task.id)
      return `Task ${updated.id} is now ${updated.status}.${lessonsNote}`
    }
  }
}

export function submitPlanTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_submit_plan',
    description: `Sends your plan for a task to the real person for approval before any developer is created or assigned for it (the workflow's plan approval). Pass markdown: the approach, the sub-tasks with the files each touches, the advisers you consulted and their notes, and the risks (up to ${PLAN_MARKDOWN_MAX} characters). The task waits while the person approves the plan or asks for changes; office_create_developer and office_assign refuse it until then. Call it once the plan is ready, then stop and wait.`,
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task the plan is for.' },
        plan: {
          type: 'string',
          description: `The plan in markdown: the approach, the sub-tasks with their files, the advisers consulted and their notes, the risks. Up to ${PLAN_MARKDOWN_MAX} characters.`
        }
      },
      ['task_id', 'plan']
    ),
    run: async (args) => {
      const taskId = text(args, 'task_id').trim()
      const plan = text(args, 'plan').trim()
      if (plan.length > PLAN_MARKDOWN_MAX) {
        throw new Error(`"plan" must be at most ${PLAN_MARKDOWN_MAX} characters.`)
      }
      const task = await requireTask(deps, taskId)
      if (task.status === 'done' || task.status === 'cancelled') {
        throw new Error(`Task ${task.id} is ${task.status} and cannot take a plan.`)
      }

      const approvePlan = deps.approvePlan()
      await deps.tasks.update(task.id, {
        // Without the approval switch nobody decides, so the plan must not sit "waiting" on the person's screen.
        plan: { text: plan, at: Date.now(), status: approvePlan ? 'waiting' : 'approved' },
        note: approvePlan ? 'Plan sent for approval' : 'Plan recorded'
      })
      // D102: only a plan the person must decide on is worth a notice and the question sound.
      if (approvePlan) deps.notifyPlan(task.id)
      deps.log('office_submit_plan', `${caller.role} sent the plan for ${task.id}`, task.id)
      return approvePlan
        ? `Plan recorded for task ${task.id}; the office sent it to the person for approval. Stop here and wait: the office will send you their decision.`
        : `Plan recorded for task ${task.id}. No approval is needed in this workflow; you may continue.`
    }
  }
}

export function resumeTaskTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_resume_task',
    description:
      'The office resumes a task automatically once all its answers are in, so you rarely need this. Put a task back in progress yourself when nothing is open (it also works then). Fails while any question for the task is still open. Returns the latest answer for the task, so you can continue from what the person said.',
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The pending task id.' }
      },
      ['task_id']
    ),
    run: async (args) => {
      const taskId = text(args, 'task_id').trim()
      let task = await requireTask(deps, taskId)
      if (await deps.questions.isTaskPending(taskId)) {
        throw new Error(`Task ${taskId} still has an open question; it stays pending the real person's answer.`)
      }

      // D117: a ticket Tester that resumed after hub answers becomes the bound session for later report/test_report.
      if (caller.role === 'tester') {
        task = await ensureCallerOwnsTesterTask(caller, task, deps)
      }
      const updated = await deps.tasks.update(task.id, { status: 'in-progress' })
      const latest = latestAnswerFor(await deps.questions.list(), taskId)
      deps.log('office_resume_task', `${caller.role} resumed ${taskId}`, taskId)
      const claimNote =
        caller.role === 'tester' && updated.testerSession === caller.sessionId
          ? ` Bound Tester session is now ${caller.sessionId}.`
          : ''
      return latest === undefined || latest.answer === undefined
        ? `Task ${updated.id} is back in progress.${claimNote} No answered question was found for it.`
        : `Task ${updated.id} is back in progress.${claimNote} Latest answer for it: ${clip(latest.answer, ANSWER_TEXT_MAX)}`
    }
  }
}
