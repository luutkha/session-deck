// Office mode (D121): the flow part of the wiring context — the person's own flow, the submit path, the asks
// and the app's own next move (D122). It lives in its own interface so the context file stays readable; the
// OfficeWiringContext extends it, so every capability still sees one typed kernel.

import type {
  OfficeAdvisorRole,
  OfficeFlowPlan,
  OfficeFlowRoute,
  OfficeQuestion,
  OfficeLandMode,
  OfficeRole,
  OfficeSnapshot,
  OfficeTaskIntent,
  OfficeTaskRisk,
} from '../../../shared/officeTypes'
import type { OfficeFlowEvent, OfficeFlowOutcome, OfficeTask } from '../officeContract'
import type { AdviserWindow } from '../officeBudget'
import type { OfficeBriefDeps } from './briefs'
import type { OfficeSubmitTaskInput } from './types'

export interface OfficeWiringFlowContext {
  // ---- the person's own flow
  readonly flowPlan: () => OfficeFlowPlan | undefined
  readonly flowRouteFor: (task: OfficeTask, tasks: readonly OfficeTask[]) => OfficeFlowRoute | undefined
  readonly flowStepOf: (route: OfficeFlowRoute, task: OfficeTask) => number
  readonly flowRouteForNewTask: (task: {
    readonly title: string
    readonly description: string
    readonly intent?: OfficeTaskIntent
  }) => OfficeFlowRoute | undefined
  readonly flowVersionForNewTask: () => number | undefined
  readonly flowBriefFields: (
    task: OfficeTask,
    tasks?: readonly OfficeTask[]
  ) => { readonly flowName?: string; readonly flowText?: string }
  readonly promptContextFor: (task: OfficeTask) => import('../officeTaskPrompt').OfficeTaskPromptContext
  readonly briefDeps: OfficeBriefDeps
  readonly buildTesterOwnedBrief: (
    task: OfficeTask,
    folder: string | undefined,
    expected: string,
    constraints: string
  ) => string
  readonly handoffTestTask: (task: OfficeTask) => Promise<void>

  // ---- submitting a task
  readonly submitTaskWithId: (
    input: OfficeSubmitTaskInput
  ) => Promise<{ readonly task: OfficeTask; readonly snapshot: OfficeSnapshot }>
  readonly submitTask: (input: OfficeSubmitTaskInput) => Promise<OfficeSnapshot>

  // ---- asking an adviser
  readonly askChains: Map<OfficeAdvisorRole, Promise<unknown>>
  readonly asksInFlight: { readonly from: OfficeRole; readonly to: OfficeAdvisorRole }[]
  readonly limitedSessions: Set<string>
  readonly adviserWindows: Map<string, AdviserWindow[]>
  readonly windowsFor: (taskId: string) => readonly AdviserWindow[]
  readonly askRole: (
    role: OfficeAdvisorRole,
    from: OfficeRole,
    question: string,
    options?: { readonly taskId?: string }
  ) => Promise<string>

  // ---- the ticket-bound Tester
  readonly taskSessionSuffix: (task: OfficeTask) => string
  readonly ensureTesterForTask: (
    task: OfficeTask
  ) => Promise<{ readonly sessionId: string; readonly name: string; readonly created: boolean }>
  readonly developerWorktreeCwd: (task: OfficeTask) => Promise<string | undefined>

  // ---- the app's own next move
  readonly testGate: () => boolean
  readonly reviewerRole: () => OfficeAdvisorRole | ''
  readonly reviewerRoles: () => readonly OfficeAdvisorRole[]
  readonly expectedReviewer: (task: OfficeTask) => OfficeAdvisorRole | undefined
  readonly requestTestForTask: (task: OfficeTask) => Promise<OfficeFlowOutcome>
  readonly requestReviewForTask: (
    task: OfficeTask,
    role?: OfficeAdvisorRole,
    stepNote?: string
  ) => Promise<OfficeFlowOutcome>
  readonly sendToDeveloper: (
    task: OfficeTask,
    source: 'test' | 'review' | 'ci',
    reason: string
  ) => Promise<OfficeFlowOutcome>
  readonly askTechLeadForReport: (task: OfficeTask, tasks: readonly OfficeTask[]) => Promise<void>
  readonly requestRiskApproval: (
    task: OfficeTask,
    risk: OfficeTaskRisk,
    landStep: number
  ) => Promise<void>
  readonly closeByFlow: (
    task: OfficeTask,
    land: boolean,
    mode?: OfficeLandMode,
    landStep?: number,
    gateRisk?: boolean
  ) => Promise<OfficeFlowOutcome>
  readonly answerRiskApproval: (
    task: OfficeTask,
    question: OfficeQuestion,
    approved: boolean
  ) => Promise<OfficeFlowOutcome>
  readonly invalidFlowError: (error: unknown) => Error
  readonly compileFlow: (rawPrompt: unknown) => Promise<OfficeFlowPlan>
  readonly requestApprovalForTask: (
    task: OfficeTask,
    note: string,
    risk?: OfficeTaskRisk
  ) => Promise<OfficeFlowOutcome>
  readonly flowEvent: (event: OfficeFlowEvent) => Promise<OfficeFlowOutcome>

}
