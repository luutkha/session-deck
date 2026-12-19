// Office mode (D102): the three stores the Office keeps on disk — the tasks, the knowledge builds and the
// question hub — plus the rules that follow a change of them (D119: a finished task is parked, never removed).

import type { OfficeWiringContext } from './context'
import type { OfficeQuestion } from '../../../shared/officeTypes'
import type { OfficeTask } from '../officeContract'
import { createKnowledgeStore } from '../officeKnowledge'
import { officeFileId } from '../officeLaunch'
import { backupBroken } from '../safeFile'
import { createOfficeTasks } from '../officeTasks'
import { createQuestionHub } from '../questionHub'
import { isJiraGoQuestion, questionsNotice, resolvedQuestionPath } from '../officeWiringLogic'

export interface CreateStoresDeps extends Pick<OfficeWiringContext, 'briefsDir' | 'deps' | 'drainDeveloperQueue' | 'io' | 'knowledgePath' | 'maybeAutoStartBacklog' | 'mkdirFor' | 'pushNow' | 'questionsPath' | 'readSettings' | 'reportError' | 'tasksPath'> {}

export interface CreateStoresCapability extends Pick<OfficeWiringContext, 'officeTasks' | 'knowledgeStore' | 'questionHub' | 'sleepTaskSessions' | 'deleteTaskBriefs' | 'getKnownTasks' | 'setKnownTasks' | 'getKnownOpenQuestionIds' | 'setKnownOpenQuestionIds'> {}

