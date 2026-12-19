// Office mode (D101): the tools the Office sessions call and the MCP host that serves them (D120: the
// host names the caller, so every tool's log line says who acted).

import type { OfficeWiringContext } from './context'
import { routeByWorkflow } from '../../../shared/officeWorkflow'
import { renderPrompt } from '../../../shared/officeTemplates'
import type { OfficeToolDeps } from '../officeContract'
import { createOfficeMcpHost } from '../officeMcpHost'
import { buildTechLeadTaskPrompt } from '../officeTaskPrompt'
import { createOfficeTools } from '../officeTools'
import { findDeveloper } from '../officeWiringLogic'
import { runGitSync } from './rules'

export interface CreateToolsDeps extends Pick<OfficeWiringContext, 'addActivity' | 'advisorRoles' | 'askRole' | 'buildTesterOwnedBrief' | 'cancelTaskForRole' | 'createDeveloperWithSetup' | 'deps' | 'developerSlotFree' | 'ensureTesterForTask' | 'expectedReviewer' | 'flowEvent' | 'getKnownTasks' | 'io' | 'jiraEnabled' | 'knowledgeHub' | 'launchOptionsFor' | 'logTool' | 'nudgeTask' | 'officeRepos' | 'officeTasks' | 'promptContextFor' | 'questionHub' | 'readSettings' | 'reportError' | 'reviewerRole' | 'reviewerRoles' | 'saveLessons' | 'saveReport' | 'sendOfficeText' | 'sendStep' | 'service' | 'sessionsApi' | 'template' | 'templateFor' | 'testGate'> {}

export interface CreateToolsCapability extends Pick<OfficeWiringContext, 'toolDeps' | 'host'> {}

