// Office mode (D143): the auto recovery — a hung owner is interrupted, a temporary error is retried and a
// usage limit or a day budget continues the task by itself when its window is over.

import type { OfficeWiringContext } from './context'
import type { OfficeAdvisorRole, OfficeTaskStuck } from '../../../shared/officeTypes'
import type { OfficeTask } from '../officeContract'
import { API_RETRY_DELAYS_MS, AUTO_RETRY_BACKOFF_MS, HANG_CONTINUE_PROMPT, HANG_ESC_SETTLE_MS, HANG_QUIET_MS, STAGE_LEFT, STUCK_NUDGE_MS, STUCK_SLOW_CHECKS_MAX, apiRetryDecision, apiRetryPrompt, dayBudgetPauseDue, isHung, nextStuckAction, quotaPauseDue } from '../officeAutoRecovery'
import type { AgentErrorState } from '../officeAutoRecovery'
import { sendBriefToPm } from './briefs'

export interface CreateRecoveryDeps extends Pick<OfficeWiringContext, 'addFlow' | 'briefDeps' | 'continueTask' | 'deps' | 'io' | 'isPmOwned' | 'limitedSessions' | 'nudgeTask' | 'officeTasks' | 'reportError' | 'resendLastStep' | 'sendOfficeText' | 'service' | 'sessionNameOf'> {}

export interface CreateRecoveryCapability extends Pick<OfficeWiringContext, 'agentErrors' | 'hangs' | 'autoFailures' | 'backingOff' | 'stuckMarker' | 'resumeDayBudgetIfDue' | 'resumeQuotaPauseIfDue' | 'recoverHang' | 'noticeWaitingForInput' | 'retryAgentError' | 'climbStuckLadder'> {}

