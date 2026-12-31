// Office mode (D101, D102): the one place where the Office pieces meet the real app. This file only assembles:
// it builds the Office files under <userData>/office (settings, tasks, questions, hubs, developers.json, reports,
// the advisers' workspace), wires the capabilities in ./wiring together and hands the window a snapshot on every
// change. All IO/timers/ids come in through deps + OfficeWiringIo, so tests run on fakes and never touch Electron.
import { createDefaultIo, type OfficeWiringIo } from './officeWiringLogic'
import type { OfficeJarvisApi, OfficeKnowledgeApi } from './officeContract'
import type { OfficeWiring, OfficeWiringDeps } from './wiring/types'
import { createKernel } from './wiring/kernel'
import { createStores } from './wiring/stores'
import { createSessions } from './wiring/sessions'
import { createMessaging } from './wiring/messaging'
import { createSnapshot } from './wiring/snapshot'
import { createService } from './wiring/service'
import { createRemote } from './wiring/remote'
import { createSetup } from './wiring/setup'
import { createTester } from './wiring/tester'
import { createFlow } from './wiring/flow'
import { createSubmit } from './wiring/submit'
import { createAsks } from './wiring/asks'
import { createAutoFlow } from './wiring/autoFlow'
import { createFlowEngine } from './wiring/flowEngine'
import { createQueue } from './wiring/queue'
import { createAnswers } from './wiring/answers'
import { createBudgets } from './wiring/budgets'
import { createTaskActions } from './wiring/taskActions'
import { createTaskCancel } from './wiring/taskCancel'
import { createLand } from './wiring/land'
import { createPrPoll } from './wiring/prPoll'
import { createTaskLinks } from './wiring/taskLinks'
import { createTeam } from './wiring/team'
import { createImports } from './wiring/imports'
import { createKnowledge } from './wiring/knowledge'
import { createRecovery } from './wiring/recovery'
import { createWatchdog } from './wiring/watchdog'
import { createPmRound } from './wiring/pmRound'
import { createQuota } from './wiring/quota'
import { createTools } from './wiring/tools'
import { createJarvisHelpers } from './wiring/jarvisHelpers'
import { createJarvisTasks } from './wiring/jarvisTasks'
import { createJarvisOffice } from './wiring/jarvisOffice'
import { createJarvisContent } from './wiring/jarvisContent'
import { createHandlers } from './wiring/handlers'
import { createLifecycle } from './wiring/lifecycle'

export { findDeveloper } from './officeWiringLogic'
export type { OfficeWiringIo } from './officeWiringLogic'
export type { OfficeWiring, OfficeWiringDeps, OfficeSubmitTaskInput } from './wiring/types'
export type { OfficeBriefDeps, OfficeReportDeps, OfficeSubmitTaskDeps } from './wiring/briefs'
export {
  readTaskReport,
  saveTaskReport,
  sendBriefToPm,
  sendBriefToTechLead,
  submitTaskToPm,
  submitTaskToTechLead
} from './wiring/briefs'
export type { OfficeSessionOverride } from './wiring/rules'
export { scopeBlockersFor, sessionOverrideFor } from './wiring/rules'

