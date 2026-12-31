// Office mode (D121): the flow engine — the PM compiles the person's flow, an approve step asks the
// person and the engine moves the task on when the answer comes (D122: an older answer moves nothing).

import type { OfficeWiringContext } from './context'
import { OFFICE_FLOW_PROMPT_MAX } from '../../../shared/officeTypes'
import type { OfficeFlowPlan, OfficeTaskRisk } from '../../../shared/officeTypes'
import { asFlowPlan, currentStepIndex, flowCompilePrompt, parseFlowAnswer } from '../../../shared/officeFlowPlan'
import { errorMessage, isRecord } from '../../../shared/guards'
import type { OfficeFlowEvent, OfficeFlowOutcome, OfficeTask } from '../officeContract'
import { decideFlow } from '../officeFlow'

export interface CreateFlowEngineDeps extends Pick<OfficeWiringContext, 'addFlow' | 'advisorRoles' | 'askRole' | 'askTechLeadForReport' | 'closeByFlow' | 'deps' | 'flowRouteFor' | 'invalidFlowError' | 'io' | 'officeTasks' | 'questionHub' | 'readSettings' | 'reportError' | 'requestReviewForTask' | 'requestTestForTask' | 'reviewerRole' | 'riskForTask' | 'sendToDeveloper' | 'service' | 'template' | 'testGate'> {}

export interface CreateFlowEngineCapability extends Pick<OfficeWiringContext, 'compileFlow' | 'requestApprovalForTask' | 'flowEvent'> {}

