// Office mode (D101): the wiring's own life — start, the launch extras a session gets, the snapshot the
// window asks for and stop. The IPC channels live next door (handlers.ts) and are called from here.

import type { OfficeWiringContext } from './context'
import type { OfficeSnapshot } from '../../../shared/officeTypes'
import type { Session } from '../../../shared/types'
import type { LaunchExtras } from '../../app/startOptions'
import { nextAgentErrorState } from '../officeAutoRecovery'
import { recoveryOn } from '../../../shared/officeRecovery'
import type { OfficeSubmitTaskInput, OfficeWiring } from './types'

export interface CreateLifecycleDeps extends Pick<OfficeWiringContext, 'agentErrors' | 'buildSnapshot' | 'continueQuotaTasks' | 'continueRestartTasks' | 'defaultHubRoot' | 'deps' | 'host' | 'io' | 'jarvisApi' | 'knowledgeApi' | 'launchOptionsFor' | 'limitedSessions' | 'markAsked' | 'officeDir' | 'officeTasks' | 'pauseForQuota' | 'pauseLostTasks' | 'questionHub' | 'readSettings' | 'reconcileRemote' | 'registerOfficeIpc' | 'reportError' | 'seedNewOffice' | 'setKnownOpenQuestionIds' | 'setKnownTasks' | 'startBudgetCheck' | 'startPmRound' | 'startPrPoll' | 'startStuckWatch' | 'stopBudgetCheck' | 'stopPmRound' | 'stopPrPoll' | 'stopPush' | 'stopRemote' | 'stopStuckWatch' | 'submitTask' | 'subscribeToStore' | 'workspaceDir'> {}