export function createTools(ctx: CreateToolsDeps): CreateToolsCapability {

  const {
    addActivity,
    advisorRoles,
    askRole,
    buildTesterOwnedBrief,
    cancelTaskForRole,
    createDeveloperWithSetup,
    deps,
    developerSlotFree,
    ensureTesterForTask,
    expectedReviewer,
    flowEvent,
    getKnownTasks,
    io,
    jiraEnabled,
    knowledgeHub,
    launchOptionsFor,
    logTool,
    nudgeTask,
    officeRepos,
    officeTasks,
    promptContextFor,
    questionHub,
    readSettings,
    reportError,
    reviewerRole,
    reviewerRoles,
    saveLessons,
    saveReport,
    sendOfficeText,
    sendStep,
    service,
    sessionsApi,
    template,
    templateFor,
    testGate
  } = ctx

  const toolDeps: OfficeToolDeps = {
    tasks: officeTasks,
    questions: questionHub,
    template,
    advisorRoles,
    askRole,
    suggestAdvisor: (question, except) => {
      const wanted = routeByWorkflow(question, readSettings())
      if (wanted === undefined || wanted === except || !advisorRoles().includes(wanted)) return undefined
      return wanted
    },
    approvePlan: () => readSettings().workflow.approvePlan,
    notifyPlan: (taskId) => {
      const task = getKnownTasks().find((candidate) => candidate.id === taskId)
      deps.notify('Office: plan to approve', task?.title ?? taskId)
      deps.playSound('office-question')
    },
    saveLessons,
    createDeveloper: async (input) => {
      // D122: the assigned task lets its size or route pick the new developer's model and effort.
      const forTask = input.taskId === undefined ? undefined : await officeTasks.get(input.taskId)
      const created = await createDeveloperWithSetup(input, forTask)
      return { sessionId: created.id, name: created.name }
    },
    listDevelopers: () => sessionsApi.developers(),
    sendPrompt: async (sessionId, text) => {
      // D119: a long prompt goes to briefs/ too; send_prompt refuses anything over 4000 characters.
      await sendOfficeText(sessionId, sessionId, text)
    },
    // D123: the PM's office_nudge; the task lookup keeps the tool's error plain, and the message rides along.
    nudgeTask: async (taskId, message) => {
      const task = await officeTasks.get(taskId)
      if (task === undefined) throw new Error(`No task with id ${taskId}.`)
      await nudgeTask(task, message)
    },
    // D119: the ONE cancel path: the window's Cancel, Jarvis and every tool's "cancelled" call this.
    cancelTask: async (taskId, byRole) => cancelTaskForRole(taskId, byRole),
    findDeveloper: (nameOrId) => findDeveloper(sessionsApi.developers(), nameOrId),
    techLeadSession: () => sessionsApi.findAdvisor('techlead')?.id,
    pmSession: () => sessionsApi.findAdvisor('pm')?.id,
    testerSessionExists: (sessionId) =>
      deps.store.get().sessions.some((session) => session.id === sessionId && session.officeRole === 'tester'),
    ensureAdvisor: async (role) => {
      const session = await service.ensureAdvisor(role)
      return { sessionId: session.id, name: session.name }
    },
    handoffBrief: (task, role, expected, constraints) => {
      if (role === 'techlead') {
        const ctx = promptContextFor(task)
        const base = buildTechLeadTaskPrompt(task, ctx)
        const handoff = [
          '',
          'PM handoff:',
          `- Expected: ${expected.trim()}`,
          constraints.trim().length > 0 ? `- Constraints: ${constraints.trim()}` : undefined
        ]
          .filter((line): line is string => line !== undefined)
          .join('\n')
        return `${base}\n${handoff}`.trim()
      }
      if (role === 'tester') {
        const folder =
          task.testerSession !== undefined
            ? deps.store.get().sessions.find((session) => session.id === task.testerSession)?.cwd
            : undefined
        return buildTesterOwnedBrief(task, folder, expected, constraints)
      }
      return [
        `[Office] PM handed you task ${task.id}: ${task.title}`,
        '',
        task.description,
        '',
        `Ticket: ${task.ticketId ?? 'none'}`,
        `Intent: ${task.intent ?? 'build'}`,
        `Expected: ${expected.trim()}`,
        constraints.trim().length > 0 ? `Constraints: ${constraints.trim()}` : undefined,
        '',
        'You own this next step for your role. Finish it, then tell PM (or Tech Lead for build work) what should happen next.',
        'Do not tour other advisers unless a concrete blocker requires one.'
      ]
        .filter((line): line is string => line !== undefined)
        .join('\n')
    },
    // D120: the host passes the caller per call, so each tool's log line can name the role or developer that acted.
    log: (tool, detail, taskId) => {
      if (taskId === undefined || taskId.trim().length === 0) return
      addActivity({ at: io.now(), taskId, actor: tool, kind: 'tool', text: `${tool}: ${detail}` })
    },
    sendStep,
    saveReport,
    repos: officeRepos,
    reviewer: reviewerRole,
    // D121: the flow's review roles may review too; the task's own current step says which one is expected now.
    reviewerRoles,
    expectedReviewer,
    // D103: a switched-off Tester cannot pass anything, so its gate is off with it.
    testBeforeDone: testGate,
    developerFolder: (sessionId) => deps.store.get().sessions.find((session) => session.id === sessionId)?.cwd,
    ensureTester: ensureTesterForTask,
    // D120: the app's flow, the developer slots and the repo's own build/test commands.
    flowEvent,
    developerSlotFree,
    repoCommands: (repoId) => readSettings().repoCommands?.[repoId],
    // D122: the reviewer works in the task's worktree and may run the repo's commands (absent = on).
    reviewerRunsCode: () => readSettings().workflow.reviewerRunsCode !== false,
    // D120: with no Jira guide the tools must not raise the "post the QA comment?" confirm.
    jiraEnabled
  }

  const host = createOfficeMcpHost({
    userDataDir: deps.userDataDir,
    join: io.join,
    newToken: io.newToken,
    writeFileSync: io.writeFileSync,
    readFileSync: io.readFileSync,
    mkdirSync: io.mkdirSync,
    runGit: deps.runGit ?? runGitSync,
    startServer: io.startServer,
    toolsFor: (caller) => {
      const session = deps.store.get().sessions.find((candidate) => candidate.id === caller.sessionId)
      return createOfficeTools(
        { ...caller, ...(session?.name !== undefined ? { sessionName: session.name } : {}) },
        { ...toolDeps, log: (tool, detail, taskId) => logTool(caller, tool, detail, taskId) }
      )
    },
    renderTemplatePrompt: (role) => {
      const roleTemplate = template(role)
      return renderPrompt(roleTemplate, knowledgeHub.hubPath(roleTemplate.hubFolder))
    },
    templateFor,
    launchOptionsFor,
    onError: (message) => reportError('Office MCP server', message)
  })

  return {
    toolDeps,
    host
  }

}
