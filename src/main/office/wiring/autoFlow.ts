// Office mode (D120): the app's own next move — sending a task to the Tester, waking a reviewer, sending it
// back to the developer and closing it (D122: a risky change waits for the person).

import type { OfficeWiringContext } from './context'
import type { OfficeAdvisorRole, OfficeLandMode, OfficeQuestion, OfficeTaskRisk } from '../../../shared/officeTypes'
import { errorMessage } from '../../../shared/guards'
import type { OfficeFlowOutcome, OfficeTask } from '../officeContract'
import { officeFileId } from '../officeLaunch'
import { parentReadyForReport } from '../officeFlow'
import { askReportBrief, backToDeveloperBrief, reviewBrief, riskApprovalText, testerBrief } from '../officeTaskPrompt'
import { REVIEW_DIFF_MAX, runGitSync } from './rules'

export interface CreateAutoFlowDeps extends Pick<OfficeWiringContext, 'addFlow' | 'advisorRoles' | 'deps' | 'ensureTesterForTask' | 'flowRouteFor' | 'flowStepOf' | 'getKnownTasks' | 'io' | 'landTask' | 'officeTasks' | 'questionHub' | 'readSettings' | 'reportError' | 'reviewsDir' | 'riskForTask' | 'sendStep' | 'service' | 'template'> {}

export interface CreateAutoFlowCapability extends Pick<OfficeWiringContext, 'testGate' | 'reviewerRole' | 'reviewerRoles' | 'expectedReviewer' | 'requestTestForTask' | 'requestReviewForTask' | 'sendToDeveloper' | 'askTechLeadForReport' | 'requestRiskApproval' | 'closeByFlow' | 'answerRiskApproval' | 'invalidFlowError'> {}

