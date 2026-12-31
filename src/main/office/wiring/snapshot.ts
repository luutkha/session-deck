// Office mode (D109): the snapshot the window sees and the change pushes that keep it current (D120). The
// banner's failures and the asked-flag live here, so the wiring owns one place for both.

import type { OfficeWiringContext } from './context'
import type { OfficeErrorEntry, OfficeSettingsFile, OfficeSnapshot } from '../../../shared/officeTypes'
import { flowWarnings } from '../../../shared/officeFlowPlan'
import { IPC } from '../../../shared/ipc'
import { errorMessage } from '../../../shared/guards'
import { flowLoadWarnings } from '../officeConfigFile'
import { buildOfficeSnapshot } from '../officeSnapshot'
import { cleanableDevelopers } from '../officeRecovery'
import { resolvedHubRoot, resolvedQuestionPath } from '../officeWiringLogic'
import { ERRORS_MAX, SNAPSHOT_THROTTLE_MS } from './rules'

export interface CreateSnapshotDeps extends Pick<OfficeWiringContext, 'advisorRoles' | 'availableRepos' | 'dayCapInForce' | 'defaultHubRoot' | 'deps' | 'io' | 'knowledgeStore' | 'maxDevelopers' | 'officeDir' | 'officeRepos' | 'officeTasks' | 'questionHub' | 'questionsPath' | 'readDeveloperConfigs' | 'readLessons' | 'readSettings' | 'readTemplates' | 'remoteView' | 'runningDevelopers' | 'setKnownTasks' | 'template'> {}

export interface CreateSnapshotCapability extends Pick<OfficeWiringContext, 'reportError' | 'buildSnapshot' | 'pushNow' | 'schedulePush' | 'stopPush' | 'subscribeToStore' | 'developerSessions' | 'flowWarningsFor' | 'markAsked' | 'isAsked' | 'getErrors' | 'setErrors'> {}

