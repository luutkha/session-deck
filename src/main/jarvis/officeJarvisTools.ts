// D103, D105: Jarvis's Office tools. Two build the advisers' knowledge hubs from a folder: office_build_knowledge learns
// where every role's notes go (and marks the build running), Jarvis scans the folder with its own file tools, writes the
// notes, then calls office_knowledge_done. Five let the person run the team through Jarvis: give a task, list tasks,
// act on a task, list the questions and answer one. D109 adds the rest of the Office screen: state, settings, role
// templates, the team's sessions, repos, priorities and reports, task templates, release notes, the error banner and
// config files. Office is created after Jarvis, so it is looked up at call time.
import type { OfficeDeveloperAgent, OfficeTaskAction, OfficeTaskPriority } from '../../shared/officeTypes'
import { OFFICE_DEVELOPER_AGENTS, OFFICE_TASK_ACTIONS } from '../../shared/officeTypes'
import type { OfficeJarvisDeps } from '../office/officeContract'
// D120: the same acceptance rule as the New task form (trimmed, capped, a bad one is a plain error).
import { asAcceptance } from '../office/officeWiringLogic'
import type { ConfirmRequest } from './jarvisTools'
import type { McpTool } from './mcpProtocol'
import { optionalBool, optionalInt, optionalText, schema, text } from './toolArgs'

const SUMMARY_MAX = 2000
const TEAM_ACTIONS = ['start', 'reset_advisers', 'fresh_adviser', 'create_developer', 'developer_settings', 'cleanup_developer'] as const
const REPO_ACTIONS = ['add', 'remove', 'import_issues'] as const
const TASK_MORE_ACTIONS = ['plan_feedback', 'priority', 'read_report', 'save_template'] as const
const CONFIG_ACTIONS = ['export', 'preview_import', 'apply_import'] as const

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

/** D109: the enum is only a hint, so validate the action and name the real ones in the error. */
function enumArg(args: Readonly<Record<string, unknown>>, key: string, allowed: readonly string[]): string {
  const value = text(args, key).trim()
  if (!allowed.includes(value)) throw new Error(`"${key}" must be one of ${allowed.join(', ')}.`)
  return value
}

/** A JSON object argument: reject null and arrays so the model fixes its call instead of changing nothing. */
function objectArg(args: Readonly<Record<string, unknown>>, key: string, example: string): Readonly<Record<string, unknown>> {
  const value = args[key]
  if (value === undefined || value === null) throw new Error(`"${key}" is required.`)
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`"${key}" must be an object, like ${example}.`)
  }
  return value as Readonly<Record<string, unknown>>
}

/** Role ids for may_ask; blanks are dropped so an empty entry cannot become a role. */
function optionalRoleList(args: Readonly<Record<string, unknown>>, key: string): readonly string[] | undefined {
  const raw = args[key]
  if (raw === undefined || raw === null) return undefined
  if (!Array.isArray(raw)) throw new Error(`"${key}" must be a list of role ids.`)
  const roles: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') throw new Error(`"${key}" must be a list of role ids.`)
    const id = item.trim()
    if (id.length > 0 && !roles.includes(id)) roles.push(id)
  }
  return roles
}

/** An agent from the contract's enum; an unknown one would reach Office as a runtime it cannot start. */
function optionalAgent(args: Readonly<Record<string, unknown>>, key: string): OfficeDeveloperAgent | undefined {
  const value = optionalText(args, key)?.trim()
  if (value === undefined) return undefined
  if (!(OFFICE_DEVELOPER_AGENTS as readonly string[]).includes(value)) {
    throw new Error(`"${key}" must be one of ${OFFICE_DEVELOPER_AGENTS.join(', ')}.`)
  }
  return value as OfficeDeveloperAgent
}

