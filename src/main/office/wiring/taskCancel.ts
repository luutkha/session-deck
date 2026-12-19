// Office mode (D119): the ONE cancel path — Esc first, then the status, the questions and the sub-tasks;
// the owner is told once (D104: a released hold and an approved plan live here too).

import type { OfficeWiringContext } from './context'
import type { OfficeQuestion, OfficeRole, OfficeTaskStatus } from '../../../shared/officeTypes'
import type { OfficeTask } from '../officeContract'
import { assertPromptTyped } from '../officeWiringLogic'
import { sendBriefToPm } from './briefs'

export interface CreateTaskCancelDeps extends Pick<OfficeWiringContext, 'briefDeps' | 'deps' | 'handoffTestTask' | 'officeTasks' | 'questionHub' | 'releaseTask' | 'reportError' | 'sendPromptResistingTrust' | 'sendStep' | 'service' | 'sessionNameOf' | 'sessionsApi'> {}

export interface CreateTaskCancelCapability extends Pick<OfficeWiringContext, 'escTaskSessions' | 'cancelOwnerSession' | 'cancelTaskTree' | 'cancelTaskForRole' | 'cancelTaskAsUser' | 'reopenTask' | 'releaseHold' | 'approvePlanTask' | 'requestPlanChanges'> {}

