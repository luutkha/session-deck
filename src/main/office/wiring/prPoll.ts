// Office mode (D120): the open pull request is polled — its checks, its merge and its close. A newly red
// CI sends the developer the CI brief; a merged PR lands and closes the task.

import type { OfficeWiringContext } from './context'
import { readPrStatus } from '../officePr'
import { isDefaultIntegrationBranch } from '../officeWiringLogic'
import { PR_POLL_MS } from './rules'

export interface CreatePrPollDeps extends Pick<OfficeWiringContext, 'addFlow' | 'deps' | 'developerWorktreeOf' | 'getKnownTasks' | 'ghRunForPr' | 'io' | 'officeTasks' | 'reportError' | 'runLifecycleCleanup' | 'sendToDeveloper' | 'sleepTaskSessions'> {}

export interface CreatePrPollCapability extends Pick<OfficeWiringContext, 'ensurePrPoll' | 'pollOpenPrs' | 'stopPrPoll' | 'startPrPoll'> {}

export function createPrPoll(ctx: CreatePrPollDeps): CreatePrPollCapability {

  const {
    addFlow,
    deps,
    developerWorktreeOf,
    getKnownTasks,
    ghRunForPr,
    io,
    officeTasks,
    reportError,
    runLifecycleCleanup,
    sendToDeveloper,
    sleepTaskSessions
  } = ctx

  // ---- D120: an open PR is polled (checks, merged, closed) ---------------------------------------------------------
  let prPollTimer: ReturnType<typeof setTimeout> | null = null
  let prPollRunning = false

  const hasOpenPr = (): boolean => getKnownTasks().some((task) => task.pr?.state === 'open')

  /** A poll timer must never keep the app alive on its own (Node's Timeout has unref; tests use a number). */
  const unrefTimer = (timer: ReturnType<typeof setTimeout>): void => {
    const maybe = timer as unknown as { unref?: () => void }
    if (typeof maybe.unref === 'function') maybe.unref()
  }

  /** D120: reads every open PR; a newly red CI sends the developer the CI brief, merged lands and closes the task. */
  const pollOpenPrs = async (): Promise<void> => {
    const tasks = await officeTasks.list()
    for (const task of tasks) {
      const pr = task.pr
      if (pr === undefined || pr.state !== 'open') continue
      const found = developerWorktreeOf(task)
      if (found === undefined) continue
      try {
        const status = await readPrStatus(found.session.cwd, pr.number, ghRunForPr, io.now)
        // Compare with the state before this read: a CI that stays red is not sent back twice.
        const ciJustFailed = status.checks === 'fail' && pr.checks !== 'fail'
        const updated = await officeTasks.update(task.id, { pr: status })
        if (status.state === 'merged') {
          const message = `Merged PR #${status.number}`
          const landed = { at: io.now(), message }
          let closed = updated
          if (updated.status !== 'done') {
            closed = await officeTasks.update(task.id, { status: 'done', landed, note: message })
            sleepTaskSessions(closed)
          } else {
            closed = await officeTasks.update(task.id, { landed, note: message })
          }
          addFlow(task.id, message)
          // D145: a PR merged into main/master triggers the same lifecycle cleanup as a local land.
          if (isDefaultIntegrationBranch(found.worktree.baseBranch)) {
            void runLifecycleCleanup([closed], new Set([closed.id])).catch((error: unknown) =>
              deps.onError('office lifecycle cleanup after PR merge', error)
            )
          }
          continue
        }
        if (status.state === 'closed') {
          await officeTasks.update(task.id, { note: `PR #${status.number} was closed` })
          continue
        }
        if (ciJustFailed) {
          const names = status.failing ?? []
          const reason = names.length > 0 ? `CI checks failed: ${names.join(', ')}` : 'CI checks failed'
          await sendToDeveloper(updated, 'ci', reason)
        }
      } catch (error) {
        reportError('Office PR poll', error)
      }
    }
  }

  /** Schedules the 2-minute poll only while an open PR exists; the callback reschedules itself while one remains. */
  const schedulePrPoll = (): void => {
    if (!prPollRunning || prPollTimer !== null || !hasOpenPr()) return
    prPollTimer = io.setTimeout(() => {
      prPollTimer = null
      void pollOpenPrs()
        .catch((error: unknown) => deps.onError('office PR poll', error))
        .finally(() => {
          if (prPollRunning) schedulePrPoll()
        })
    }, PR_POLL_MS)
    unrefTimer(prPollTimer)
  }

  const ensurePrPoll = (): void => {
    schedulePrPoll()
  }

  /** D120: no PR poll runs after the Office stops (the next start makes a new one if a PR is open). */
  const startPrPoll = (): void => {
    if (!prPollRunning) {
      prPollRunning = true
      ensurePrPoll()
    }
  }

  const stopPrPoll = (): void => {
    prPollRunning = false
    if (prPollTimer !== null) {
      io.clearTimeout(prPollTimer)
      prPollTimer = null
    }
  }

  return {
    ensurePrPoll,
    pollOpenPrs,
    stopPrPoll,
    startPrPoll
  }

}