/** 0..3, matching OfficeTaskPriority: the API takes a number, so a wrong one is caught here. */
function priorityArg(args: Readonly<Record<string, unknown>>): OfficeTaskPriority {
  const value = args.priority
  if (value === undefined || value === null) throw new Error('"priority" is required.')
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 3) {
    throw new Error('"priority" must be 0 (none), 1 (low), 2 (normal) or 3 (high).')
  }
  return value as OfficeTaskPriority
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

/** D109: deleting a custom adviser, removing a repo, closing a developer and applying a config are not undoable from the UI. */
function resetConfirm(role: string): ConfirmRequest {
  return {
    title: 'Jarvis: delete a custom adviser',
    message: `Jarvis wants to delete the custom office adviser “${role}”.`,
    confirmLabel: 'Delete'
  }
}

function cleanupConfirm(developer: string): ConfirmRequest {
  return {
    title: 'Jarvis: clean up a developer',
    message: `Jarvis wants to close the finished developer “${developer}”. Its folder and branch stay.`,
    confirmLabel: 'Clean up'
  }
}

function removeRepoConfirm(repo: string): ConfirmRequest {
  return {
    title: 'Jarvis: remove a repo from Office',
    message: `Jarvis wants to remove “${repo}” from the office repo list. The repo and its files stay in Code mode.`,
    confirmLabel: 'Remove'
  }
}