export function createOfficeWiring(deps: OfficeWiringDeps, overrides: Partial<OfficeWiringIo> = {}): OfficeWiring {
  const io: OfficeWiringIo = { ...createDefaultIo(deps.appVersion), ...overrides }

  // The capabilities that need each other are wired through these slots: each one is filled before the wiring
  // is used, and the callbacks below are only ever called at runtime, never while the wiring is being built.
  let snapshot!: ReturnType<typeof createSnapshot>
  let service!: ReturnType<typeof createService>
  let remote!: ReturnType<typeof createRemote>
  let flow!: ReturnType<typeof createFlow>
  let queue!: ReturnType<typeof createQueue>
  let answers!: ReturnType<typeof createAnswers>
  let budgets!: ReturnType<typeof createBudgets>
  let taskActions!: ReturnType<typeof createTaskActions>
  let land!: ReturnType<typeof createLand>
  let prPoll!: ReturnType<typeof createPrPoll>
  let pmRound!: ReturnType<typeof createPmRound>

  const base = { deps, io }

  const kernel = createKernel({ ...base, pushNow: () => snapshot.pushNow() })
  const withKernel = { ...base, ...kernel }

  const stores = createStores({
    ...withKernel,
    reportError: (where, error) => snapshot.reportError(where, error),
    pushNow: () => snapshot.pushNow(),
    drainDeveloperQueue: () => queue.drainDeveloperQueue(),
    maybeAutoStartBacklog: () => taskActions.maybeAutoStartBacklog()
  })
  const withStores = { ...withKernel, ...stores }

  const sessions = createSessions({
    ...withStores,
    flowRouteFor: (task, tasks) => flow.flowRouteFor(task, tasks)
  })
  const withSessions = { ...withStores, ...sessions }

  const messaging = createMessaging({ ...withSessions })
  const withMessaging = { ...withSessions, ...messaging }

  snapshot = createSnapshot({
    ...withMessaging,
    readLessons: () => service.readLessons(),
    dayCapInForce: () => budgets.dayCapInForce(),
    runningDevelopers: () => queue.runningDevelopers(),
    maxDevelopers: () => queue.maxDevelopers(),
    remoteView: () => remote.remoteView()
  })
  const withSnapshot = { ...withMessaging, ...snapshot }

  service = createService({
    ...withSnapshot,
    reportError: (where, error) => snapshot.reportError(where, error)
  })
  const withService = { ...withSnapshot, ...service }

  remote = createRemote({
    ...withService,
    applyAnswers: (answersIn) => answers.applyAnswers(answersIn),
    reportError: (where, error) => snapshot.reportError(where, error),
    pushNow: () => snapshot.pushNow()
  })
  const withRemote = { ...withService, ...remote }

  const setup = createSetup({ ...withRemote })
  const withSetup = { ...withRemote, ...setup }

  const tester = createTester({ ...withSetup })
  const withTester = { ...withSetup, ...tester }

  flow = createFlow({ ...withTester })
  const withFlow = { ...withTester, ...flow }

  const submit = createSubmit({ ...withFlow })
  const withSubmit = { ...withFlow, ...submit }

  const asks = createAsks({ ...withSubmit })
  const withAsks = { ...withSubmit, ...asks }

  const autoFlow = createAutoFlow({
    ...withAsks,
    landTask: (task, mode) => land.landTask(task, mode),
    riskForTask: (task) => land.riskForTask(task)
  })
  const withAutoFlow = { ...withAsks, ...autoFlow }

  const flowEngine = createFlowEngine({
    ...withAutoFlow,
    riskForTask: (task) => land.riskForTask(task)
  })
  const withFlowEngine = { ...withAutoFlow, ...flowEngine }

  queue = createQueue({ ...withFlowEngine })
  const withQueue = { ...withFlowEngine, ...queue }

  answers = createAnswers({ ...withQueue })
  const withAnswers = { ...withQueue, ...answers }

  budgets = createBudgets({
    ...withAnswers,
    applyAnswers: (answersIn) => answers.applyAnswers(answersIn),
    drainDeveloperQueue: () => queue.drainDeveloperQueue()
  })
  const withBudgets = { ...withAnswers, ...budgets }

  taskActions = createTaskActions({ ...withBudgets })
  const taskCancel = createTaskCancel({ ...withBudgets, ...taskActions })
  const withTaskActions = { ...withBudgets, ...taskActions, ...taskCancel }

  land = createLand({
    ...withTaskActions,
    ensurePrPoll: () => prPoll.ensurePrPoll(),
    runLifecycleCleanup: (tasks, mergedTaskIds) => pmRound.runLifecycleCleanup(tasks, mergedTaskIds)
  })
  const withLand = { ...withTaskActions, ...land }

  prPoll = createPrPoll({
    ...withLand,
    runLifecycleCleanup: (tasks, mergedTaskIds) => pmRound.runLifecycleCleanup(tasks, mergedTaskIds)
  })
  const withPrPoll = { ...withLand, ...prPoll }

  const taskLinks = createTaskLinks({ ...withPrPoll })
  const withTaskLinks = { ...withPrPoll, ...taskLinks }

  const team = createTeam({ ...withTaskLinks })
  const withTeam = { ...withTaskLinks, ...team }

  const imports = createImports({ ...withTeam })
  const withImports = { ...withTeam, ...imports }

  const knowledge = createKnowledge({ ...withImports })
  const withKnowledge = { ...withImports, ...knowledge }

  const recovery = createRecovery({ ...withKnowledge })
  const withRecovery = { ...withKnowledge, ...recovery }

  const watchdog = createWatchdog({ ...withRecovery })
  const withWatchdog = { ...withRecovery, ...watchdog }

  pmRound = createPmRound({ ...withWatchdog })
  const withPmRound = { ...withWatchdog, ...pmRound }

  const quota = createQuota({ ...withPmRound })
  const withQuota = { ...withPmRound, ...quota }

  const tools = createTools({ ...withQuota })
  const withTools = { ...withQuota, ...tools }

  const jarvisHelpers = createJarvisHelpers({ ...withTools })
  const withJarvisHelpers = { ...withTools, ...jarvisHelpers }

  const jarvisTasks = createJarvisTasks({ ...withJarvisHelpers })
  const jarvisOffice = createJarvisOffice({ ...withJarvisHelpers })
  const jarvisContent = createJarvisContent({ ...withJarvisHelpers })

  const jarvisApi: OfficeJarvisApi = { ...jarvisTasks, ...jarvisOffice, ...jarvisContent }
  const knowledgeApi: OfficeKnowledgeApi = knowledge.knowledgeApi

  const handlers = createHandlers({ ...withJarvisHelpers })

  return createLifecycle({
    ...withJarvisHelpers,
    jarvisApi,
    knowledgeApi,
    registerOfficeIpc: handlers.registerIpc
  })
}
