// Office mode (D121): the person's own flow — the route a task follows, the fields its brief carries and
// the Tester brief a test-only task is handed (D119). The plan and the routes live here.

import type { OfficeWiringContext } from './context'
import { isOfficeRole } from '../../../shared/officeTypes'
import type { OfficeAdvisorRole, OfficeFlowPlan, OfficeFlowRoute, OfficeTaskIntent } from '../../../shared/officeTypes'
import { activeAdvisorRoles } from '../../../shared/officeWorkflow'
import { currentStepIndex, describeRoute, describeStep, pickRoute } from '../../../shared/officeFlowPlan'
import type { OfficeTask } from '../officeContract'
import { buildPmTaskPrompt, buildTechLeadTaskPrompt } from '../officeTaskPrompt'
import type { OfficeTaskAdviser, OfficeTaskAdviserHint, OfficeTaskPromptContext } from '../officeTaskPrompt'
import { lessonsForBrief, similarTasks, similarTasksSection } from '../officeSimilar'
import { testerTestRefLine } from '../officeWiringLogic'
import type { OfficeBriefDeps } from './briefs'

export interface CreateFlowDeps extends Pick<OfficeWiringContext, 'advisorRoles' | 'deps' | 'ensureTesterForTask' | 'getKnownTasks' | 'officeRepos' | 'officeTasks' | 'readLessons' | 'readSettings' | 'sendStep' | 'service' | 'sessionsApi' | 'template' | 'withJiraGuide'> {}

export interface CreateFlowCapability extends Pick<OfficeWiringContext, 'flowPlan' | 'flowRouteFor' | 'flowStepOf' | 'flowRouteForNewTask' | 'flowVersionForNewTask' | 'flowBriefFields' | 'promptContextFor' | 'briefDeps' | 'buildTesterOwnedBrief' | 'handoffTestTask'> {}

