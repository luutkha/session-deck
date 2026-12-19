// Office mode (D105): what Jarvis may do with the tasks — send one, list them, run an action, read and
// answer the questions (D109: a task is named by id or exact title, never by a guessed id).

import type { OfficeWiringContext } from './context'
import type { OfficeJarvisApi } from '../officeContract'
import { taskSpend } from '../officeBudget'
import { asAcceptance } from '../officeWiringLogic'

export type JarvisTaskApi = Pick<

  OfficeJarvisApi,

  'submitTask' | 'listTasks' | 'taskAction' | 'listQuestions' | 'answerQuestion'

>

export interface CreateJarvisTasksDeps extends Pick<OfficeWiringContext, 'applyAnswers' | 'deps' | 'io' | 'officeTasks' | 'questionHub' | 'requireOfficeRepo' | 'resolveTask' | 'submitTaskWithId' | 'taskAction' | 'windowsFor'> {}

export function createJarvisTasks(ctx: CreateJarvisTasksDeps): JarvisTaskApi {

  const {
    applyAnswers,
    deps,
    io,
    officeTasks,
    questionHub,
    requireOfficeRepo,
    resolveTask,
    submitTaskWithId,
    taskAction,
    windowsFor
  } = ctx

  /**
   * D105: what Jarvis's Office tools call. Jarvis names a task by id or exact title and a repo by id or name, because a
   * model cannot be expected to remember opaque ids; every refusal is one plain sentence. D109: everything the Office
   * screen can do is here too, through the same functions the IPC handlers use, so the window always follows.
   */

  const jarvisTaskApi: JarvisTaskApi = {

    async submitTask(input) {
      const wanted = input.repo?.trim() ?? ''
      const repoId = wanted.length > 0 ? requireOfficeRepo(wanted).id : undefined
      const ticketId = input.ticketId?.trim()
      const intent = input.intent
      // D120: validated again here, so a caller other than the Jarvis tool gets the same rule.
      const acceptance = asAcceptance(input.acceptance)
      const { task } = await submitTaskWithId({
        title: input.title.trim(),
        description: input.description.trim(),
        ...(repoId !== undefined ? { repoId } : {}),
        options: {
          ...(input.backlog === true ? { backlog: true } : {}),
          ...(ticketId !== undefined && ticketId.length > 0 ? { ticketId } : {}),
          ...(intent === 'build' || intent === 'test' ? { intent } : {}),
          ...(acceptance !== undefined ? { acceptance } : {})
        }
      })
      return input.backlog === true
        ? `Task ${task.id} is in the backlog.`
        : `Task ${task.id} was sent to PM.`
    },

    async listTasks(includeFinished) {
      const tasks = await officeTasks.list()
      const shown = tasks.filter(
        (task) => includeFinished || (task.status !== 'done' && task.status !== 'cancelled')
      )
      if (shown.length === 0) return 'No tasks.'
      return [...shown]
        .sort((left, right) => right.updatedAt - left.updatedAt)
        .map((task) => {
          const badges: string[] = []
          if (task.paused !== undefined) badges.push(`paused: ${task.paused.reason}`)
          if (task.status === 'backlog') badges.push('backlog')
          if (task.priority !== undefined) badges.push(`priority ${String(task.priority)}`)
          const cost = taskSpend(task, tasks, deps.turnsOf, io.now(), windowsFor(task.id))
          if (cost !== undefined) badges.push(`$${cost.toFixed(2)}`)
          return `${task.id} [${task.status}] ${task.title}${badges.length > 0 ? ` — ${badges.join(', ')}` : ''}`
        })
        .join('\n')
    },

    async taskAction(reference, action) {
      const task = await resolveTask(reference)
      await taskAction(task.id, action)
      return `Task ${task.id}: ${action} done.`
    },

    async listQuestions() {
      const open = (await questionHub.list()).filter((question) => question.status === 'open')
      if (open.length === 0) return 'No open questions.'
      return open
        .map((question) => {
          const options = (question.options ?? []).map((option) => `${option.id}: ${option.label}`).join(' | ')
          const recommended =
            question.recommended !== undefined && question.recommended !== ''
              ? ` (recommended: ${question.recommended})`
              : ''
          return `${question.id} [${question.kind ?? 'text'}] ${question.text}${
            options.length > 0 ? ` — options: ${options}` : ''
          }${recommended}`
        })
        .join('\n')
    },

    async answerQuestion(questionId, selected, text) {
      await applyAnswers([{ questionId, selected, text }])
      return `Answer saved for question ${questionId}.`
    },


  }

  return jarvisTaskApi

}