export function createTaskCancel(ctx: CreateTaskCancelDeps): CreateTaskCancelCapability {

  const {
    briefDeps,
    deps,
    handoffTestTask,
    officeTasks,
    questionHub,
    releaseTask,
    reportError,
    sendPromptResistingTrust,
    sendStep,
    service,
    sessionNameOf,
    sessionsApi
  } = ctx

  /** D119: a task in one of these is still worked on, so a cancel (and the cancel of a sub-task) ends it. */
  const CANCELLABLE_STATUSES: readonly OfficeTaskStatus[] = [
    'planning',
    'assigned',
    'in-progress',
    'pending-question',
    'review'
  ]

  /** D104: Esc interrupts a running turn in each session the task bound, before the status change parks them. */
  const escTaskSessions = async (task: OfficeTask): Promise<void> => {
    for (const sessionId of [task.developerSession, task.testerSession]) {
      if (sessionId === undefined) continue
      try {
        await deps.runJarvisTool('press_keys', { session: sessionId, keys: ['esc'] })
      } catch (error) {
        deps.onError('office cancel stop', error)
      }
    }
  }

  /** D119: who hears about the cancel: the task's owner (ticket Tester for tester-owned work, else its adviser), else PM. */
  const cancelOwnerSession = (task: OfficeTask): string | undefined => {
    if (task.ownerRole === 'tester') return task.testerSession ?? sessionsApi.findAdvisor('pm')?.id
    if (task.ownerRole !== undefined && task.ownerRole !== 'pm') {
      return sessionsApi.findAdvisor(task.ownerRole)?.id ?? sessionsApi.findAdvisor('pm')?.id
    }
    return sessionsApi.findAdvisor('pm')?.id
  }

  /**
   * D119: the ONE cancel. Esc first (so the status change, which sleeps the sessions, cannot be undone by a notice
   * waking them), then the status, the task's and its sub-tasks' questions, and the sub-tasks themselves, recursively.
   * The owner is told once; the cancelled task's developer is only stopped, never woken with a notice.
   */
  const cancelTaskTree = async (task: OfficeTask, by: string, tellOwner: boolean): Promise<void> => {
    const owner = tellOwner ? cancelOwnerSession(task) : undefined
    await escTaskSessions(task)
    await officeTasks.update(task.id, { status: 'cancelled', note: `Cancelled by ${by}` })
    // The questions asked about work nobody will do now would keep the person answering for a cancelled task.
    try {
      await questionHub.withdrawForTask(task.id, 'Withdrawn: the task was cancelled')
    } catch (error) {
      deps.onError('office cancel questions', error)
    }
    // Re-read: a sub-task's cancel changes the same file, so the list from before the update is stale.
    const children = (await officeTasks.list()).filter(
      (candidate) => candidate.parentId === task.id && CANCELLABLE_STATUSES.includes(candidate.status)
    )
    for (const child of children) await cancelTaskTree(child, by, false)
    if (owner !== undefined) {
      try {
        const result = await sendPromptResistingTrust(
          owner,
          `[Office] Task ${task.id} (${task.title}) was cancelled by ${by}. Stop any work on it.`
        )
        assertPromptTyped(sessionNameOf(owner), result)
      } catch (error) {
        reportError('office cancel notice', error)
      }
    }
  }

  /** D119: the cancel a tool asks for, with its caller's role in the note ("Cancelled by techlead"). */
  const cancelTaskForRole = async (taskId: string, byRole: OfficeRole): Promise<void> => {
    const task = await officeTasks.get(taskId)
    if (task === undefined) throw new Error(`No task with id ${taskId}.`)
    if (task.status === 'done') throw new Error(`Task ${task.id} is done and cannot be cancelled.`)
    await cancelTaskTree(task, byRole, true)
  }

  /** D119: the person's cancel (the window's Cancel and Jarvis), noted as "Cancelled by the user". */
  const cancelTaskAsUser = async (task: OfficeTask): Promise<void> => {
    if (task.status === 'done') throw new Error(`Task ${task.id} is done and cannot be cancelled.`)
    await cancelTaskTree(task, 'the user', true)
  }

  /** A cancelled user task goes back to planning and PM re-routes; sub-tasks brief their previous owner or PM. */
  const reopenTask = async (task: OfficeTask): Promise<void> => {
    if (task.status !== 'cancelled') {
      throw new Error(`Task ${task.id} is ${task.status}; only a cancelled task can be reopened.`)
    }
    await service.ensureAllAdvisors()
    const reopened = await officeTasks.update(task.id, {
      reopen: true,
      status: 'planning',
      ownerRole: null,
      stuck: null,
      note: 'Reopened by the user'
    })
    if (reopened.origin === 'user') {
      await sendBriefToPm(briefDeps, reopened)
      if (reopened.intent === 'test') await handoffTestTask(reopened)
      return
    }
    const pm = sessionsApi.findAdvisor('pm')?.id
    if (pm === undefined) throw new Error('The PM session could not be started.')
    await sendStep(
      reopened.id,
      pm,
      'Brief to PM (reopened)',
      `[Office] The user reopened task ${reopened.id} (${reopened.title}); choose one owner again with office_handoff.`
    )
  }

  /** D104: ends a hold without answers: the open questions are withdrawn and the Tech Lead decides by itself. */
  const releaseHold = async (task: OfficeTask): Promise<void> => {
    if (task.status !== 'pending-question') {
      throw new Error(`Task ${task.id} is ${task.status}; only a task on hold can be released.`)
    }
    const tasks = await officeTasks.list()
    const children = tasks.filter((candidate) => candidate.parentId === task.id)
    const withdrawn: OfficeQuestion[] = []
    for (const questionTask of [task, ...children]) {
      withdrawn.push(
        ...(await questionHub.withdrawForTask(
          questionTask.id,
          'Withdrawn: the person released the hold without answering'
        ))
      )
    }

    // The hub was just written: re-read it, so the parent's release sees the withdrawals of its siblings.
    const questions = await questionHub.list()
    const released = await releaseTask(task, questions, 'Hold released by the user')

    const techLead = sessionsApi.findAdvisor('techlead')?.id
    if (techLead === undefined) return
    const questionLines = withdrawn.map((question) => `- ${question.text}`).join('\n')
    await sendStep(
      released.id,
      techLead,
      'Hold released',
      [
        `[Office] The person released the hold on task ${released.id} without answering:`,
        ...(questionLines.length > 0 ? [questionLines] : []),
        '',
        'Decide with your best assumption, say which assumption in the task notes and the report, and continue.'
      ].join('\n')
    )
  }

  /** D104: the person approves a waiting plan; the Tech Lead may now create and assign the developers. */
  const approvePlanTask = async (task: OfficeTask): Promise<void> => {
    const plan = task.plan
    if (plan === undefined || plan.status !== 'waiting') {
      throw new Error(`Task ${task.id} has no plan waiting for approval.`)
    }
    const techLead = sessionsApi.findAdvisor('techlead')?.id
    if (techLead === undefined) throw new Error('The Tech Lead session could not be started.')
    await officeTasks.update(task.id, { plan: { ...plan, status: 'approved' }, note: 'Plan approved by the user' })
    await sendStep(
      task.id,
      techLead,
      'Plan approved',
      `[Office] The person approved your plan for task ${task.id}. Continue: create and assign the developers.`
    )
  }

  /** D104: the person asks for changes; the Tech Lead revises the plan and submits it again. */
  const requestPlanChanges = async (taskId: string, text: string): Promise<void> => {
    const task = await officeTasks.get(taskId)
    if (task === undefined) throw new Error(`No task with id ${taskId}.`)
    const plan = task.plan
    if (plan === undefined || plan.status !== 'waiting') {
      throw new Error(`Task ${task.id} has no plan waiting for approval.`)
    }
    const techLead = sessionsApi.findAdvisor('techlead')?.id
    if (techLead === undefined) throw new Error('The Tech Lead session could not be started.')
    await officeTasks.update(task.id, {
      plan: { ...plan, status: 'changes-requested', feedback: text },
      note: 'Plan changes requested'
    })
    await sendStep(
      task.id,
      techLead,
      'Plan changes',
      `[Office] The person asks for changes to your plan for task ${task.id}:\n${text}\n\nRevise the plan and send it again with office_submit_plan.`
    )
  }

  return {
    escTaskSessions,
    cancelOwnerSession,
    cancelTaskTree,
    cancelTaskForRole,
    cancelTaskAsUser,
    reopenTask,
    releaseHold,
    approvePlanTask,
    requestPlanChanges
  }

}