export function createSnapshot(ctx: CreateSnapshotDeps): CreateSnapshotCapability {

  const {
    advisorRoles,
    availableRepos,
    dayCapInForce,
    defaultHubRoot,
    deps,
    io,
    knowledgeStore,
    maxDevelopers,
    officeDir,
    officeRepos,
    officeTasks,
    questionHub,
    questionsPath,
    readDeveloperConfigs,
    readLessons,
    readSettings,
    readTemplates,
    remoteView,
    runningDevelopers,
    setKnownTasks,
    template
  } = ctx

  // ---- snapshots and change pushes -------------------------------------------------------------------------------
  let asked = false
  let unsubscribe: (() => void) | null = null
  let pushTimer: ReturnType<typeof setTimeout> | null = null
  /** D104: the Office failures the banner shows, newest first, until the person dismisses them. */
  let errors: readonly OfficeErrorEntry[] = []

  /** The open developers as the cleanup rule sees them (its own settings decide how live they are). */
  const developerSessions = (): readonly { readonly sessionId: string; readonly worktreeId?: string }[] =>
    deps.store
      .get()
      .sessions.filter((session) => session.officeRole === 'developer' && session.closedAt === undefined)
      .map((session) => ({
        sessionId: session.id,
        ...(session.worktreeId !== undefined ? { worktreeId: session.worktreeId } : {})
      }))

  /** One failure reaches the log (onError) and the person's banner, and the screen updates at once. */
  function reportError(where: string, error: unknown): void {
    deps.onError(where, error)
    errors = [{ id: io.newId(), at: io.now(), where, message: errorMessage(error) }, ...errors].slice(0, ERRORS_MAX)
    pushNow()
  }

  /**
   * D122: what is wrong with the saved flow: the warnings from reading config.json leniently (a route that was dropped)
   * followed by one per step naming a switched-off adviser, with the role titles the person sees.
   */
  function flowWarningsFor(settings: OfficeSettingsFile): ReturnType<typeof flowWarnings> {
    let load: ReturnType<typeof flowLoadWarnings> = []
    try {
      const text = io.readFileSync(io.join(officeDir, 'config.json'))
      if (text !== null) load = flowLoadWarnings(JSON.parse(text) as unknown, io.now())
    } catch (error) {
      deps.onError('office flow warnings', error)
    }
    if (settings.flowPlan === undefined) return load
    const titles: Record<string, string> = {}
    const named = [
      ...advisorRoles(),
      ...settings.flowPlan.routes.flatMap((route) =>
        route.steps.flatMap((step) => (step.role === undefined ? [] : [step.role]))
      )
    ]
    for (const role of named) titles[role] = template(role).title
    return [...load, ...flowWarnings(settings.flowPlan, advisorRoles(), titles)]
  }

  async function buildSnapshot(): Promise<OfficeSnapshot> {
    const settings = readSettings()
    const tasks = await officeTasks.list()
    const questions = await questionHub.list()
    const knowledge = await knowledgeStore.list()
    setKnownTasks(tasks)
    return buildOfficeSnapshot({
      sessions: deps.store.get().sessions,
      runtimeOf: deps.getRuntime,
      tasks,
      questions,
      knowledge,
      settings,
      resolvedHubRoot: resolvedHubRoot(settings, defaultHubRoot),
      resolvedQuestionHubPath: resolvedQuestionPath(settings, questionsPath),
      templateTitle: (role) => template(role).title,
      advisorAgent: (role) => template(role).agent,
      advisorRoles: advisorRoles(),
      developerConfigs: readDeveloperConfigs(),
      repos: officeRepos(),
      availableRepos: availableRepos(),
      errors,
      remote: remoteView(),
      lessonsCount: readLessons().length,
      templates: readTemplates(),
      cleanableDeveloperIds: cleanableDevelopers(tasks, developerSessions()),
      turnsOf: deps.turnsOf,
      now: io.now(),
      // D120: the day cap in force today (settings, or the raise Continue gave).
      dayCapUsd: dayCapInForce(),
      // D120: how many developers work now, the cap and how many tasks wait for a slot.
      developerSlots: {
        running: runningDevelopers(),
        max: maxDevelopers(),
        queued: tasks.filter((task) => task.queuedDeveloper !== undefined).length
      },
      // D122: a dropped route or a step naming a switched-off adviser is shown, never silently lost.
      flowWarnings: flowWarningsFor(settings)
    })
  }

  function pushNow(): void {
    // Before the window has asked for the first snapshot nobody is listening; a push would only build JSON for nobody.
    if (!asked) return
    void buildSnapshot()
      .then((snapshot) => deps.broadcast(IPC.evOfficeChanged, snapshot))
      .catch((error: unknown) => deps.onError('office snapshot push', error))
  }

  function schedulePush(): void {
    if (!asked || pushTimer !== null) return
    pushTimer = io.setTimeout(() => {
      pushTimer = null
      pushNow()
    }, SNAPSHOT_THROTTLE_MS)
  }

  const markAsked = (): void => {
    asked = true
  }

  const isAsked = (): boolean => asked

  const getErrors = (): readonly OfficeErrorEntry[] => errors

  const setErrors = (next: readonly OfficeErrorEntry[]): void => {
    errors = next
  }

  /** D120: the window's own changes are pushed straight away, not throttled. */
  const stopPush = (): void => {
    if (unsubscribe !== null) {
      unsubscribe()
      unsubscribe = null
    }
    if (pushTimer !== null) {
      io.clearTimeout(pushTimer)
      pushTimer = null
    }
  }

  const subscribeToStore = (): void => {
    if (unsubscribe === null) unsubscribe = deps.store.subscribe(() => schedulePush())
  }

  return {
    reportError,
    buildSnapshot,
    pushNow,
    schedulePush,
    stopPush,
    subscribeToStore,
    developerSessions,
    flowWarningsFor,
    markAsked,
    isAsked,
    getErrors,
    setErrors
  }

}