export function createLifecycle(ctx: CreateLifecycleDeps): OfficeWiring {

  const {
    agentErrors,
    buildSnapshot,
    continueQuotaTasks,
    continueRestartTasks,
    defaultHubRoot,
    deps,
    host,
    io,
    jarvisApi,
    knowledgeApi,
    launchOptionsFor,
    limitedSessions,
    markAsked,
    officeDir,
    officeTasks,
    pauseForQuota,
    pauseLostTasks,
    questionHub,
    readSettings,
    reconcileRemote,
    registerOfficeIpc,
    reportError,
    seedNewOffice,
    setKnownOpenQuestionIds,
    setKnownTasks,
    startBudgetCheck,
    startPmRound,
    startPrPoll,
    startStuckWatch,
    stopBudgetCheck,
    stopPmRound,
    stopPrPoll,
    stopPush,
    stopRemote,
    stopStuckWatch,
    submitTask,
    subscribeToStore,
    workspaceDir
  } = ctx

  /** D105: on start, a task whose owner is not working is paused; Continue resends its last step. Once per app run. */
  let recovered = false

  // ---- lifecycle -------------------------------------------------------------------------------------------------
  return {
    async start(): Promise<void> {
      try {
        await io.mkdir(officeDir)
        await io.mkdir(workspaceDir)
        await io.mkdir(defaultHubRoot)
        await seedNewOffice()
        await host.start()
        // Seed the caches so a change can be told apart from what was already there when the app opened.
        try {
          setKnownTasks(await officeTasks.list())
        } catch (error) {
          deps.onError('office tasks', error)
        }
        try {
          const questions = await questionHub.list()
          setKnownOpenQuestionIds(new Set(questions.filter((question) => question.status === 'open').map((question) => question.id)))
        } catch (error) {
          deps.onError('office question hub', error)
        }
        // D104: a person who left the phone page on expects it back after a restart.
        await reconcileRemote()
        subscribeToStore()
        // D105: once per app run, the work nobody is doing any more is paused (a step to resend), then the budget timer
        // starts watching the spend.
        if (!recovered) {
          recovered = true
          await pauseLostTasks()
          // D120/D143: unless turned off, the work a restart paused continues by itself once Office is up.
          if (recoveryOn(readSettings().recovery, 'autoContinueAfterRestart')) {
            void continueRestartTasks().catch((error: unknown) => reportError('Office restart continue', error))
          }
        }
        startBudgetCheck()
        startStuckWatch()
        // D123: the PM reads the board every 15 minutes while work is open; idle sessions are checked on the same tick.
        startPmRound()
        // D120: an open PR is polled from now on (the first timer is only made when one is open).
        startPrPoll()
      } catch (error) {
        // Office is an extra mode: a folder that cannot be made must never stop the app from opening.
        deps.onError('office start', error)
      }
    },

    launchExtrasFor(session: Session): LaunchExtras {
      if (session.officeRole === undefined) return {}
      const agent = session.agent ?? 'claude'
      // D106: a developer may run on OpenCode, D107: or Cursor, D108: and so may an adviser.
      if (agent === 'opencode' || agent === 'cursor') {
        const extras = host.launchExtrasFor({ id: session.id, role: session.officeRole, agent, cwd: session.cwd })
        // D104: without its config the session would run with none of the Office tools while looking like an office one.
        // D107: for Cursor that is either the server or its project files (the host reported which).
        if (extras.opencodeConfig === undefined && extras.cursorArgs === undefined) {
          reportError(
            'Office MCP server',
            `${session.name} started without the Office tools: the Office MCP server is not running or its launch files could not be written.`
          )
        }
        return extras
      }
      if (agent !== 'claude') return {}
      const claudeArgs = [...host.launchArgsFor({ id: session.id, role: session.officeRole })]
      // D104: an empty list means the host never started, so the session would run with none of the Office tools:
      // it would look like an office session and silently not be one.
      if (claudeArgs.length === 0) {
        reportError(
          'Office MCP server',
          `${session.name} started without the Office tools: the Office MCP server is not running.`
        )
      } else {
        // D120: the adviser's template effort rides along; D122: a developer or Tester created for a small/flow task
        // may have one too (only Claude takes --effort).
        const effort = launchOptionsFor({ id: session.id, role: session.officeRole }).effort
        if (effort !== '' && !claudeArgs.includes('--effort')) claudeArgs.push('--effort', effort)
      }
      return { claudeArgs }
    },


    registerIpc(): void {
      registerOfficeIpc()
    },

    snapshot(): Promise<OfficeSnapshot> {
      markAsked()
      return buildSnapshot()
    },

    submitTask(input: OfficeSubmitTaskInput): Promise<OfficeSnapshot> {
      // A submit is a change the person caused; mark asked so the task store's change push reaches the window.
      markAsked()
      return submitTask(input)
    },

    // D105: Claude's usage limit and the window reset; the controller and the quota autopilot call these.
    onUsageLimit(sessionId: string): void {
      limitedSessions.add(sessionId)
      void pauseForQuota(sessionId).catch((error: unknown) => reportError('Office quota', error))
    },

    onQuotaReset(): void {
      void continueQuotaTasks().catch((error: unknown) => reportError('Office quota reset', error))
    },

    onAgentError(sessionId: string, reason: string): void {
      // Only Office sessions are retried; the watchdog decides when (1, 3, then 10 minutes) and whether it is on.
      if (deps.store.get().sessions.find((session) => session.id === sessionId)?.officeRole === undefined) return
      agentErrors.set(sessionId, nextAgentErrorState(agentErrors.get(sessionId), reason, io.now()))
    },

    // D103: Jarvis builds every adviser's knowledge hub from a folder (office_knowledge.ts holds the rules).
    knowledge: knowledgeApi,

    // D105: Jarvis runs the team through these (officeJarvisTools.ts holds the schemas).
    jarvis: jarvisApi,

    async stop(): Promise<void> {
      stopPush()
      stopBudgetCheck()
      stopStuckWatch()
      // D123: no PM round (and no idle removal) runs after the Office stops.
      stopPmRound()
      // D120: no PR poll runs after the Office stops (the next start makes a new one if a PR is open).
      stopPrPoll()
      await stopRemote()
      await host.stop()
    }
  }

}