export function createAutoFlow(ctx: CreateAutoFlowDeps): CreateAutoFlowCapability {

  const {
    addFlow,
    advisorRoles,
    deps,
    ensureTesterForTask,
    flowRouteFor,
    flowStepOf,
    getKnownTasks,
    io,
    landTask,
    officeTasks,
    questionHub,
    readSettings,
    reportError,
    reviewsDir,
    riskForTask,
    sendStep,
    service,
    template
  } = ctx

  // ---- D120: the app's own next move (workflow.autoFlow) ------------------------------------------------------------
  /** D103/D120: a switched-off Tester cannot pass anything, so its gate is off with it. */
  const testGate = (): boolean => readSettings().workflow.testBeforeDone && advisorRoles().includes('tester')

  /** A reviewer the workflow switched off cannot review: treat it as none, like a role that no longer exists. */
  const reviewerRole = (): OfficeAdvisorRole | '' => {
    const role = readSettings().workflow.reviewer
    return role !== '' && advisorRoles().includes(role) ? role : ''
  }

  /**
   * D121: every adviser that may review now: the workflow reviewer plus each 'review' step's role of the saved flow.
   * office_review_report is listed for these roles; the task's own current step picks the one expected next.
   */
  const reviewerRoles = (): readonly OfficeAdvisorRole[] => {
    const roles: OfficeAdvisorRole[] = []
    const workflowReviewer = reviewerRole()
    if (workflowReviewer !== '') roles.push(workflowReviewer)
    const active = advisorRoles()
    for (const route of readSettings().flowPlan?.routes ?? []) {
      for (const step of route.steps) {
        if (step.kind !== 'review' || step.role === undefined) continue
        if (!active.includes(step.role) || roles.includes(step.role)) continue
        roles.push(step.role)
      }
    }
    return roles
  }

  /** D121: the adviser whose review the task's current step asks for, or undefined when it is not a review step. */
  const expectedReviewer = (task: OfficeTask): OfficeAdvisorRole | undefined => {
    const route = flowRouteFor(task, getKnownTasks())
    if (route === undefined) return undefined
    const step = route.steps[flowStepOf(route, task)]
    return step?.kind === 'review' ? step.role : undefined
  }

  /** The old office_request_test path, shared so the flow sends exactly the brief the tool does. */
  const requestTestForTask = async (task: OfficeTask): Promise<OfficeFlowOutcome> => {
    if (task.developerSession === undefined) return { handled: false, text: '' }
    const tester = await ensureTesterForTask(task)
    const folder = deps.store.get().sessions.find((session) => session.id === task.developerSession)?.cwd
    const commands = task.repoId === undefined ? undefined : readSettings().repoCommands?.[task.repoId]
    const attempt = (task.attempt ?? 0) + 1
    await sendStep(
      task.id,
      tester.sessionId,
      'Test request to Tester',
      testerBrief({
        task,
        ...(folder !== undefined ? { folder } : {}),
        ...(commands !== undefined && commands.test.trim().length > 0 ? { testCommand: commands.test } : {}),
        ...(commands !== undefined && commands.build.trim().length > 0 ? { buildCommand: commands.build } : {}),
        attempt
      })
    )
    await officeTasks.update(task.id, {
      note: 'Office sent it to the Tester',
      attempt,
      ...(tester.created ? { testerSession: tester.sessionId } : {})
    })
    addFlow(task.id, `Sent ${task.id} to the Tester (attempt ${attempt})`)
    return { handled: true, text: 'The app sent it to the Tester.' }
  }

  /**
   * Writes the developer branch diff and wakes the reviewer with the brief that names the file. D121: a flow's review
   * step names the adviser and may carry a note for it; without one the workflow reviewer reviews.
   */
  const requestReviewForTask = async (
    task: OfficeTask,
    role?: OfficeAdvisorRole,
    stepNote?: string
  ): Promise<OfficeFlowOutcome> => {
    const reviewer = role !== undefined && advisorRoles().includes(role) ? role : reviewerRole()
    if (reviewer === '') throw new Error('The workflow has no reviewer to send this task to.')
    const session =
      task.developerSession === undefined
        ? undefined
        : deps.store.get().sessions.find((candidate) => candidate.id === task.developerSession)
    if (session === undefined) throw new Error('The developer session is gone; there is no diff to review.')
    const worktree =
      session.worktreeId === undefined
        ? undefined
        : deps.store.get().worktrees?.find((candidate) => candidate.id === session.worktreeId)
    if (worktree === undefined) throw new Error('The developer has no worktree branch to review.')
    const git = deps.runGit ?? runGitSync
    const diff = git(session.cwd, ['diff', `${worktree.baseBranch}...HEAD`])
    if (diff === null) throw new Error('Could not read the developer branch diff.')
    const body = diff.length > REVIEW_DIFF_MAX ? `${diff.slice(0, REVIEW_DIFF_MAX)}\n[diff cut at 2 MB]\n` : diff
    const diffPath = io.join(reviewsDir, `${officeFileId(task.id)}.diff`)
    await io.mkdir(reviewsDir)
    await io.writeFile(diffPath, body)
    const adviser = await service.ensureAdvisor(reviewer)
    const title = template(reviewer).title
    const note = stepNote?.trim() ?? ''
    // D122: the reviewer works in the task's worktree and may run the repo's build/test commands (absent = on).
    const commands = task.repoId === undefined ? undefined : readSettings().repoCommands?.[task.repoId]
    const briefInput = {
      task,
      ...(task.acceptance !== undefined ? { acceptance: task.acceptance } : {}),
      diffPath,
      worktreePath: session.cwd,
      ...(commands !== undefined ? { commands } : {}),
      runsCode: readSettings().workflow.reviewerRunsCode !== false,
      ...(task.test?.summary !== undefined ? { testSummary: task.test.summary } : {}),
      ...(task.attempt !== undefined ? { attempt: task.attempt } : {}),
      ...(note.length > 0 ? { stepNote: note } : {})
    }
    await sendStep(task.id, adviser.id, `Review request to ${title}`, reviewBrief(briefInput))
    await officeTasks.update(task.id, { note: `Office sent it to ${title} for review` })
    addFlow(task.id, `Sent ${task.id} to ${title} for review`)
    return { handled: true, text: `The app sent it to ${title} for review.` }
  }

  /** A fail, "changes" or red CI goes back to the developer with the same attempt its next report must name. */
  const sendToDeveloper = async (
    task: OfficeTask,
    source: 'test' | 'review' | 'ci',
    reason: string
  ): Promise<OfficeFlowOutcome> => {
    if (task.developerSession === undefined) return { handled: false, text: '' }
    const attempt = (task.attempt ?? 0) + 1
    await officeTasks.update(task.id, { status: 'in-progress', attempt, stuck: null })
    await sendStep(
      task.id,
      task.developerSession,
      'Back to the developer',
      backToDeveloperBrief({ taskId: task.id, title: task.title, reason, source, attempt })
    )
    addFlow(task.id, `Sent ${task.id} back to the developer (${source}, attempt ${attempt})`)
    return { handled: true, text: 'The app sent it back to the developer.' }
  }

  /** The last step of a user task: every sub-task is finished, so the Tech Lead writes the report and closes it. */
  const askTechLeadForReport = async (task: OfficeTask, tasks: readonly OfficeTask[]): Promise<void> => {
    const adviser = await service.ensureAdvisor('techlead')
    const children = tasks
      .filter((child) => child.parentId === task.id)
      .map((child) => ({
        id: child.id,
        title: child.title,
        status: child.status,
        ...(child.test !== undefined ? { testVerdict: child.test.verdict } : {}),
        ...(child.review !== undefined ? { reviewVerdict: child.review.verdict } : {})
      }))
    await sendStep(task.id, adviser.id, 'Report request to the Tech Lead', askReportBrief({ task, children }))
    addFlow(task.id, `Asked the Tech Lead for the report of ${task.id}`)
  }

  /**
   * D122: before a risky change lands by itself, ONE Question-hub confirm asks the person. `landStep` is the flow's land
   * step index, or -1 for the built-in auto-land.
   */
  const requestRiskApproval = async (
    task: OfficeTask,
    risk: OfficeTaskRisk,
    landStep: number
  ): Promise<void> => {
    const { text, context } = riskApprovalText(task, risk)
    await questionHub.raiseBatch({
      task: task.id,
      askedBy: task.ownerRole ?? 'techlead',
      context,
      questions: [{ text, kind: 'confirm', recommended: 'yes' }],
      flow: { taskId: task.id, step: landStep, attempt: task.attempt ?? 0 }
    })
    await officeTasks.update(task.id, {
      status: 'pending-question',
      note: `Landing ${task.id} needs your OK: ${text}`
    })
    addFlow(task.id, `Waiting for your approval to land ${task.id}`)
  }

  /** Tested/reviewed work closes; a parent whose last sub-task just closed gets its report request; auto-land runs behind. */
  const closeByFlow = async (
    task: OfficeTask,
    land: boolean,
    mode?: OfficeLandMode,
    landStep = -1,
    gateRisk = true
  ): Promise<OfficeFlowOutcome> => {
    // D122: a risky change is held for the person before auto-land or a flow 'land' step lands it (workflow.riskGate,
    // absent = on). A manual Land click never passes here.
    if (land && gateRisk && readSettings().workflow.riskGate !== false) {
      const risk = await riskForTask(task)
      if (risk?.risky === true) {
        await requestRiskApproval(task, risk, landStep)
        return { handled: true, text: 'The app asked you to approve landing it.' }
      }
    }
    const closed = await officeTasks.update(task.id, { status: 'done', note: 'Closed by Office: tested/reviewed' })
    addFlow(task.id, `Closed ${task.id} as done`)
    const tasks = await officeTasks.list()
    if (closed.parentId !== undefined) {
      const parent = tasks.find((candidate) => candidate.id === closed.parentId)
      if (parent !== undefined && parentReadyForReport(parent, tasks)) await askTechLeadForReport(parent, tasks)
    }
    if (land) {
      // D121: a flow's land step names its mode (merge or PR); otherwise the workflow's own land mode runs.
      void landTask(closed, mode).catch((error: unknown) => {
        reportError('Office auto-land', error)
        void officeTasks
          .update(closed.id, { note: `Land failed: ${errorMessage(error)}` })
          .catch((noteError: unknown) => deps.onError('office auto-land note', noteError))
      })
    }
    return { handled: true, text: 'The app closed the task.' }
  }

  /**
   * D122: the person's answer to a "[risk approval]" question. A yes lands the task with the mode its flow land step
   * names (or the workflow's land mode for the built-in auto-land) and does NOT ask the risk gate again; a no sends the
   * developer the reasons, so the work goes on instead of landing.
   */
  const answerRiskApproval = async (
    task: OfficeTask,
    question: OfficeQuestion,
    approved: boolean
  ): Promise<OfficeFlowOutcome> => {
    const landStep = question.flow?.step ?? -1
    const route = flowRouteFor(task, await officeTasks.list())
    const step = landStep < 0 ? undefined : route?.steps[landStep]
    const mode =
      step?.kind === 'land' && step.landMode !== undefined
        ? step.landMode
        : readSettings().workflow.landMode ?? 'merge'
    if (approved) {
      addFlow(task.id, `You approved landing ${task.id}`)
      return await closeByFlow(task, true, mode, landStep, false)
    }
    const reason = question.context.replace(/^\[risk approval\][^\n]*\n?/, '').trim() || question.text
    await officeTasks.update(task.id, { note: `Landing ${task.id} was not approved: ${reason}` })
    addFlow(task.id, `You did not approve landing ${task.id}: ${reason}`)
    return await sendToDeveloper(task, 'review', reason)
  }

  /** D121: one plain sentence for the window, whatever the PM's answer or the plan's rules got wrong. */
  const invalidFlowError = (error: unknown): Error => {
    const reason = errorMessage(error).trim().replace(/\.$/, '')
    return new Error(`The PM's flow is not valid: ${reason}. Write it more plainly and compile again.`)
  }

  return {
    testGate,
    reviewerRole,
    reviewerRoles,
    expectedReviewer,
    requestTestForTask,
    requestReviewForTask,
    sendToDeveloper,
    askTechLeadForReport,
    requestRiskApproval,
    closeByFlow,
    answerRiskApproval,
    invalidFlowError
  }

}
