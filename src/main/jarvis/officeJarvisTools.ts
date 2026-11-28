// D103, D105: Jarvis's Office tools. Two build the advisers' knowledge hubs from a folder: office_build_knowledge learns
// where every role's notes go (and marks the build running), Jarvis scans the folder with its own file tools, writes the
// notes, then calls office_knowledge_done. Five let the person run the team through Jarvis: give a task, list tasks,
// act on a task, list the questions and answer one. Office is created after Jarvis, so it is looked up at call time.
import type { OfficeTaskAction } from '../../shared/officeTypes'
import { OFFICE_TASK_ACTIONS } from '../../shared/officeTypes'
import type { OfficeJarvisDeps } from '../office/officeContract'
import type { ConfirmRequest } from './jarvisTools'
import type { McpTool } from './mcpProtocol'
import { optionalBool, optionalText, schema, text } from './toolArgs'

const SUMMARY_MAX = 2000

/** D105: a merge changes the repository and a cancel ends the work, so the person answers Yes/No first. */
const CONFIRM_ACTIONS: readonly OfficeTaskAction[] = ['land', 'cancel']

/** The enum is only a hint: validate the action, because the message must say which ones exist. */
function actionArg(args: Readonly<Record<string, unknown>>): OfficeTaskAction {
  const action = text(args, 'action').trim()
  if (!(OFFICE_TASK_ACTIONS as readonly string[]).includes(action)) {
    throw new Error(`"action" must be one of ${OFFICE_TASK_ACTIONS.join(', ')}.`)
  }
  return action as OfficeTaskAction
}

/** The option ids the person picked; blanks are dropped so an empty answer cannot hide behind spaces. */
function selectedArg(args: Readonly<Record<string, unknown>>): readonly string[] {
  const raw = args.selected
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw new Error('"selected" must be a list of option ids.')
  const selected: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') throw new Error('"selected" must be a list of option ids.')
    const id = item.trim()
    if (id.length > 0 && !selected.includes(id)) selected.push(id)
  }
  return selected
}

/** What the person is asked, in their own words, before a merge or a cancel. */
function confirmRequest(action: OfficeTaskAction, task: string): ConfirmRequest {
  return action === 'land'
    ? {
        title: 'Jarvis: merge an office task',
        message: `Jarvis wants to merge the work of office task “${task}” into its base branch.`,
        confirmLabel: 'Merge'
      }
    : {
        title: 'Jarvis: cancel an office task',
        message: `Jarvis wants to cancel office task “${task}”.`,
        confirmLabel: 'Cancel'
      }
}