export function createRecovery(ctx: CreateRecoveryDeps): CreateRecoveryCapability {

  const {
    addFlow,
    briefDeps,
    continueTask,
    deps,
    io,
    isPmOwned,
    limitedSessions,
    nudgeTask,
    officeTasks,
    reportError,
    resendLastStep,
    sendOfficeText,
    service,
    sessionNameOf
  } = ctx

  // ---- D143: auto recovery ------------------------------------------------------------------------------------------
  /** D143: the latest temporary error per session (overloaded API, 5xx, timeout), with the retries sent for it. */
  const agentErrors = new Map<string, AgentErrorState>()
  /** D143: tasks whose working owner was interrupted for a hang (once); `notified` = then left for the person. */
  const hangs = new Map<string, { readonly at: number; readonly notified: boolean }>()
  /** D143: "waiting for input" notices already given, by task and the moment the session started waiting. */
  const inputNotices = new Set<string>()
  /** D143: a failed automatic quota resume (by task) or adviser summary (by role) waits AUTO_RETRY_BACKOFF_MS. */
  const autoFailures = new Map<string, number>()
  const backingOff = (key: string, now: number): boolean => now - (autoFailures.get(key) ?? Number.NEGATIVE_INFINITY) < AUTO_RETRY_BACKOFF_MS

  const stuckMarker = (role: OfficeAdvisorRole, message: string, now: number, stage: number): OfficeTaskStuck => ({
    role,
    message,
    at: now,
    count: stage
  })

  /** D144: a pause by the per-day budget continues by itself on the next local day (a per-task cap stays manual). */
  const resumeDayBudgetIfDue = async (task: OfficeTask, now: number): Promise<void> => {
    const paused = task.paused
    if (paused?.reason !== 'budget' || paused.scope !== 'day' || task.lastStep === undefined) return
    if (!dayBudgetPauseDue(paused.at, now) || backingOff(`day:${task.id}`, now)) return
    try {
      await continueTask(task)
      addFlow(task.id, 'Auto recovery: a new day started, so the day budget is free again and the task continued')
    } catch (error) {
      autoFailures.set(`day:${task.id}`, now)
      reportError('Office day budget continue', error)
    }
  }

  /** D143: a task paused by a usage limit continues once its window reset, without waiting for the reset notice. */
  const resumeQuotaPauseIfDue = async (task: OfficeTask, now: number, useOpencodeWindow: boolean): Promise<void> => {
    const paused = task.paused
    if (paused?.reason !== 'quota' || task.lastStep === undefined) return
    const agent = deps.store.get().sessions.find((session) => session.id === task.lastStep?.sessionId)?.agent
    const opencode = useOpencodeWindow ? (deps.opencodeQuota?.() ?? null) : null
    if (!quotaPauseDue({ pausedAt: paused.at, agent, claudeResetAt: deps.claudeResetAt?.() ?? null, opencode, now })) return
    if (backingOff(`quota:${task.id}`, now)) return
    limitedSessions.delete(task.lastStep.sessionId)
    try {
      await continueTask(task)
      addFlow(task.id, 'Auto recovery: the usage limit reset, so the task continued')
    } catch (error) {
      // Reported once per backoff, not every minute. Continue clears the pause first, so the ladder takes it from here.
      autoFailures.set(`quota:${task.id}`, now)
      reportError('Office quota continue', error)
    }
  }

  /**
   * D143: a working owner whose screen stayed quiet for HANG_QUIET_MS: Esc, then "continue" once. Still hung after as
   * long again: the task is marked stuck and the person is told once.
   */
  const recoverHang = async (task: OfficeTask, sessionId: string, now: number): Promise<void> => {
    const runtime = deps.getRuntime(sessionId)
    const hung = isHung({
      activity: runtime?.activity,
      lastOutputAt: deps.lastOutputAt?.(sessionId),
      activityAt: runtime?.activityAt,
      now
    })
    const hang = hangs.get(task.id)
    if (!hung) {
      if (hang !== undefined && !hang.notified) hangs.delete(task.id)
      return
    }
    if (hang === undefined) {
      hangs.set(task.id, { at: now, notified: false })
      try {
        await deps.runJarvisTool('press_keys', { session: sessionId, keys: ['esc'] })
        await io.sleep(HANG_ESC_SETTLE_MS)
        // 'now': the interrupted turn may still read as working, and a queued prompt would wait for a Stop that never comes.
        await deps.runJarvisTool('send_prompt', { session: sessionId, text: HANG_CONTINUE_PROMPT, when: 'now' })
      } catch (error) {
        deps.onError('office hang recovery', error)
      }
      const minutes = String(Math.round(HANG_QUIET_MS / 60_000))
      await officeTasks.update(task.id, {
        note: `Auto recovery: no screen output for ${minutes}m while working; interrupted it and asked it to continue`
      })
      addFlow(task.id, `Auto recovery: ${sessionNameOf(sessionId)} hung; interrupted and asked to continue`)
      return
    }
    if (hang.notified || now - hang.at < HANG_QUIET_MS) return
    hangs.set(task.id, { at: hang.at, notified: true })
    const reason = 'Hung again after an automatic interrupt; left for the person'
    await officeTasks.update(task.id, {
      stuck: stuckMarker(task.ownerRole ?? 'pm', reason, now, STAGE_LEFT),
      note: `Auto recovery: ${reason}`
    })
    deps.notify(`Office: ${task.title} is stuck`, reason)
    deps.playSound('office-question')
  }

  /** D143: a session waiting at a prompt or menu is never typed into; the person is told once per wait. */
  const noticeWaitingForInput = async (task: OfficeTask, sessionId: string, now: number): Promise<void> => {
    const since = deps.getRuntime(sessionId)?.activityAt ?? task.lastStep?.at ?? task.updatedAt
    if (now - since < STUCK_NUDGE_MS) return
    const key = `${task.id}:${String(since)}`
    if (inputNotices.has(key)) return
    inputNotices.add(key)
    const reason = `${sessionNameOf(sessionId)} is waiting for input in its terminal`
    await officeTasks.update(task.id, { note: `Auto recovery: ${reason}; nothing was typed into it` })
    addFlow(task.id, `Auto recovery: ${reason}`)
    deps.notify(`Office: ${task.title} needs you`, `${reason}. Open the session to answer it.`)
    deps.playSound('office-question')
  }

  /**
   * D143: an idle owner whose last turn ended on a temporary error gets "continue" after 1, 3, then 10 minutes.
   * true = handled here (a retry was sent or one is still waiting), so the stuck ladder holds off.
   */
  const retryAgentError = async (task: OfficeTask, sessionId: string, now: number): Promise<boolean> => {
    const state = agentErrors.get(sessionId)
    const decision = apiRetryDecision(state, now)
    if (decision === 'none' || decision === 'exhausted' || state === undefined) return false
    if (decision === 'wait') return true
    const attempt = state.retries + 1
    agentErrors.set(sessionId, { ...state, retries: attempt, retriedAt: now })
    try {
      await sendOfficeText(task.id, sessionId, apiRetryPrompt(task.id, state.reason, attempt), task.id)
    } catch (error) {
      deps.onError('office api retry', error)
    }
    const total = String(API_RETRY_DELAYS_MS.length)
    await officeTasks.update(task.id, {
      note: `Auto recovery: retry ${String(attempt)}/${total} after a temporary error (${state.reason})`
    })
    addFlow(task.id, `Auto recovery: retry ${String(attempt)}/${total} → ${sessionNameOf(sessionId)}`)
    return true
  }

  /**
   * D143: the stuck ladder for an idle owner: nudge, resend the last step, then the PM (or, for a PM-owned task, the
   * person), then a slow check every 30 minutes (3 at most). Each move is a task note and an activity line.
   */
  const climbStuckLadder = async (task: OfficeTask, now: number, ownerActivityAt: number | undefined): Promise<void> => {
    // The owner's own last turn counts as progress too: each move waits for 5 quiet minutes after it.
    const lastAt = Math.max(task.lastStep?.at ?? task.updatedAt, ownerActivityAt ?? Number.NEGATIVE_INFINITY)
    const stage = task.stuck?.count ?? 0
    const decision = nextStuckAction({
      idleMs: now - lastAt,
      sinceMarkMs: now - Math.max(task.stuck?.at ?? lastAt, ownerActivityAt ?? Number.NEGATIVE_INFINITY),
      stage,
      pmOwned: isPmOwned(task)
    })
    if (decision.action === 'none') return
    const role = task.ownerRole ?? task.stuck?.role ?? 'pm'
    const minutes = String(Math.round((now - lastAt) / 60_000))
    if (decision.action === 'reroute') {
      await officeTasks.update(task.id, {
        // The PM's own ladder starts from the beginning (a stored marker needs a stage of 1 or more).
        stuck: null,
        ownerRole: null,
        note: `Stuck watchdog: handed to the PM after ${role} stayed idle for ${minutes}m`
      })
      addFlow(task.id, `Stuck watchdog: handed to the PM (${role} stayed idle)`)
      const refreshed = await officeTasks.get(task.id)
      if (refreshed === undefined) return
      try {
        await service.ensureAdvisor('pm')
        await sendBriefToPm(briefDeps, refreshed)
      } catch (error) {
        deps.onError('office stuck reroute', error)
      }
      return
    }
    if (decision.action === 'notify') {
      const reason = `No progress for ${minutes}m; left for the person`
      await officeTasks.update(task.id, {
        stuck: stuckMarker(role, reason, now, decision.stage),
        note: 'Stuck watchdog: waiting for the person'
      })
      addFlow(task.id, 'Stuck watchdog: left for the person')
      // D120: the person is told once, when the ladder reaches them, so a stuck task is not silent.
      deps.notify(`Office: ${task.title} is stuck`, reason)
      deps.playSound('office-question')
      return
    }
    const words =
      decision.action === 'nudge'
        ? { message: 'nudged the owner', note: `nudged ${role}` }
        : decision.action === 'resend'
          ? { message: 'resent the last step', note: `resent the last step to ${role}` }
          : {
              message: `slow check ${String(decision.stage - STAGE_LEFT)}/${String(STUCK_SLOW_CHECKS_MAX)}`,
              note: `slow check ${String(decision.stage - STAGE_LEFT)} on ${role}`
            }
    try {
      if (decision.action === 'resend') await resendLastStep(task)
      else await nudgeTask(task)
    } catch (error) {
      deps.onError('office stuck nudge', error)
    }
    // A slow check keeps "left for the person" in the message so the card still says the person is needed.
    const left = decision.action === 'slow-check' ? '; left for the person' : ''
    await officeTasks.update(task.id, {
      stuck: stuckMarker(role, `No progress for ${minutes}m; ${words.message}${left}`, now, decision.stage),
      note: `Stuck watchdog: ${words.note}`
    })
    addFlow(task.id, `Stuck watchdog: ${words.note}`)
  }

  return {
    agentErrors,
    hangs,
    autoFailures,
    backingOff,
    stuckMarker,
    resumeDayBudgetIfDue,
    resumeQuotaPauseIfDue,
    recoverHang,
    noticeWaitingForInput,
    retryAgentError,
    climbStuckLadder
  }

}
