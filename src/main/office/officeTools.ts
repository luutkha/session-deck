// Office mode (D101): the MCP tools an Office session gets, selected by the caller's role. Every role may ask the
// advisers its template allows and list the tasks; a developer reports on its own task; only the Tech Lead creates,
// assigns and controls tasks, runs developers and raises questions for the real person. All IO comes from
// OfficeToolDeps, so the tools are tested with fakes.
import type { OfficeAdvisorRole, OfficeQuestion, OfficeRole } from '../../shared/officeTypes'
import { ADVISOR_ROLES } from '../../shared/officeTypes'
import type { McpTool } from '../jarvis/mcpProtocol'
import { clip, optionalText, schema, text } from '../jarvis/toolArgs'
import type { OfficeCaller, OfficeTask, OfficeTaskStatus, OfficeToolDeps } from './officeContract'

const ADVISOR_LIST = ADVISOR_ROLES.join(', ')

/** What a developer may report. "done" and "blocked" are mapped: only the Tech Lead closes a task. */
const REPORT_STATUSES = ['in-progress', 'review', 'done', 'blocked'] as const
type ReportStatus = (typeof REPORT_STATUSES)[number]

/** What the Tech Lead may set directly. "pending-question" is set by office_raise_question, never by hand. */
const TASK_STATUSES: readonly OfficeTaskStatus[] = ['planning', 'assigned', 'in-progress', 'review', 'done', 'cancelled']

/**
 * The closing sentence of every assignment. It is the only place a developer learns how to talk to the office, so it
 * names both tools and forbids going to the user.
 */
const REPORT_INSTRUCTION =
  'Report progress and the result with the office_report tool; ask the Tech Lead with office_ask when blocked, never the user.'

const LIST_TITLE_MAX = 120
const LIST_TEXT_MAX = 120
const ANSWER_TEXT_MAX = 1500
const NOTE_QUESTION_MAX = 200
const LOG_TEXT_MAX = 80

function allowedText(allowed: readonly OfficeRole[]): string {
  return allowed.length === 0 ? 'no one' : allowed.join(', ')
}

function advisorRoleArg(args: Readonly<Record<string, unknown>>): OfficeAdvisorRole {
  const role = text(args, 'role').trim()
  if (!(ADVISOR_ROLES as readonly string[]).includes(role)) {
    throw new Error(`"role" must be one of ${ADVISOR_LIST}.`)
  }
  return role as OfficeAdvisorRole
}

function reportStatusArg(args: Readonly<Record<string, unknown>>): ReportStatus {
  const status = text(args, 'status').trim()
  if (!(REPORT_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`"status" must be one of ${REPORT_STATUSES.join(', ')}.`)
  }
  return status as ReportStatus
}

function taskStatusArg(args: Readonly<Record<string, unknown>>): OfficeTaskStatus {
  const status = text(args, 'status').trim()
  if (!(TASK_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`"status" must be one of ${TASK_STATUSES.join(', ')}.`)
  }
  return status as OfficeTaskStatus
}

/** Reads the task first so a failed tool call gives the model one plain message instead of a store/format mix. */
async function requireTask(deps: OfficeToolDeps, taskId: string): Promise<OfficeTask> {
  const task = await deps.tasks.get(taskId)
  if (task === undefined) throw new Error(`No task with id ${taskId}.`)
  return task
}

/** The developer's display name when it is known, else its session id: the line must still identify who works on it. */
function developerNameOf(names: ReadonlyMap<string, string>, sessionId: string): string {
  return names.get(sessionId) ?? sessionId
}

function taskLine(names: ReadonlyMap<string, string>, task: OfficeTask): string {
  const line = `- ${task.id}: ${task.status}, "${clip(task.title, LIST_TITLE_MAX)}"`
  return task.developerSession === undefined
    ? line
    : `${line}, developer ${developerNameOf(names, task.developerSession)}`
}

/** The assignment prompt: everything a developer needs to start, and how to report back. */
function assignmentPrompt(task: OfficeTask, instructions: string | undefined): string {
  const lines = [`[Office] Task ${task.id}: ${task.title}`, '', task.description]
  if (instructions !== undefined) lines.push('', 'Instructions:', instructions)
  lines.push('', REPORT_INSTRUCTION)
  return lines.join('\n')
}