export function createOfficeJarvisTools(
  office: () => OfficeJarvisDeps | undefined,
  confirm: (request: ConfirmRequest) => Promise<boolean>
): readonly McpTool[] {
  const api = (): OfficeJarvisDeps => {
    const found = office()
    if (found === undefined) throw new Error('Office mode is not running.')
    return found
  }
  return [
    {
      name: 'office_build_knowledge',
      description:
        "Starts building the Office advisers' knowledge hubs from a project folder and returns your instructions: which folder to scan, every adviser's hub folder and what that role needs to know. Follow them: read the project with your own file tools, write the notes as markdown files, then call office_knowledge_done. Use it when the user asks to build, import or refresh the office knowledge from a folder.",
      inputSchema: schema({ folder: { type: 'string', description: 'Absolute path of the project folder to scan.' } }, ['folder']),
      run: async (args) => api().startBuild(text(args, 'folder').trim())
    },
    {
      name: 'office_knowledge_done',
      description:
        'Records that you finished writing the Office knowledge hubs for a folder, with a short summary of what you wrote for which role. Call it once, after every hub file is written.',
      inputSchema: schema(
        {
          folder: { type: 'string', description: 'The folder you scanned (same as office_build_knowledge).' },
          summary: { type: 'string', description: 'One short paragraph: which notes you wrote for which adviser.' }
        },
        ['folder', 'summary']
      ),
      run: async (args) => api().finishBuild(text(args, 'folder').trim(), text(args, 'summary').trim().slice(0, SUMMARY_MAX))
    },
    {
      name: 'office_submit_task',
      description:
        'Gives the Office team a task: it is saved and sent to the Tech Lead, who plans it, consults the advisers it needs and hands it to developers. Use it when the user asks you to give the team a job. Write a real description: the goal, the acceptance criteria and the area it touches. repo picks an office repo by id or name (optional; developers then work in a worktree of it). backlog true saves it for later instead of starting it now, and the person starts it when ready. A chore that repeats (a daily check, a weekly cleanup) fits a Jarvis schedule: schedule_add repeats this same instruction on the user\'s plan.',
      inputSchema: schema(
        {
          title: { type: 'string', description: 'Short task title.' },
          description: { type: 'string', description: 'The goal, the acceptance criteria and what it touches.' },
          repo: { type: 'string', description: 'Office repo id or name the task is about (optional).' },
          backlog: { type: 'boolean', description: 'Save it in the backlog instead of sending it now (optional).' }
        },
        ['title', 'description']
      ),
      run: async (args) => {
        const title = text(args, 'title').trim()
        const description = text(args, 'description').trim()
        const repo = optionalText(args, 'repo')?.trim()
        const backlog = optionalBool(args, 'backlog')
        return api().submitTask({
          title,
          description,
          ...(repo !== undefined ? { repo } : {}),
          ...(backlog !== undefined ? { backlog } : {})
        })
      }
    },
    {
      name: 'office_list_tasks',
      description:
        'Lists the Office tasks in one line each: id, status, title, priority, a pause and its reason, the GitHub issue, and whether the Tester\'s verdict is stale. Shows the open tasks; the finished ones (done, cancelled) only with include_finished. Use it to answer what the team is working on or which task needs the person.',
      inputSchema: schema({
        include_finished: { type: 'boolean', description: 'Also list done and cancelled tasks (optional, default false).' }
      }),
      run: async (args) => api().listTasks(optionalBool(args, 'include_finished') === true)
    },
    {
      name: 'office_task_action',
      description:
        `Runs an action on an Office task given by id or exact title: ${OFFICE_TASK_ACTIONS.join(', ')}. retry sends the task's last step again; nudge asks its developer for a status; cancel ends it; reopen puts a cancelled task back in planning; release ends a hold with no answers; approve-plan accepts a waiting plan; land merges the developer's branch into its base; continue resumes a paused task; start sends a backlog task to the Tech Lead; mark-reviewed records that the person read the changes. land and cancel ask the user Yes/No first.`,
      inputSchema: schema(
        {
          task: { type: 'string', description: 'The Office task id or its exact title.' },
          action: { type: 'string', enum: [...OFFICE_TASK_ACTIONS], description: 'What to do with the task.' }
        },
        ['task', 'action']
      ),
      run: async (args) => {
        const task = text(args, 'task').trim()
        const action = actionArg(args)
        // Look Office up first: with it off there is nothing to confirm, so the person is not asked.
        const officeApi = api()
        if (CONFIRM_ACTIONS.includes(action)) {
          const yes = await confirm(confirmRequest(action, task))
          if (!yes) return 'The user declined.'
        }
        return officeApi.taskAction(task, action)
      }
    },
    {
      name: 'office_list_questions',
      description:
        'Lists the questions the Office team asked the real person, in one line each: id, status, task, the question text and its choices with their option ids. Use it before answering one, or when the user asks what the team needs from them.',
      inputSchema: schema({}),
      run: async () => api().listQuestions()
    },
    {
      name: 'office_answer_question',
      description:
        'Answers one question from the Office Question hub. selected holds the option ids the user picked, exactly as office_list_questions shows them ("yes" or "no" for a yes/no question); text is a free answer or a note. Give at least one of them. The task continues as soon as every question for it is answered.',
      inputSchema: schema(
        {
          question_id: { type: 'string', description: 'The question id from office_list_questions.' },
          selected: {
            type: 'array',
            description: 'The option ids the user picked (optional when text answers it).',
            items: { type: 'string' }
          },
          text: { type: 'string', description: 'A free answer or a note (optional when an option answers it).' }
        },
        ['question_id']
      ),
      run: async (args) => {
        const questionId = text(args, 'question_id').trim()
        const selected = selectedArg(args)
        const answerText = optionalText(args, 'text')?.trim() ?? ''
        if (selected.length === 0 && answerText.length === 0) {
          throw new Error('Give "selected" (option ids) or "text" to answer with.')
        }
        return api().answerQuestion(questionId, selected, answerText)
      }
    }
  ]
}
