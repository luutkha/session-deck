// Office mode (D109): what a task card links to — its brief file or its pull request page (D120) — and the
// one action path the window and Jarvis share.

import type { OfficeWiringContext } from './context'
import type { OfficeTaskAction } from '../../../shared/officeTypes'
import type { OfficeTask } from '../officeContract'
import type { OfficeWiringDeps } from './types'

export interface CreateTaskLinksDeps extends Pick<OfficeWiringContext, 'approvePlanTask' | 'briefsDir' | 'cancelTaskAsUser' | 'continueTask' | 'io' | 'landTask' | 'markReviewedTask' | 'nudgeTask' | 'officeTasks' | 'releaseHold' | 'reopenTask' | 'rerouteTask' | 'retryTask' | 'startBacklogTask'> {}

export interface CreateTaskLinksCapability extends Pick<OfficeWiringContext, 'openTaskLink' | 'resolveTask' | 'taskAction'> {}

export function createTaskLinks(ctx: CreateTaskLinksDeps): CreateTaskLinksCapability {

  const {
    approvePlanTask,
    briefsDir,
    cancelTaskAsUser,
    continueTask,
    io,
    landTask,
    markReviewedTask,
    nudgeTask,
    officeTasks,
    releaseHold,
    reopenTask,
    rerouteTask,
    retryTask,
    startBacklogTask
  } = ctx

  /**
   * D120: opens what a task card links to, resolved in main (the renderer never names a path): its PR page when the URL
   * is http(s), or its brief file only when it sits inside the Office briefs folder.
   */
  const openTaskLink = async (
    shell: NonNullable<OfficeWiringDeps['shell']>,
    taskId: string,
    kind: 'brief' | 'pr'
  ): Promise<void> => {
    const task = await officeTasks.get(taskId)
    if (task === undefined) throw new Error(`No task with id ${taskId}.`)
    if (kind === 'pr') {
      const url = task.pr?.url.trim() ?? ''
      if (!/^https?:\/\//i.test(url)) throw new Error('This task has no pull request to open.')
      await shell.openExternal(url)
      return
    }
    const briefPath = task.briefPath?.trim() ?? ''
    if (briefPath.length === 0) throw new Error('This task has no brief file to open.')
    const root = io.resolve(briefsDir)
    const target = io.resolve(briefPath)
    const inside = target.toLowerCase().startsWith(`${root.toLowerCase()}${io.sep}`)
    if (!inside) throw new Error("The task's brief is outside the Office briefs folder.")
    await shell.openPath(target)
  }

  /** D109: a task by id or exact title (case-insensitive); an ambiguous title is refused, not guessed. */
  const resolveTask = async (reference: string): Promise<OfficeTask> => {
    const wanted = reference.trim()
    const tasks = await officeTasks.list()
    let matches = tasks.filter((task) => task.id === wanted)
    if (matches.length === 0) {
      matches = tasks.filter((task) => task.title.trim().toLowerCase() === wanted.toLowerCase())
    }
    if (matches.length === 0) throw new Error(`No task with the id or exact title "${wanted}".`)
    if (matches.length > 1) throw new Error(`More than one task is titled "${wanted}"; give its id instead.`)
    return matches[0]
  }

  const taskAction = async (taskId: string, action: OfficeTaskAction): Promise<void> => {
    const task = await officeTasks.get(taskId)
    if (task === undefined) throw new Error(`No task with id ${taskId}.`)
    if (action === 'retry') return retryTask(task)
    // A nudge keeps the task's real last step (nudgeTask restores it), so Retry still resends the work.
    if (action === 'nudge') return nudgeTask(task)
    if (action === 'reroute') return rerouteTask(task)
    if (action === 'reopen') return reopenTask(task)
    if (action === 'release') return releaseHold(task)
    if (action === 'approve-plan') return approvePlanTask(task)
    if (action === 'land') return landTask(task)
    if (action === 'continue') return continueTask(task)
    if (action === 'start') return startBacklogTask(task)
    if (action === 'mark-reviewed') return markReviewedTask(task)
    return cancelTaskAsUser(task)
  }

  return {
    openTaskLink,
    resolveTask,
    taskAction
  }

}