/** The latest answered question for one task (by answer time, not by raise order). */
function latestAnswerFor(questions: readonly OfficeQuestion[], taskId: string): OfficeQuestion | undefined {
  const wanted = taskId.trim().toLowerCase()
  let latest: OfficeQuestion | undefined
  for (const question of questions) {
    if (question.status !== 'answered' || question.task.trim().toLowerCase() !== wanted) continue
    if (latest === undefined || (question.answeredAt ?? 0) >= (latest.answeredAt ?? 0)) latest = question
  }
  return latest
}

function askTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_ask',
    description: `Asks one of the office advisers (${ADVISOR_LIST}) a question and returns their answer. Use it when you need a decision or information from another role before you can continue. Your role's template lists which roles you may ask; asking yourself or a role outside that list fails. The answer is prefixed with the adviser's title.`,
    inputSchema: schema(
      {
        role: { type: 'string', enum: [...ADVISOR_ROLES], description: 'The adviser role to ask.' },
        question: { type: 'string', description: 'The question, with the context the adviser needs to answer it.' }
      },
      ['role', 'question']
    ),
    run: async (args) => {
      const role = advisorRoleArg(args)
      const question = text(args, 'question').trim()
      const allowed = deps.template(caller.role).mayAsk
      if (role === caller.role) {
        throw new Error(`You cannot ask yourself (${caller.role}); ask ${allowedText(allowed)} instead.`)
      }
      if (!allowed.includes(role)) {
        throw new Error(`${caller.role} may not ask ${role}; ask ${allowedText(allowed)} instead.`)
      }

      deps.log('office_ask', `${caller.role} asks ${role}: ${clip(question, LOG_TEXT_MAX)}`)
      const answer = await deps.askRole(role, caller.role, question)
      return `${deps.template(role).title} answers: ${answer.trim()}`
    }
  }
}

function listTasksTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_list_tasks',
    description:
      'Lists the office tasks in one line each: id, status, title and the developer working on it. Use it to see what the office is doing; it reads the shared task store, so it is the same for every role.',
    inputSchema: schema({}),
    run: async () => {
      const tasks = await deps.tasks.list()
      deps.log('office_list_tasks', `${caller.role} listed ${tasks.length} tasks`)
      if (tasks.length === 0) return 'No tasks.'
      const names = new Map(deps.listDevelopers().map((developer) => [developer.sessionId, developer.name]))
      return tasks.map((task) => taskLine(names, task)).join('\n')
    }
  }
}

function reportTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_report',
    description: `Reports progress on the task assigned to you. status is one of ${REPORT_STATUSES.join(', ')}. "done" is recorded as "review" because only the Tech Lead closes a task; "blocked" is recorded as "in-progress" with the note prefixed "BLOCKED: ". The message is added to the task notes and sent to the Tech Lead. Only the developer the task is assigned to may report on it.`,
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task id you were assigned.' },
        status: { type: 'string', enum: [...REPORT_STATUSES], description: 'Your progress on the task.' },
        message: { type: 'string', description: 'What you changed, what you tested, and what is still missing or blocking you.' }
      },
      ['task_id', 'status', 'message']
    ),
    run: async (args) => {
      const taskId = text(args, 'task_id').trim()
      const status = reportStatusArg(args)
      const message = text(args, 'message').trim()
      const task = await requireTask(deps, taskId)
      if (task.developerSession !== caller.sessionId) {
        throw new Error(`Task ${task.id} is not assigned to you (session ${caller.sessionId}).`)
      }

      // blocked still keeps the developer working; done waits for the Tech Lead's review.
      const nextStatus: OfficeTaskStatus = status === 'done' ? 'review' : status === 'blocked' ? 'in-progress' : status
      const note = status === 'blocked' ? `BLOCKED: ${message}` : message
      const updated = await deps.tasks.update(task.id, { status: nextStatus, note })

      deps.log('office_report', `${caller.sessionId} ${status} ${task.id}`)
      const techLead = deps.techLeadSession()
      if (techLead !== undefined) {
        await deps.sendPrompt(techLead, `[Office] ${caller.sessionId} reported on ${task.id}: ${status} - ${message}`)
      }
      return techLead === undefined
        ? `Task ${task.id} is now ${updated.status}.`
        : `Task ${task.id} is now ${updated.status}; the Tech Lead was told.`
    }
  }
}

function createTaskTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_create_task',
    description:
      'Creates a developer task with a title and a description (goal, acceptance criteria, files or area it touches). It starts in "planning"; assign it with office_assign when a developer is ready. Returns the new task id.',
    inputSchema: schema(
      {
        title: { type: 'string', description: 'Short task title.' },
        description: { type: 'string', description: 'What to build, its acceptance criteria and what it touches.' }
      },
      ['title', 'description']
    ),
    run: async (args) => {
      const title = text(args, 'title').trim()
      const description = text(args, 'description').trim()
      const task = await deps.tasks.create({ title, description })
      deps.log('office_create_task', `${caller.role} created ${task.id}: ${clip(title, LOG_TEXT_MAX)}`)
      return `Created task ${task.id} (${task.status}).`
    }
  }
}

function createDeveloperTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_create_developer',
    description:
      'Creates a developer session (a Claude Code session that implements tasks). Give an optional worktree id to run it in that worktree, or a cwd for its folder. Returns the session id; use office_assign to give it a task.',
    inputSchema: schema(
      {
        name: { type: 'string', description: 'Name for the developer, e.g. "Alice".' },
        worktree_id: { type: 'string', description: 'Worktree the developer works in (optional).' },
        cwd: { type: 'string', description: 'Folder the developer starts in (optional).' }
      },
      ['name']
    ),
    run: async (args) => {
      const name = text(args, 'name').trim()
      const worktreeId = optionalText(args, 'worktree_id')?.trim()
      const cwd = optionalText(args, 'cwd')?.trim()
      const developer = await deps.createDeveloper({
        name,
        ...(worktreeId !== undefined ? { worktreeId } : {}),
        ...(cwd !== undefined ? { cwd } : {})
      })
      deps.log('office_create_developer', `${caller.role} created ${developer.name} (${developer.sessionId})`)
      return `Developer ${developer.name} created (session ${developer.sessionId}).`
    }
  }
}

function listDevelopersTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_list_developers',
    description:
      'Lists the developer sessions with their name, runtime state and current task id (or "no task"). Use it to see who is idle before you assign work.',
    inputSchema: schema({}),
    run: async () => {
      const developers = deps.listDevelopers()
      deps.log('office_list_developers', `${caller.role} listed ${developers.length} developers`)
      if (developers.length === 0) return 'No developers.'
      return developers
        .map((developer) => {
          const state = developer.state.trim().length > 0 ? developer.state.trim() : 'unknown'
          return `- ${clip(developer.name, LIST_TEXT_MAX)}: ${state}, ${developer.taskId === undefined ? 'no task' : `task ${developer.taskId}`}`
        })
        .join('\n')
    }
  }
}

function assignTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_assign',
    description:
      'Assigns a task to a developer by name or session id and sends it the full brief: task id, title, description and your instructions, plus how to report back. The task must not be waiting on a question from the real person; answer that with the Question hub first. Fails when the name matches no single developer.',
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task id to assign.' },
        developer: { type: 'string', description: 'Developer name or session id; must match exactly one developer.' },
        instructions: { type: 'string', description: 'What this developer should do first, in your words (optional).' }
      },
      ['task_id', 'developer']
    ),
    run: async (args) => {
      const taskId = text(args, 'task_id').trim()
      const nameOrId = text(args, 'developer').trim()
      const instructions = optionalText(args, 'instructions')?.trim()
      const developer = deps.findDeveloper(nameOrId)
      if (developer === undefined) throw new Error(`No single developer matches '${nameOrId}'.`)

      const task = await requireTask(deps, taskId)
      // The hub may have been given either the task id or its title when the question was raised, so check both.
      if ((await deps.questions.isTaskPending(task.id)) || (await deps.questions.isTaskPending(task.title))) {
        throw new Error(`Task ${task.id} is pending the real person's answer; resume it with office_resume_task before assigning it.`)
      }

      const updated = await deps.tasks.update(task.id, { status: 'assigned', developerSession: developer.sessionId })
      await deps.sendPrompt(developer.sessionId, assignmentPrompt(updated, instructions))
      deps.log('office_assign', `${caller.role} assigned ${task.id} to ${developer.name}`)
      return `Assigned task ${task.id} to ${developer.name} (session ${developer.sessionId}).`
    }
  }
}

function setTaskStatusTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_set_task_status',
    description: `Sets a task's status directly (${TASK_STATUSES.join(', ')}) and optionally adds a note. Use it to close a reviewed task ("done"), cancel one, or correct a status. "pending-question" cannot be set by hand; raise a question instead.`,
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task id.' },
        status: { type: 'string', enum: [...TASK_STATUSES], description: 'The new status.' },
        note: { type: 'string', description: 'Short note added to the task log (optional).' }
      },
      ['task_id', 'status']
    ),
    run: async (args) => {
      const taskId = text(args, 'task_id').trim()
      const status = taskStatusArg(args)
      const note = optionalText(args, 'note')?.trim()
      const updated = await deps.tasks.update(taskId, { status, ...(note !== undefined ? { note } : {}) })
      deps.log('office_set_task_status', `${caller.role} set ${taskId} to ${status}`)
      return `Task ${updated.id} is now ${updated.status}.`
    }
  }
}

function raiseQuestionTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_raise_question',
    description:
      'Raises a question to the Question hub for the real person and puts its task on hold ("pending-question") until they answer. Use it only after asking the relevant roles with office_ask and none could answer. Say in context which roles you asked and why they could not answer. Never guess answers to business questions; answer the task later with office_resume_task.',
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task that cannot continue without the answer.' },
        question: { type: 'string', description: 'The question for the real person, in plain language.' },
        context: { type: 'string', description: 'What was asked and tried, and why no office role could answer it.' }
      },
      ['task_id', 'question', 'context']
    ),
    run: async (args) => {
      const taskId = text(args, 'task_id').trim()
      const question = text(args, 'question').trim()
      const context = text(args, 'context').trim()
      // Check the task exists before raising: an orphan question would block nothing and confuse the person.
      await requireTask(deps, taskId)
      const raised = await deps.questions.raise({ task: taskId, askedBy: 'techlead', text: question, context })
      await deps.tasks.update(taskId, {
        status: 'pending-question',
        note: `Question ${raised.id} raised to the Question hub: ${clip(question, NOTE_QUESTION_MAX)}`
      })
      deps.log('office_raise_question', `${caller.role} raised ${raised.id} for ${taskId}`)
      return `Question ${raised.id} raised to the Question hub; task ${taskId} is pending until the real person answers.`
    }
  }
}

function listQuestionsTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_list_questions',
    description:
      'Lists the questions in the Question hub in one line each: id, status, task, question text, and the answer when the real person has answered. Use it to see whether a pending task can be resumed.',
    inputSchema: schema({}),
    run: async () => {
      const questions = await deps.questions.list()
      deps.log('office_list_questions', `${caller.role} listed ${questions.length} questions`)
      if (questions.length === 0) return 'No questions.'
      return questions
        .map((question) => {
          const line = `- ${question.id}: ${question.status}, task ${question.task}, "${clip(question.text, LIST_TEXT_MAX)}"`
          return question.status === 'answered' && question.answer !== undefined
            ? `${line}, answer: ${clip(question.answer, ANSWER_TEXT_MAX)}`
            : line
        })
        .join('\n')
    }
  }
}

function resumeTaskTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_resume_task',
    description:
      'Puts a task back in progress once the real person has answered its question. Fails while any question for the task is still open. Returns the latest answer for the task, so you can continue from what the person said.',
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The pending task id.' }
      },
      ['task_id']
    ),
    run: async (args) => {
      const taskId = text(args, 'task_id').trim()
      await requireTask(deps, taskId)
      if (await deps.questions.isTaskPending(taskId)) {
        throw new Error(`Task ${taskId} still has an open question; it stays pending the real person's answer.`)
      }

      const updated = await deps.tasks.update(taskId, { status: 'in-progress' })
      const latest = latestAnswerFor(await deps.questions.list(), taskId)
      deps.log('office_resume_task', `${caller.role} resumed ${taskId}`)
      return latest === undefined || latest.answer === undefined
        ? `Task ${updated.id} is back in progress. No answered question was found for it.`
        : `Task ${updated.id} is back in progress. Latest answer for it: ${clip(latest.answer, ANSWER_TEXT_MAX)}`
    }
  }
}

/**
 * The tools for one caller. The role decides the list, so a developer can never create tasks or read the questions,
 * and an adviser never sees task-control tools it has no business using.
 */
export function createOfficeTools(caller: OfficeCaller, deps: OfficeToolDeps): readonly McpTool[] {
  if (caller.role === 'developer') {
    return [askTool(caller, deps), listTasksTool(caller, deps), reportTool(caller, deps)]
  }

  if (caller.role === 'techlead') {
    return [
      askTool(caller, deps),
      listTasksTool(caller, deps),
      createTaskTool(caller, deps),
      createDeveloperTool(caller, deps),
      listDevelopersTool(caller, deps),
      assignTool(caller, deps),
      setTaskStatusTool(caller, deps),
      raiseQuestionTool(caller, deps),
      listQuestionsTool(caller, deps),
      resumeTaskTool(caller, deps)
    ]
  }

  return [askTool(caller, deps), listTasksTool(caller, deps)]
}