export function createFlow(ctx: CreateFlowDeps): CreateFlowCapability {

  const {
    advisorRoles,
    deps,
    ensureTesterForTask,
    getKnownTasks,
    officeRepos,
    officeTasks,
    readLessons,
    readSettings,
    sendStep,
    service,
    sessionsApi,
    template,
    withJiraGuide
  } = ctx

  /**
   * D121: the plan the person saved (absent = the built-in flow), the route a task follows (its own route, else its
   * parent's; a route id the current plan no longer has means the built-in flow) and the route id a new task gets.
   */
  const flowPlan = (): OfficeFlowPlan | undefined => readSettings().flowPlan

  const flowRouteFor = (task: OfficeTask, tasks: readonly OfficeTask[]): OfficeFlowRoute | undefined => {
    // D122: the route copied at submit wins (recompiling the flow never changes a running task); an older task without
    // a copy falls back to looking its id up in the current plan (its parent's id when it has none).
    if (task.flowRoute !== undefined) return task.flowRoute
    const parent = task.parentId === undefined ? undefined : tasks.find((candidate) => candidate.id === task.parentId)
    if (parent?.flowRoute !== undefined) return parent.flowRoute
    const plan = flowPlan()
    if (plan === undefined) return undefined
    const id = task.flowRouteId ?? parent?.flowRouteId
    return id === undefined ? undefined : plan.routes.find((route) => route.id === id)
  }

  // D122: the engine and the drawer share one rule for the current step (officeFlowPlan.currentStepIndex).
  const flowStepOf = (route: OfficeFlowRoute, task: OfficeTask): number => currentStepIndex(route, task.flowStep)

  /** D121: the route a new task gets at submit (absent = the built-in flow for it). */
  const flowRouteForNewTask = (task: {
    readonly title: string
    readonly description: string
    readonly intent?: OfficeTaskIntent
  }): OfficeFlowRoute | undefined => pickRoute(flowPlan(), task)

  /** D122: the plan version a new task's route came from (1 for an older plan without one). */
  const flowVersionForNewTask = (): number | undefined => {
    const plan = flowPlan()
    return plan === undefined ? undefined : plan.version ?? 1
  }

  /** D121: the route written into the PM/Tech Lead briefs ("Feature: BA advises → ... → Report" + its notes). */
  const flowBriefFields = (
    task: OfficeTask,
    tasks: readonly OfficeTask[] = getKnownTasks()
  ): { readonly flowName?: string; readonly flowText?: string } => {
    const route = flowRouteFor(task, tasks)
    if (route === undefined) return {}
    const titleOf = (role: string): string => (isOfficeRole(role) ? template(role).title : role)
    const notes = route.steps.flatMap((step) =>
      step.note === undefined || step.note.trim().length === 0 ? [] : [`${describeStep(step, titleOf)}: ${step.note.trim()}`]
    )
    const described = describeRoute(route, titleOf)
    return { flowName: route.name, flowText: notes.length > 0 ? `${described}\nNotes: ${notes.join('; ')}` : described }
  }

  /**
   * D103: "Tech Lead decides". Every active adviser (except the Tech Lead itself) is a possible consult, with the
   * keywords that point at it; the workflow's intake list is only the "always consult" set, which is empty by default.
   */
  const promptContextFor = (task: OfficeTask): OfficeTaskPromptContext => {    const settings = readSettings()
    const active = activeAdvisorRoles(settings)
    const named = (role: OfficeAdvisorRole): OfficeTaskAdviser => ({ role, title: template(role).title })
    const adviser = (role: OfficeAdvisorRole): OfficeTaskAdviserHint => {
      const roleTemplate = template(role)
      const keywords = settings.workflow.routing.filter((rule) => rule.role === role).flatMap((rule) => rule.keywords)
      return { role, title: roleTemplate.title, summary: roleTemplate.summary, keywords }
    }
    const advisers = active.filter((role) => role !== 'techlead' && role !== 'pm').map(adviser)
    const alwaysConsult = settings.workflow.intake.filter((role) => active.includes(role)).map(named)
    const testerActive = active.includes('tester')
    const reviewerRole = settings.workflow.reviewer
    const reviewer = reviewerRole !== '' && active.includes(reviewerRole) ? named(reviewerRole) : undefined
    // D106: the repos in the person's order (repoIds, or the one repoId), skipping an id Code mode no longer has.
    const repos = officeRepos()
    const repoIds = task.repoIds ?? (task.repoId !== undefined ? [task.repoId] : [])
    const taskRepos = repoIds.flatMap((id) => {
      const match = repos.find((candidate) => candidate.id === id)
      return match === undefined ? [] : [match]
    })
    // D120: the finished tasks whose reports the Tech Lead should read before planning this one.
    const similar = similarTasksSection(
      similarTasks(
        { id: task.id, title: task.title, description: task.description },
        getKnownTasks().map((candidate) => ({
          id: candidate.id,
          title: candidate.title,
          description: candidate.description,
          status: candidate.status,
          ...(candidate.report?.summary !== undefined ? { reportSummary: candidate.report.summary } : {})
        }))
      )
    )
    // D122: the PM may have sized the task itself or its parent; the Tech Lead's brief carries it (S skips advisers).
    const parent = task.parentId === undefined ? undefined : getKnownTasks().find((candidate) => candidate.id === task.parentId)
    const size = task.size ?? parent?.size
    return {
      ...(task.intent !== undefined ? { intent: task.intent } : {}),
      advisers,
      alwaysConsult,
      // A switched-off Tester cannot pass anything, so its gate is off with it (same rule as the Office tools).
      testBeforeDone: settings.workflow.testBeforeDone && testerActive,
      testerActive,
      ...(reviewer !== undefined ? { reviewer } : {}),
      repos: taskRepos,
      // D104/D144: only the newest lessons of this task's repos that share a word with it (at most 8).
      lessons: lessonsForBrief(
        readLessons(),
        task,
        taskRepos.map((repo) => repo.name)
      ),
      approvePlan: settings.workflow.approvePlan,
      // D106: the person's own flow ('' = the built-in prompt).
      workflowPrompt: settings.workflowPrompt,
      ...(task.acceptance !== undefined && task.acceptance.length > 0 ? { acceptance: task.acceptance } : {}),
      ...(similar.length > 0 ? { similar } : {}),
      // D120: absent = on, so an old config keeps the app's own moves.
      autoFlow: settings.workflow.autoFlow !== false,
      maxParallelDevelopers: settings.workflow.maxParallelDevelopers ?? 0,
      // D122: the PM's size for this task (or its parent).
      ...(size !== undefined ? { size } : {}),
      // D121: the person's route of this task (its own or its parent's), when one applies.
      ...flowBriefFields(task)
    }
  }

  /** The brief + send path for a stored task, shared by a new task, a started backlog task and a reopened one. */
  const briefDeps: OfficeBriefDeps = {
    tasks: officeTasks,
    findPm: () => sessionsApi.findAdvisor('pm')?.id,
    // D120: a ticket task's PM brief carries the person's Jira guide while Jira is on.
    brief: (task) => withJiraGuide(buildPmTaskPrompt(task, promptContextFor(task)), task),
    sendStep
  }

  /**
   * Builds the brief typed into a Tester who owns a test-only task (folder + expected outcome).
   */
  const buildTesterOwnedBrief = (
    task: OfficeTask,
    folder: string | undefined,
    expected: string,
    constraints: string
  ): string => {
    const commands = task.repoId === undefined ? undefined : readSettings().repoCommands?.[task.repoId]
    const criteria = (task.acceptance ?? []).map((criterion) => criterion.trim()).filter((criterion) => criterion.length > 0)
    const attempt = task.attempt ?? 0
    const lines = [
      `[Office] Test-only task ${task.id}: ${task.title}`,
      '',
      task.description,
      '',
      `Ticket: ${task.ticketId ?? 'none'}`,
      testerTestRefLine(task.testRef),
      `Expected: ${expected.trim()}`,
      constraints.trim().length > 0 ? `Constraints: ${constraints.trim()}` : undefined,
      folder !== undefined ? `Work folder: ${folder}` : 'Work folder: Office tester workspace (no repo was set on the task).',
      ...(criteria.length > 0
        ? ['', 'Acceptance criteria (check every one, in order; the index is 0-based):', ...criteria.map((criterion, index) => `${index}. ${criterion}`)]
        : []),
      // D120: the repo's own commands and the dispatch number, exactly as the flow's Tester brief carries them.
      commands !== undefined && commands.test.trim().length > 0 ? `Run: ${commands.test.trim()}` : undefined,
      commands !== undefined && commands.build.trim().length > 0 ? `Run: ${commands.build.trim()}` : undefined,
      attempt > 0 ? `This is attempt ${attempt}; pass attempt ${attempt} to office_report.` : undefined,
      '',
      'You own this test-only task. No developer hop is required.',
      'Find how the project runs its tests, run the relevant ones (and the full suite/build when the change is broad), check every acceptance criterion.',
      'Report progress with office_report; finish with office_test_report (pass or fail) and the evidence.',
      'Do not edit product code or commit.',
      'office_test_report on this task fills the Reports inbox; PASS with a ticket auto-raises a Question-hub confirm for posting the Jira QA comment — never invent "needs explicit go" in chat.',
      'When the hub answers yes to that Jira confirm, post with your QA Jira recipes; when no, leave it unposted and wait for close.',
      'Ask BA (ambiguous ACs) or Tech Lead (how-to-test, env, routing) with office_ask first (pass task_id).',
      'Only if they cannot answer — or for true person-only decisions (Jira go, personal secrets, final close-as-not-testable after advisers agree) — call office_raise_question; say in context who you asked.',
      'NEVER ask the real person in your session/terminal. office_report blocked alone only notes the block; ask office roles before raising to the hub.',
      'If you are blocked on routing after Tech Lead, ask PM with office_ask.'
    ]
    return withJiraGuide(lines.filter((line): line is string => line !== undefined).join('\n'), task)
  }

  /**
   * Deterministic test fast-path: Tester owns the work in a ticket-bound session (repo worktree when set).
   */
  const handoffTestTask = async (task: OfficeTask): Promise<void> => {
    if (!advisorRoles().includes('tester')) {
      // Fall back to Tech Lead tester-first when Tester is switched off.
      const techLead = await service.ensureAdvisor('techlead')
      const withIntent: OfficeTask = { ...task, intent: 'test', ownerRole: 'techlead' }
      await officeTasks.update(task.id, {
        ownerRole: 'techlead',
        intent: 'test',
        stuck: null,
        note: 'Auto-routed test task to Tech Lead (Tester off)'
      })
      await sendStep(
        task.id,
        techLead.id,
        'Handoff to Tech Lead (test)',
        withJiraGuide(buildTechLeadTaskPrompt(withIntent, promptContextFor(withIntent)), withIntent)
      )
      return
    }
    const tester = await ensureTesterForTask(task)
    const folder = deps.store.get().sessions.find((session) => session.id === tester.sessionId)?.cwd
    const brief = buildTesterOwnedBrief(
      { ...task, intent: 'test', ownerRole: 'tester', testerSession: tester.sessionId },
      folder,
      'Run the tests and report pass/fail with evidence',
      'Test-only: do not implement features; do not tour BA/SA/DBA'
    )
    await officeTasks.update(task.id, {
      ownerRole: 'tester',
      intent: 'test',
      testerSession: tester.sessionId,
      status: 'in-progress',
      stuck: null,
      note: 'Auto-routed test task to Tester'
    })
    await sendStep(task.id, tester.sessionId, 'Handoff to Tester (test)', brief)
    // D119: a test-only task skips the PM entirely (no brief, no notice): a notice would still cost a PM turn. The
    // board shows the Tester as owner, and the PM hears from the task again only when it must close it.

  }

  return {
    flowPlan,
    flowRouteFor,
    flowStepOf,
    flowRouteForNewTask,
    flowVersionForNewTask,
    flowBriefFields,
    promptContextFor,
    briefDeps,
    buildTesterOwnedBrief,
    handoffTestTask
  }

}
