// Office mode (D102): the answers — a held task is released, its owner is told and the flow moves on
// (D121, D122). D119: the Jira-go confirm of a test-only PASS closes that task.

import type { OfficeWiringContext } from './context'
import type { OfficeAnswerInput, OfficeQuestion } from '../../../shared/officeTypes'
import { errorMessage } from '../../../shared/guards'
import type { OfficeTask } from '../officeContract'
import { jiraPostBrief } from '../officeTaskPrompt'
import { answeredQuestionsForTask, buildAnswersMessage, isJiraGoQuestion, openQuestionsForTask, questionsForTask } from '../officeWiringLogic'

export interface CreateAnswersDeps extends Pick<OfficeWiringContext, 'answerRiskApproval' | 'deps' | 'flowEvent' | 'jiraEnabled' | 'jiraGuide' | 'officeTasks' | 'questionHub' | 'reportError' | 'sendStep' | 'sessionsApi'> {}

export interface CreateAnswersCapability extends Pick<OfficeWiringContext, 'releaseTask' | 'tellOwnerAnswers' | 'applyAnswers'> {}

export function createAnswers(ctx: CreateAnswersDeps): CreateAnswersCapability {

  const {
    answerRiskApproval,
    deps,
    flowEvent,
    jiraEnabled,
    jiraGuide,
    officeTasks,
    questionHub,
    reportError,
    sendStep,
    sessionsApi
  } = ctx

  // ---- D102: answers, task actions, developers, repos -------------------------------------------------------------
  /**
   * Puts a held task back where it was before the questions, and its parent too once nothing else waits on the parent.
   * A task that is not on hold is left alone (its state was changed by someone else in the meantime).
   */
  const releaseTask = async (
    task: OfficeTask,
    questions: readonly OfficeQuestion[],
    note = 'All questions answered'
  ): Promise<OfficeTask> => {
    if (task.status !== 'pending-question') return task
    const released = await officeTasks.update(task.id, {
      status: task.heldFrom ?? 'in-progress',
      heldFrom: null,
      note
    })
    if (task.parentId === undefined) return released

    const parent = await officeTasks.get(task.parentId)
    if (parent === undefined || parent.status !== 'pending-question') return released
    if (openQuestionsForTask(questions, parent).length > 0) return released
    // A sibling still waiting for the person keeps the parent on hold: the person's task is not done being blocked.
    const tasks = await officeTasks.list()
    const siblingOpen = tasks.some(
      (candidate) => candidate.parentId === parent.id && openQuestionsForTask(questions, candidate).length > 0
    )
    if (siblingOpen) return released
    await officeTasks.update(parent.id, {
      status: parent.heldFrom ?? 'in-progress',
      heldFrom: null,
      note
    })
    return released
  }

  /**
   * One message with every answer of the task, sent to whoever owns the work (Tester session, else Tech Lead / PM)
   * so they can continue without reading the Question hub themselves.
   */
  const tellOwnerAnswers = async (task: OfficeTask, questions: readonly OfficeQuestion[]): Promise<void> => {
    const text = buildAnswersMessage(task, answeredQuestionsForTask(questions, task))
    const targets: { readonly sessionId: string; readonly label: string }[] = []
    if (task.testerSession !== undefined && (task.ownerRole === 'tester' || task.intent === 'test')) {
      targets.push({ sessionId: task.testerSession, label: 'Answers to Tester' })
    }
    const techLead = sessionsApi.findAdvisor('techlead')?.id
    if (techLead !== undefined && task.ownerRole !== 'tester') {
      targets.push({ sessionId: techLead, label: 'Answers to the Tech Lead' })
    }
    if (targets.length === 0) {
      const pm = sessionsApi.findAdvisor('pm')?.id
      if (pm !== undefined) targets.push({ sessionId: pm, label: 'Answers to PM' })
      else if (techLead !== undefined) targets.push({ sessionId: techLead, label: 'Answers to the Tech Lead' })
    }
    for (const target of targets) {
      try {
        await sendStep(task.id, target.sessionId, target.label, text)
      } catch (error) {
        reportError('office answers notification', error)
        try {
          await officeTasks.update(task.id, {
            note: `Could not tell ${target.label.replace(/^Answers to /, '')} the answers: ${errorMessage(error)}`
          })
        } catch (noteError) {
          deps.onError('office answers note', noteError)
        }
      }
    }
  }

  /**
   * D102: saves the answers, then releases each task that has no open question left and tells the owner once per
   * task. A task with even one open question stays on hold and nothing is sent for it.
   */
  const applyAnswers = async (answers: readonly OfficeAnswerInput[]): Promise<void> => {
    const answered = await questionHub.answerMany(answers)
    const questions = await questionHub.list()
    for (const taskId of [...new Set(answered.map((question) => question.task))]) {
      const task = await officeTasks.get(taskId)
      if (task === undefined) continue
      // D119: a cancelled (or already closed) task never gets "continue the task now" for a late answer.
      if (task.status === 'cancelled' || task.status === 'done') continue
      if (openQuestionsForTask(questions, task).length > 0) continue
      // D119: the Jira-go confirm of a test-only PASS is answered after the Tester's report: the Tester hears it first.
      const jiraGoAnswered = answered.some(
        (question) => questionsForTask([question], task).length > 0 && isJiraGoQuestion(question, task)
      )
      // D121/D122: the answer to an 'approve' step of the person's flow (or a risky land) moves the flow on. An
      // older question without the flow ref still counts by its context marker.
      const flowAnswer = answered.find(
        (question) =>
          questionsForTask([question], task).length > 0 &&
          (question.flow !== undefined || question.context.startsWith('[flow approval]'))
      )
      const released = await releaseTask(task, questions)
      if (flowAnswer !== undefined) {
        const approved = (flowAnswer.answerData?.selected ?? []).includes('yes')
        const outcome = flowAnswer.context.startsWith('[risk approval]')
          ? await answerRiskApproval(released, flowAnswer, approved)
          : await flowEvent({
              kind: 'person-approved',
              taskId: released.id,
              approved,
              text: flowAnswer.answerData?.text.trim() || (approved ? 'Approved.' : 'Not approved.'),
              // D122: the step and attempt the question was raised for, so an older answer never moves the flow.
              ...(flowAnswer.flow !== undefined
                ? { step: flowAnswer.flow.step, attempt: flowAnswer.flow.attempt }
                : {})
            })
        // Handled: the app already sent the next step; telling the owner "continue now" as well would double it.
        if (outcome.handled) continue
      }
      await tellOwnerAnswers(released, questions)
      if (jiraGoAnswered) {
        // The report already exists, so the close asks for no new one (the tool path's rule, done directly here).
        await officeTasks.update(released.id, { status: 'done', note: 'Closed after the Jira answer' })
        // D120: a yes with a Jira guide: the Tester posts the QA comment the way the person's guide says.
        const saidYes = answered.some(
          (question) =>
            questionsForTask([question], task).length > 0 &&
            isJiraGoQuestion(question, task) &&
            (question.answerData?.selected ?? []).includes('yes')
        )
        const ticketId = task.ticketId?.trim() ?? ''
        const testerId = released.testerSession ?? task.testerSession
        if (saidYes && jiraEnabled() && ticketId.length > 0 && testerId !== undefined) {
          try {
            await sendStep(
              task.id,
              testerId,
              'Post the Jira QA comment',
              jiraPostBrief({ ticketId, guide: jiraGuide() })
            )
          } catch (error) {
            reportError('Jira QA comment', error)
          }
        }
      }
    }
  }

  return {
    releaseTask,
    tellOwnerAnswers,
    applyAnswers
  }

}