export function createFlowEngine(ctx: CreateFlowEngineDeps): CreateFlowEngineCapability {

  const {
    addFlow,
    advisorRoles,
    askRole,
    askTechLeadForReport,
    closeByFlow,
    deps,
    flowRouteFor,
    invalidFlowError,
    io,
    officeTasks,
    questionHub,
    readSettings,
    reportError,
    requestReviewForTask,
    requestTestForTask,
    reviewerRole,
    riskForTask,
    sendToDeveloper,
    service,
    template,
    testGate
  } = ctx

  /** D121: asks the PM to compile the person's flow, then validates it; the window previews it before any Save. */
  const compileFlow = async (rawPrompt: unknown): Promise<OfficeFlowPlan> => {
    const prompt = typeof rawPrompt === 'string' ? rawPrompt.trim() : ''
    if (prompt.length === 0) throw new Error('Write the flow first.')
    if (prompt.length > OFFICE_FLOW_PROMPT_MAX) {
      throw new Error(`The flow must be at most ${String(OFFICE_FLOW_PROMPT_MAX)} characters.`)
    }
    await service.ensureAdvisor('pm')
    const roles = advisorRoles().filter((role) => role !== 'tester')
    const answer = await askRole(
      'pm',
      'techlead',
      flowCompilePrompt(
        prompt,
        roles.map((role) => ({ role, title: template(role).title }))
      )
    )
    let parsed: unknown
    try {
      parsed = parseFlowAnswer(answer)
    } catch (error) {
      throw invalidFlowError(error)
    }
    try {
      return asFlowPlan(isRecord(parsed) ? { ...parsed, prompt } : parsed, roles, io.now())
    } catch (error) {
      throw invalidFlowError(error)
    }
  }

  /**
   * D121: a flow's 'approve' step raises ONE Question-hub confirm and holds the task until the person answers. The hub's
   * own change hook sends the notice and plays the question sound; applyAnswers moves the task on.
   */
  const requestApprovalForTask = async (
    task: OfficeTask,
    note: string,
    risk?: OfficeTaskRisk
  ): Promise<OfficeFlowOutcome> => {
    const trimmed = note.trim()
    // D122: the confirm is tied to its task, step and attempt, is asked by the task's owner, and times out when the
    // step says so. A risky change carries its reasons, so the person sees why the flow is asking.
    const route = flowRouteFor(task, await officeTasks.list())
    const stepIndex = route === undefined ? (task.flowStep ?? 0) : currentStepIndex(route, task.flowStep)
    const step = route?.steps[stepIndex]
    const reasons = risk?.risky === true ? ` It looks risky because: ${risk.reasons.join('; ')}.` : ''
    const text = `Approve "${task.title}" to go on?${trimmed.length > 0 ? ` ${trimmed}` : ''}${reasons}`
    const context = `[flow approval] Your flow asks for your OK at this step.${reasons}`
    const raised = await questionHub.raiseBatch({
      task: task.id,
      askedBy: task.ownerRole ?? 'techlead',
      context,
      questions: [{ text, kind: 'confirm', recommended: 'yes' }],
      flow: { taskId: task.id, step: stepIndex, attempt: task.attempt ?? 0 },
      ...(step?.timeoutMinutes !== undefined
        ? { expiresAt: io.now() + step.timeoutMinutes * 60_000 }
        : {})
    })
    await officeTasks.update(task.id, {
      status: 'pending-question',
      note: `Question ${raised[0]?.id ?? ''} raised to the Question hub: ${text}`
    })
    addFlow(task.id, `Waiting for your approval of ${task.id}`)
    return { handled: true, text: 'The app asked you to approve it.' }
  }

  /**
   * D120: after a developer, Tester or reviewer report the app decides the next move itself. Any failure leaves the old
   * behaviour in place (the tool wakes the Tech Lead/PM), so a broken flow never loses the work.
   */
  const flowEvent = async (event: OfficeFlowEvent): Promise<OfficeFlowOutcome> => {
    let task = await officeTasks.get(event.taskId)
    if (task === undefined) return { handled: false, text: '' }
    const settings = readSettings()
    const route = flowRouteFor(task, await officeTasks.list())
    // D121: a test-only task with no route keeps the D114/D120 tool logic (the report and the Jira-go question).
    if (event.kind === 'test-verdict' && task.intent === 'test' && route === undefined) {
      return { handled: false, text: '' }
    }
    // D122: a worker that reports again after a usage-limit pause has evidently got past the limit (an OpenCode developer
    // printed a quota line, then carried on and finished; seen in a real run). Keeping the pause froze the flow forever.
    if (event.kind !== 'person-approved' && task.paused?.reason === 'quota') {
      try {
        task = await officeTasks.update(task.id, {
          paused: null,
          note: 'Continued: its worker reported again after the usage limit'
        })
        addFlow(task.id, `Lifted the usage-limit pause of ${task.id}: its worker reported again`)
      } catch (error) {
        deps.onError('office quota pause', error)
      }
    }
    // D122: a developer reporting done after a base sync has merged it, so the mark is no longer needed.
    if (event.kind === 'developer-done' && task.syncBase !== undefined) {
      try {
        task = await officeTasks.update(task.id, { syncBase: null })
      } catch (error) {
        deps.onError('office sync base', error)
      }
    }
    // D122: the risk of the change is computed only when the step the flow is about to reach is an approve step.
    let risk: OfficeTaskRisk | undefined
    // An 'always' approve step needs no risk check, and a failed check counts as unknown (the step then asks, since
    // officeFlow skips only a step known to be not risky).
    if (route !== undefined) {
      const next = route.steps[currentStepIndex(route, task.flowStep) + 1]
      if (next?.kind === 'approve' && next.when !== 'always') {
        try {
          risk = await riskForTask(task)
        } catch (error) {
          deps.onError('office risk check', error)
        }
      }
    }
    const decision = decideFlow(event, task, {
      autoFlow: settings.workflow.autoFlow !== false,
      testBeforeDone: testGate(),
      reviewer: reviewerRole(),
      autoLand: settings.workflow.autoLand === true,
      reviewBeforeLand: settings.workflow.reviewBeforeLand,
      ...(route !== undefined ? { route } : {}),
      landMode: settings.workflow.landMode ?? 'merge',
      ...(risk !== undefined ? { risky: risk.risky } : {})
    })
    try {
      if (decision.kind === 'none') return { handled: false, text: '' }
      // D122: an answer for an older step or attempt is noted, and nothing moves.
      if (decision.kind === 'stale-approval') {
        const text = 'An answer for an older step was recorded; nothing moved.'
        await officeTasks.update(task.id, { note: text })
        addFlow(task.id, text)
        return { handled: true, text }
      }
      // D121: every move records the step it moved to, so the task's current step is the route's own index.
      const nextStep = 'nextStep' in decision ? decision.nextStep : undefined
      if (nextStep !== undefined) task = await officeTasks.update(task.id, { flowStep: nextStep })
      // D122: a skipped approve step leaves its own line in the story.
      if (decision.note !== undefined && decision.kind !== 'request-approval') {
        task = await officeTasks.update(task.id, { note: decision.note })
        addFlow(task.id, decision.note)
      }
      if (decision.kind === 'request-test') return await requestTestForTask(task)
      if (decision.kind === 'request-review') {
        const step = route === undefined || decision.nextStep === undefined ? undefined : route.steps[decision.nextStep]
        return await requestReviewForTask(task, decision.role, step?.note)
      }
      if (decision.kind === 'request-approval') return await requestApprovalForTask(task, decision.note, risk)
      if (decision.kind === 'back-to-developer') {
        return await sendToDeveloper(task, event.kind === 'test-verdict' ? 'test' : 'review', decision.reason)
      }
      if (decision.kind === 'close') {
        // D122: a flow 'land' step passes its index for the risk confirm; the built-in auto-land uses -1.
        return await closeByFlow(task, decision.land, decision.landMode, decision.nextStep ?? -1)
      }
      await askTechLeadForReport(task, await officeTasks.list())
      return { handled: true, text: 'The app asked the Tech Lead for the report.' }
    } catch (error) {
      reportError('Office flow', error)
      try {
        await officeTasks.update(task.id, { note: `The app could not continue the flow: ${errorMessage(error)}` })
      } catch (noteError) {
        deps.onError('office flow note', noteError)
      }
      return { handled: false, text: '' }
    }
  }

  return {
    compileFlow,
    requestApprovalForTask,
    flowEvent
  }

}
