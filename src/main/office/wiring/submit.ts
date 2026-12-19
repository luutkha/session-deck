// Office mode (D102): the one path for "send a task to the team" — the window's New task form and
// Jarvis's office_submit_task both use it (D119: a test-only task skips the PM).

import type { OfficeWiringContext } from './context'
import type { OfficeSnapshot } from '../../../shared/officeTypes'
import type { OfficeTask } from '../officeContract'
import { asAcceptance, guessOfficeTaskIntent } from '../officeWiringLogic'
import type { OfficeSubmitTaskInput } from './types'
import { submitTaskToPm } from './briefs'

export interface CreateSubmitDeps extends Pick<OfficeWiringContext, 'briefDeps' | 'buildSnapshot' | 'flowRouteForNewTask' | 'flowVersionForNewTask' | 'handoffTestTask' | 'officeRepos' | 'officeTasks' | 'service'> {}

export interface CreateSubmitCapability extends Pick<OfficeWiringContext, 'submitTaskWithId' | 'submitTask'> {}

export function createSubmit(ctx: CreateSubmitDeps): CreateSubmitCapability {

  const {
    briefDeps,
    buildSnapshot,
    flowRouteForNewTask,
    flowVersionForNewTask,
    handoffTestTask,
    officeRepos,
    officeTasks,
    service
  } = ctx

  /**
   * The one path for "send a task to the team": the IPC handler and OfficeWiring.submitTask both use it. D105: a
   * backlog task is only stored, so nothing is spent on it before the person presses Start.
   */
  const submitTaskWithId = async (
    input: OfficeSubmitTaskInput
  ): Promise<{ readonly task: OfficeTask; readonly snapshot: OfficeSnapshot }> => {
    const repoId = input.repoId?.trim()
    const wanted = repoId !== undefined && repoId.length > 0 ? repoId : undefined
    const options = input.options ?? {}
    const parsedFromTitle = input.title.match(/\b([A-Z]{2,}-\d+|#\d+)\b/)
    const ticketId =
      options.ticketId?.trim().length
        ? options.ticketId.trim()
        : parsedFromTitle?.[1]?.trim().length ? parsedFromTitle[1].trim() : undefined
    // D120: only a clear testing phrase routes a task to the Tester; a lone "test" in the text is a build task.
    const guessedIntent = guessOfficeTaskIntent(input.title, input.description)
    const intent = options.intent ?? input.intent ?? guessedIntent
    // D106: every repo the task spans; the repoId argument (when given) is the first one. Duplicates collapse.
    const extraIds: string[] = []
    for (const raw of options.repoIds ?? []) {
      const id = raw.trim()
      if (id.length === 0 || id === wanted || extraIds.includes(id)) continue
      extraIds.push(id)
    }
    const repoIds = wanted !== undefined ? [wanted, ...extraIds] : extraIds
    // Checked before the task exists: a task pointing at a repo the office does not have would mislead the Tech Lead.
    const officeRepoIds = new Set(officeRepos().map((repo) => repo.id))
    if (repoIds.some((id) => !officeRepoIds.has(id))) {
      throw new Error('That repository is not one of the office repos.')
    }
    const firstRepoId = repoIds[0]
    const testRef = options.testRef ?? input.testRef
    // D120: acceptance criteria come from the form's options (validated) or the API input; a bad one is refused here.
    const acceptance = input.acceptance === undefined ? options.acceptance : asAcceptance(input.acceptance)
    // D121/D122: the person's own flow picks a route for this task; the route is copied onto the task with the plan
    // version, so a later recompile never changes this task (absent = the built-in flow for it).
    const flowRoute = flowRouteForNewTask({ title: input.title, description: input.description, intent })
    const flowRouteId = flowRoute?.id
    const flowVersion = flowRoute === undefined ? undefined : flowVersionForNewTask()
    if (options.backlog === true) {
      // A backlog task must not start the team or spend anything: it waits for the person's Start.
      const task = await officeTasks.create({
        title: input.title,
        description: input.description,
        origin: 'user',
        ...(ticketId !== undefined ? { ticketId } : {}),
        intent,
        backlog: true,
        ...(testRef !== undefined ? { testRef } : {}),
        ...(acceptance !== undefined ? { acceptance } : {}),
        ...(firstRepoId !== undefined ? { repoId: firstRepoId } : {}),
        ...(repoIds.length > 1 ? { repoIds } : {}),
        ...(flowRouteId !== undefined ? { flowRouteId } : {}),
        ...(flowRoute !== undefined ? { flowRoute } : {}),
        ...(flowVersion !== undefined ? { flowVersion } : {}),
        ...(options.priority !== undefined ? { priority: options.priority } : {})
      })
      return { task, snapshot: await buildSnapshot() }
    }
    if (intent === 'test') {
      // D119: a test-only task skips PM entirely: no PM brief and no PM step (lastStep stays the Tester brief).
      const task = await officeTasks.create({
        title: input.title,
        description: input.description,
        origin: 'user',
        ...(ticketId !== undefined ? { ticketId } : {}),
        intent,
        ...(testRef !== undefined ? { testRef } : {}),
        ...(acceptance !== undefined ? { acceptance } : {}),
        ...(firstRepoId !== undefined ? { repoId: firstRepoId } : {}),
        ...(repoIds.length > 1 ? { repoIds } : {}),
        ...(flowRouteId !== undefined ? { flowRouteId } : {}),
        ...(flowRoute !== undefined ? { flowRoute } : {}),
        ...(flowVersion !== undefined ? { flowVersion } : {}),
        ...(options.priority !== undefined ? { priority: options.priority } : {})
      })
      await handoffTestTask(task)
      return { task: (await officeTasks.get(task.id)) ?? task, snapshot: await buildSnapshot() }
    }
    // D119: at submit only the PM starts; the other advisers start when a handoff or ask first needs them.
    const task = await submitTaskToPm(
      { ...briefDeps, tasks: officeTasks, ensureAdvisors: () => service.ensureAdvisor('pm') },
      {
        title: input.title,
        description: input.description,
        ...(ticketId !== undefined ? { ticketId } : {}),
        intent,
        ...(testRef !== undefined ? { testRef } : {}),
        ...(acceptance !== undefined ? { acceptance } : {}),
        ...(firstRepoId !== undefined ? { repoId: firstRepoId } : {}),
        ...(repoIds.length > 1 ? { repoIds } : {}),
        ...(flowRouteId !== undefined ? { flowRouteId } : {}),
        ...(flowRoute !== undefined ? { flowRoute } : {}),
        ...(flowVersion !== undefined ? { flowVersion } : {}),
        ...(options.priority !== undefined ? { priority: options.priority } : {})
      }
    )
    // A priority is not part of the brief, so it is patched after the task exists (the store validates it).
    if (options.priority !== undefined) await officeTasks.update(task.id, { priority: options.priority })
    return { task: (await officeTasks.get(task.id)) ?? task, snapshot: await buildSnapshot() }
  }

  const submitTask = async (input: OfficeSubmitTaskInput): Promise<OfficeSnapshot> =>
    (await submitTaskWithId(input)).snapshot

  return {
    submitTaskWithId,
    submitTask
  }

}