export function createStores(ctx: CreateStoresDeps): CreateStoresCapability {

  const {
    briefsDir,
    deps,
    drainDeveloperQueue,
    io,
    knowledgePath,
    maybeAutoStartBacklog,
    mkdirFor,
    pushNow,
    questionsPath,
    readSettings,
    reportError,
    tasksPath
  } = ctx

  // ---- tasks, questions, sessions --------------------------------------------------------------------------------
  let knownTasks: readonly OfficeTask[] = []
  let knownOpenQuestionIds = new Set<string>()

  /** D110: done/cancelled task sessions are parked (sleep), never removed automatically. */
  const sleepTaskSessions = (task: OfficeTask): void => {
    for (const sessionId of [task.developerSession, task.testerSession]) {
      if (sessionId === undefined) continue
      const session = deps.store.get().sessions.find((candidate) => candidate.id === sessionId)
      if (session === undefined) continue
      const runtime = deps.getRuntime(sessionId)
      if (session.closedAt === undefined && runtime?.sleeping !== true) deps.controller.sleepSession(sessionId)
    }
  }

  /**
   * D120: a finished task keeps no brief files: `<officeDir>/briefs/<task file id>-*.md` go and briefPath is cleared.
   * Only the briefs folder is touched, so a hand-edited path elsewhere is never deleted.
   */
  const deleteTaskBriefs = async (task: OfficeTask): Promise<void> => {
    const prefix = `${officeFileId(task.id)}-`
    let names: readonly string[]
    try {
      names = await io.readdir(briefsDir)
    } catch (error) {
      deps.onError('office brief cleanup', error)
      names = []
    }
    for (const name of names) {
      if (!name.startsWith(prefix) || !name.endsWith('.md')) continue
      try {
        await io.removeFile(io.join(briefsDir, name))
      } catch (error) {
        deps.onError('office brief cleanup', error)
      }
    }
    if (task.briefPath !== undefined) {
      try {
        await officeTasks.update(task.id, { briefPath: null })
      } catch (error) {
        deps.onError('office brief cleanup', error)
      }
    }
  }

  const officeTasks = createOfficeTasks({
    getPath: () => tasksPath,
    readFile: (path) => io.readFile(path),
    writeFile: (path, data) => io.writeFile(path, data),
    mkdirFor,
    now: io.now,
    newId: io.newId,
    // D105: a file the office cannot use is copied aside, and the person sees why in the banner.
    backup: (path) => backupBroken(path, io.now()),
    onError: (message) => reportError('Office files', message),
    onChange: (tasks) => {
      const before = new Map(knownTasks.map((task) => [task.id, task]))
      // D120: a finished task frees a developer slot; drain only after knownTasks sees the new status.
      let freedSlot = false
      // D122: a land releases scope waits too, even when the landed task stays open for its report.
      let landed = false
      for (const task of tasks) {
        const prev = before.get(task.id)
        const isTerminal = task.status === 'done' || task.status === 'cancelled'
        const wasTerminal = prev?.status === 'done' || prev?.status === 'cancelled'
        if (isTerminal && !wasTerminal) {
          sleepTaskSessions(task)
          // D120: a finished task's long-brief files are deleted and its briefPath cleared (one place every close passes).
          void deleteTaskBriefs(task).catch((error: unknown) =>
            deps.onError('office brief cleanup', error)
          )
          freedSlot = true
        }
        if (prev?.landed === undefined && task.landed !== undefined) landed = true
        // D119: done work that still sits in a developer worktree needs a merge; say it once, at the transition.
        if (task.status === 'done' && prev?.status !== 'done' && task.landed === undefined) {
          const session = deps.store
            .get()
            .sessions.find((candidate) => candidate.id === task.developerSession)
          if (session?.worktreeId !== undefined) deps.notify('Office: merge needed', task.title)
        }
      }
      knownTasks = tasks
      pushNow()
      if (freedSlot || landed) {
        void drainDeveloperQueue().catch((error: unknown) => deps.onError('office developer queue', error))
      }
      // D145: when the board has no open work, start the next backlog task (one at a time).
      void maybeAutoStartBacklog().catch((error: unknown) => deps.onError('office auto-start backlog', error))
    }
  })

  /** D103: the record of the knowledge builds, one file; every change is pushed to the window like a task change. */
  const knowledgeStore = createKnowledgeStore({
    getPath: () => knowledgePath,
    readFile: (path) => io.readFile(path),
    writeFile: (path, data) => io.writeFile(path, data),
    mkdirFor,
    now: io.now,
    // D105: the same safe-file rule as the task store.
    backup: (path) => backupBroken(path, io.now()),
    onError: (message) => reportError('Office files', message),
    onChange: () => pushNow()
  })

  const questionHub = createQuestionHub({
    getPath: () => resolvedQuestionPath(readSettings(), questionsPath),
    readFile: (path) => io.readFile(path),
    writeFile: (path, data) => io.writeFile(path, data),
    mkdirFor,
    now: io.now,
    newId: io.newId,
    backup: (path) => backupBroken(path, io.now()),
    onError: (message) => reportError('Office files', message),
    onChange: (questions) => {
      // D102: a raise cannot be wrapped (the tools own that call), so a question id we did not see open is the new one.
      // ONE notice and one sound per change, even when the Tech Lead raised a whole batch: a card is one event.
      const open = questions.filter((question) => question.status === 'open')
      const fresh = open.filter((question) => !knownOpenQuestionIds.has(question.id))
      // D119: the Jira-go confirm of a test-only PASS is the one notice for that PASS ("Test passed: one answer needed").
      const freshJira: OfficeQuestion[] = []
      const freshOther = fresh.filter((question) => {
        const task = knownTasks.find((candidate) => candidate.id === question.task)
        if (task !== undefined && isJiraGoQuestion(question, task)) {
          freshJira.push(question)
          return false
        }
        return true
      })
      if (freshOther.length > 0) {
        const notice = questionsNotice(freshOther)
        deps.notify(notice.title, notice.body)
        deps.playSound('office-question')
      }
      for (const question of freshJira) {
        deps.notify('Test passed: one answer needed', question.text)
        deps.playSound('office-question')
      }
      knownOpenQuestionIds = new Set(open.map((question) => question.id))
      pushNow()
    }
  })

  const getKnownTasks = (): readonly OfficeTask[] => knownTasks

  const setKnownTasks = (tasks: readonly OfficeTask[]): void => {
    knownTasks = tasks
  }

  const getKnownOpenQuestionIds = (): ReadonlySet<string> => knownOpenQuestionIds

  const setKnownOpenQuestionIds = (ids: ReadonlySet<string>): void => {
    knownOpenQuestionIds = new Set(ids)
  }

  return {
    officeTasks,
    knowledgeStore,
    questionHub,
    sleepTaskSessions,
    deleteTaskBriefs,
    getKnownTasks,
    setKnownTasks,
    getKnownOpenQuestionIds,
    setKnownOpenQuestionIds
  }

}