function applyImportConfirm(path: string): ConfirmRequest {
  return {
    title: 'Jarvis: apply an Office config file',
    message: `Jarvis wants to apply the Office config from “${path}”. It replaces the adviser templates, the custom roles and the flow.`,
    confirmLabel: 'Apply'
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
        'Gives the Office team a task: it is saved and sent to PM, who routes it to one first owner (Tech Lead for build work, tester path for testing-only). Use it when the user asks you to give the team a job. Write a real description: the goal, the acceptance criteria and the area it touches. repo picks an office repo by id or name (optional; developers then work in a worktree of it). intent is build or test (optional; test skips adviser tours). ticket_id binds Dev/Tester sessions to that ticket (optional). acceptance lists the criteria the Tester must check (optional). backlog true saves it for later instead of starting it now. A chore that repeats (a daily check, a weekly cleanup) fits a Jarvis schedule: schedule_add repeats this same instruction on the user\'s plan.',
      inputSchema: schema(
        {
          title: { type: 'string', description: 'Short task title.' },
          description: { type: 'string', description: 'The goal, the acceptance criteria and what it touches.' },
          repo: { type: 'string', description: 'Office repo id or name the task is about (optional).' },
          backlog: { type: 'boolean', description: 'Save it in the backlog instead of sending it now (optional).' },
          intent: {
            type: 'string',
            enum: ['build', 'test'],
            description: 'Routing intent: build (default) or testing-only (optional).'
          },
          ticket_id: {
            type: 'string',
            description: 'External ticket id to bind Dev/Tester sessions (optional, e.g. SHGHL-1234).'
          },
          acceptance: {
            type: 'array',
            description: 'Acceptance criteria the Tester checks, one per item (optional).',
            items: { type: 'string' }
          }
        },
        ['title', 'description']
      ),
      run: async (args) => {
        const title = text(args, 'title').trim()
        const description = text(args, 'description').trim()
        const repo = optionalText(args, 'repo')?.trim()
        const backlog = optionalBool(args, 'backlog')
        const intentRaw = optionalText(args, 'intent')?.trim()
        const intent: 'build' | 'test' | undefined = intentRaw === 'build' || intentRaw === 'test' ? intentRaw : undefined
        const ticketId = optionalText(args, 'ticket_id')?.trim()
        const acceptance = asAcceptance(args.acceptance)
        const input = {
          title,
          description,
          ...(repo !== undefined ? { repo } : {}),
          ...(backlog !== undefined ? { backlog } : {}),
          ...(intent !== undefined ? { intent } : {}),
          ...(ticketId !== undefined ? { ticketId } : {}),
          ...(acceptance !== undefined ? { acceptance } : {})
        }
        return api().submitTask(input)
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
    },
    {
      name: 'office_get_state',
      description:
        'Overview of Office mode: the advisers (agent, model, session state), the developers, task counts, the repos, the error banner and the phone page. Call it first when the user asks about the office or wants to change something in it, then use the matching office_* tool.',
      inputSchema: schema({}),
      run: async () => api().getState()
    },
    {
      name: 'office_get_settings',
      description:
        'The Office settings as pretty JSON: adviser templates and custom roles, the workflow and its prompt, developer settings, budgets, the phone page and more. Call it before office_update_settings so you change the right fields.',
      inputSchema: schema({}),
      run: async () => api().getSettings()
    },
    {
      name: 'office_update_settings',
      description:
        'Changes the Office settings exactly like the Setup screen (same checks) and refreshes the window at once. Give only what changes. Top-level keys replace; workflow, developer, budget and remoteAnswers merge one level; templates merge per role and null resets a role. Examples: {"workflow": {"approvePlan": true}}, {"budget": {"perTaskUsd": 5}}, {"workflowPrompt": "..."}, {"templates": {"ba": {"title": "Product Owner"}}}. Use this (or office_set_role) instead of editing the office files yourself: the window would not see a file edit.',
      inputSchema: schema(
        {
          patch: {
            type: 'object',
            description: 'The settings to change, e.g. {"workflow": {"approvePlan": true}} or {"budget": {"perTaskUsd": 5}}.'
          }
        },
        ['patch']
      ),
      run: async (args) => api().updateSettings(objectArg(args, 'patch', '{"workflow": {"approvePlan": true}}'))
    },
    {
      name: 'office_set_role',
      description:
        'Creates or edits an adviser: its title, summary, system prompt, hub folder, who it may ask, agent and model. Use it when the user wants a role changed or added. A role id custom-<name> creates a custom adviser; a built-in id (ba, sa, techlead, dba, tester) edits that role. Give only the fields that change.',
      inputSchema: schema(
        {
          role: { type: 'string', description: 'Role id: ba, sa, techlead, dba, tester, or custom-<name> for a new custom adviser.' },
          title: { type: 'string', description: 'Display name, e.g. "Solution Architect" (optional).' },
          summary: { type: 'string', description: 'One line: what the role is responsible for (optional).' },
          system_prompt: { type: 'string', description: 'The system prompt the role starts with (optional).' },
          hub_folder: { type: 'string', description: "Sub-folder of this role's knowledge hub (optional)." },
          may_ask: { type: 'array', description: 'Role ids this role may ask (optional).', items: { type: 'string' } },
          agent: { type: 'string', enum: [...OFFICE_DEVELOPER_AGENTS], description: 'Agent the adviser runs on (optional).' },
          model: { type: 'string', description: 'Model for the adviser (optional; empty = the agent default).' }
        },
        ['role']
      ),
      run: async (args) => {
        const role = text(args, 'role').trim()
        // snake_case for the model, camelCase for the contract.
        const fields: Record<string, unknown> = {}
        const title = optionalText(args, 'title')?.trim()
        if (title !== undefined) fields.title = title
        const summary = optionalText(args, 'summary')?.trim()
        if (summary !== undefined) fields.summary = summary
        const systemPrompt = optionalText(args, 'system_prompt')?.trim()
        if (systemPrompt !== undefined) fields.systemPrompt = systemPrompt
        const hubFolder = optionalText(args, 'hub_folder')?.trim()
        if (hubFolder !== undefined) fields.hubFolder = hubFolder
        const mayAsk = optionalRoleList(args, 'may_ask')
        if (mayAsk !== undefined) fields.mayAsk = mayAsk
        const agent = optionalAgent(args, 'agent')
        if (agent !== undefined) fields.agent = agent
        const model = optionalText(args, 'model')?.trim()
        if (model !== undefined) fields.model = model
        return api().setRole(role, fields)
      }
    },
    {
      name: 'office_reset_role',
      description:
        'Puts a built-in adviser back to the shipped template, or DELETES a custom adviser (custom-...). Use it when the user wants a role undone. Deleting a custom role is confirmed with the person first.',
      inputSchema: schema({ role: { type: 'string', description: 'The role id to reset or delete.' } }, ['role']),
      run: async (args) => {
        const role = text(args, 'role').trim()
        const officeApi = api()
        if (role.startsWith('custom-')) {
          const yes = await confirm(resetConfirm(role))
          if (!yes) return 'The user declined.'
        }
        return officeApi.resetRole(role)
      }
    },
    {
      name: 'office_team',
      description:
        "Runs the Office team sessions. start: start (or revive) every adviser. reset_advisers: destroy adviser sessions only (developers stay). fresh_adviser (role): a new conversation for one adviser, its hub stays. create_developer (name, repo?, agent?): a new developer; repo = an office repo id or name, agent defaults to the Developer settings. developer_settings (developer, model?, extra_instructions?, reset?): one developer's model and extra instructions; reset true puts it back to the Developer settings, and an omitted field keeps its current value. cleanup_developer (developer): closes a finished developer; the person confirms first.",
      inputSchema: schema(
        {
          action: { type: 'string', enum: [...TEAM_ACTIONS], description: 'What to do with the team.' },
          role: { type: 'string', description: 'Adviser role id (fresh_adviser).' },
          name: { type: 'string', description: 'Developer name (create_developer).' },
          repo: { type: 'string', description: 'Office repo id or name (create_developer, optional).' },
          agent: {
            type: 'string',
            enum: [...OFFICE_DEVELOPER_AGENTS],
            description: 'Agent for the developer (create_developer, optional).'
          },
          developer: { type: 'string', description: 'Developer name or session id (developer_settings, cleanup_developer).' },
          model: { type: 'string', description: 'Developer model (developer_settings, optional).' },
          extra_instructions: {
            type: 'string',
            description: 'Extra instructions under the Developer prompt (developer_settings, optional).'
          },
          reset: {
            type: 'boolean',
            description: 'Put the developer back to the Developer settings (developer_settings, optional).'
          }
        },
        ['action']
      ),
      run: async (args) => {
        const action = enumArg(args, 'action', TEAM_ACTIONS)
        const officeApi = api()
        if (action === 'start') return officeApi.startTeam()
        if (action === 'reset_advisers') return officeApi.resetTeam()
        if (action === 'fresh_adviser') return officeApi.freshAdvisor(text(args, 'role').trim())
        if (action === 'create_developer') {
          const name = text(args, 'name').trim()
          const repo = optionalText(args, 'repo')?.trim()
          const agent = optionalAgent(args, 'agent')
          return officeApi.createDeveloper(name, repo, agent)
        }
        const developer = text(args, 'developer').trim()
        if (action === 'cleanup_developer') {
          const yes = await confirm(cleanupConfirm(developer))
          if (!yes) return 'The user declined.'
          return officeApi.cleanupDeveloper(developer)
        }
        if (optionalBool(args, 'reset') === true) return officeApi.setDeveloperConfig(developer, null)
        // Only the fields Jarvis gives change; the office keeps the other one as it is.
        const model = optionalText(args, 'model')?.trim()
        const extraInstructions = optionalText(args, 'extra_instructions')?.trim()
        if (model === undefined && extraInstructions === undefined) {
          throw new Error('developer_settings needs model, extra_instructions or reset.')
        }
        return officeApi.setDeveloperConfig(developer, {
          ...(model !== undefined ? { model } : {}),
          ...(extraInstructions !== undefined ? { extraInstructions } : {})
        })
      }
    },
    {
      name: 'office_repo',
      description:
        "Manages the office repos. add (folder): adds a git repo folder to the office and Code mode. remove (repo): removes it from the office list only; the person confirms first. import_issues (repo): imports the repo's open GitHub issues into the backlog. repo is an office repo id or name.",
      inputSchema: schema(
        {
          action: { type: 'string', enum: [...REPO_ACTIONS], description: 'add, remove or import_issues.' },
          folder: { type: 'string', description: 'Absolute path of a git repo folder (add).' },
          repo: { type: 'string', description: 'Office repo id or name (remove, import_issues).' }
        },
        ['action']
      ),
      run: async (args) => {
        const action = enumArg(args, 'action', REPO_ACTIONS)
        if (action === 'add') return api().addRepo(text(args, 'folder').trim())
        const repo = text(args, 'repo').trim()
        const officeApi = api()
        if (action === 'remove') {
          const yes = await confirm(removeRepoConfirm(repo))
          if (!yes) return 'The user declined.'
          return officeApi.removeRepo(repo)
        }
        return officeApi.importIssues(repo)
      }
    },
    {
      name: 'office_task_more',
      description:
        "The rest of the task card. plan_feedback (task, text): asks the Tech Lead to change a waiting plan. priority (task, priority 0..3): sets the task's priority. read_report (task): the completion report, marked read. save_template (task): saves the task as a task template. task is an id or exact title.",
      inputSchema: schema(
        {
          action: {
            type: 'string',
            enum: [...TASK_MORE_ACTIONS],
            description: 'plan_feedback, priority, read_report or save_template.'
          },
          task: { type: 'string', description: 'Office task id or exact title.' },
          text: { type: 'string', description: 'What to change in the plan (plan_feedback).' },
          priority: { type: 'integer', description: '0 none, 1 low, 2 normal, 3 high (priority).' }
        },
        ['action', 'task']
      ),
      run: async (args) => {
        const action = enumArg(args, 'action', TASK_MORE_ACTIONS)
        const task = text(args, 'task').trim()
        const officeApi = api()
        if (action === 'plan_feedback') return officeApi.planFeedback(task, text(args, 'text').trim())
        if (action === 'priority') return officeApi.setPriority(task, priorityArg(args))
        if (action === 'read_report') return officeApi.readReport(task)
        return officeApi.saveTaskTemplate(task)
      }
    },
    {
      name: 'office_task_templates',
      description:
        'The saved task templates, one line each, or deletes one when delete_id is given. Use it when the user asks which templates exist or wants one removed.',
      inputSchema: schema({
        delete_id: { type: 'string', description: 'Template id to delete (optional; without it, lists them).' }
      }),
      run: async (args) => api().taskTemplates(optionalText(args, 'delete_id')?.trim())
    },
    {
      name: 'office_release_notes',
      description:
        'Builds release notes from the completion reports of the last days and saves them under office/release-notes. Use it when the user asks what changed recently or wants release notes.',
      inputSchema: schema({
        days: { type: 'integer', description: 'How many days back to include, 1..365 (default 30).' }
      }),
      run: async (args) => api().releaseNotes(optionalInt(args, 'days', 30, 365))
    },
    {
      name: 'office_dismiss_errors',
      description: 'Clears the Office error banner. Use it when the user says the errors are handled or wants the banner gone.',
      inputSchema: schema({}),
      run: async () => api().dismissErrors()
    },
    {
      name: 'office_config_file',
      description:
        'Shares the Office config (adviser templates, custom roles, the flow and the developer settings; never paths, repos or budgets). export (path): writes it to a file. preview_import (path): reads a file and lists the changes without saving. apply_import (path): saves them; the person confirms first.',
      inputSchema: schema(
        {
          action: { type: 'string', enum: [...CONFIG_ACTIONS], description: 'export, preview_import or apply_import.' },
          path: { type: 'string', description: 'Absolute file path to write (export) or read (the imports).' }
        },
        ['action', 'path']
      ),
      run: async (args) => {
        const action = enumArg(args, 'action', CONFIG_ACTIONS)
        const path = text(args, 'path').trim()
        const officeApi = api()
        if (action === 'export') return officeApi.exportConfig(path)
        if (action === 'preview_import') return officeApi.importConfig(path, false)
        const yes = await confirm(applyImportConfirm(path))
        if (!yes) return 'The user declined.'
        return officeApi.importConfig(path, true)
      }
    }
  ]
}
