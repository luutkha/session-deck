// Office mode (D101): the Office screen's data hook. Loads the snapshot once, follows main's pushes and runs the
// screen's actions with ONE busy flag and ONE plain error message. No state is set after unmount.

import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  OfficeAdvisorRole,
  OfficeAnswerInput,
  OfficeConfigImportPreview,
  OfficeDeveloperAgent,
  OfficeDeveloperConfig,
  OfficeReleaseNotes,
  OfficeSettingsFile,
  OfficeSnapshot,
  OfficeSubmitOptions,
  OfficeTaskAction,
  OfficeTaskPriority
} from '../../shared/officeTypes'
import { errorMessage } from '../../shared/guards'

export interface UseOfficeResult {
  readonly snapshot: OfficeSnapshot | null
  readonly error: string | null
  readonly busy: boolean
  readonly startAdvisors: () => Promise<void>
  readonly createDeveloper: (
    name: string,
    worktreeId: string | null,
    repoId: string | null,
    /** D106: the agent the developer runs on (absent = the Developer settings' agent). */
    agent?: OfficeDeveloperAgent
  ) => Promise<void>
  /** D101 compatibility: a free-text answer; the Question hub uses submitAnswers for structured answers. */
  readonly answerQuestion: (id: string, answer: string) => Promise<void>
  readonly submitAnswers: (answers: readonly OfficeAnswerInput[]) => Promise<void>
  readonly saveSettings: (settings: OfficeSettingsFile) => Promise<void>
  /** D105: options.backlog saves the task instead of sending it, and options.priority orders the backlog. */
  readonly submitTask: (
    title: string,
    description: string,
    repoId: string | null,
    options?: OfficeSubmitOptions
  ) => Promise<void>
  readonly taskAction: (taskId: string, action: OfficeTaskAction) => Promise<void>
  /** D105: the backlog card's priority picker. */
  readonly setTaskPriority: (taskId: string, priority: OfficeTaskPriority) => Promise<void>
  /** D105: saves a task as a template the New task form offers. */
  readonly saveTemplate: (taskId: string) => Promise<void>
  readonly deleteTemplate: (templateId: string) => Promise<void>
  /**
   * D105: builds the release notes of a range from the completion reports. Rejects after setting the banner error (the
   * dialog shows it too), like readReport.
   */
  readonly releaseNotes: (days: number) => Promise<OfficeReleaseNotes>
  /** D105: turns the repo's open GitHub issues into backlog tasks. */
  readonly importIssues: (repoId: string) => Promise<void>
  /** D105: the adviser starts a new conversation (its knowledge hub stays). */
  readonly freshAdvisor: (role: OfficeAdvisorRole) => Promise<void>
  /** D111: destroys every adviser session only (developers stay). */
  readonly resetAdvisors: () => Promise<void>
  /** D105: closes a cleanable developer and forgets its worktree. */
  readonly cleanupDeveloper: (sessionId: string) => Promise<void>
  /** D104: asks the Tech Lead to change the waiting plan. */
  readonly planFeedback: (taskId: string, text: string) => Promise<void>
  /** D104: clears the Office error banner. */
  readonly dismissErrors: () => Promise<void>
  /** D104: opens the Changes window of a developer's worktree. */
  readonly viewChanges: (worktreeId: string) => Promise<void>
  /** D102: loads a completion report's markdown (main marks it read). Rejects after setting the banner error. */
  readonly readReport: (taskId: string) => Promise<string>
  readonly setDeveloperConfig: (
    sessionId: string,
    config: OfficeDeveloperConfig | null
  ) => Promise<void>
  readonly addRepo: (folder: string) => Promise<void>
  readonly removeRepo: (repoId: string) => Promise<void>
  /** D103: marks the repo folder as building and asks Jarvis to scan it into every adviser's knowledge hub. */
  readonly buildKnowledge: (folder: string) => Promise<void>
  /**
   * D106: asks where to save the Office config and returns the path (null when cancelled). Rejects after setting the
   * banner error, like readReport.
   */
  readonly exportConfig: () => Promise<string | null>
  /** D106: asks for a config file and lists what would change; nothing changes yet. Rejects after setting the banner. */
  readonly readConfigFile: () => Promise<OfficeConfigImportPreview | null>
}

/** A thrown value must always read as a sentence in the banner, even when it carried no message. */
function plainError(error: unknown): string {
  const message = errorMessage(error).trim()
  return message.length > 0 ? message : 'The office action failed.'
}

export function useOffice(): UseOfficeResult {
  const [snapshot, setSnapshot] = useState<OfficeSnapshot | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<boolean>(false)
  // A ref, not state: the async callbacks must see the current value without being recreated on every change.
  const mounted = useRef<boolean>(false)
  // Actions can overlap (click plus a push); count them so busy only drops when the last one settles.
  const pending = useRef<number>(0)

  useEffect((): (() => void) => {
    mounted.current = true
    let unsubscribe: (() => void) | undefined

    void window.api.officeState().then(
      (next: OfficeSnapshot): void => {
        if (mounted.current) setSnapshot(next)
      },
      (err: unknown): void => {
        if (mounted.current) setError(plainError(err))
      }
    )

    try {
      unsubscribe = window.api.onOfficeChanged((next: OfficeSnapshot): void => {
        if (!mounted.current) return
        setSnapshot(next)
        // A push means main could complete the last action or another window did: the error is stale now.
        setError(null)
      })
    } catch (err: unknown) {
      if (mounted.current) setError(plainError(err))
    }

    return (): void => {
      mounted.current = false
      if (unsubscribe !== undefined) unsubscribe()
    }
  }, [])

  const run = useCallback(async (call: () => Promise<OfficeSnapshot>): Promise<void> => {
    pending.current += 1
    if (mounted.current) setBusy(true)
    try {
      const next = await call()
      if (mounted.current) {
        setSnapshot(next)
        setError(null)
      }
    } catch (err: unknown) {
      if (mounted.current) setError(plainError(err))
    } finally {
      pending.current -= 1
      if (mounted.current) setBusy(pending.current > 0)
    }
  }, [])

  const startAdvisors = useCallback(
    (): Promise<void> => run(() => window.api.officeStartAdvisors()),
    [run]
  )
  const createDeveloper = useCallback(
    (
      name: string,
      worktreeId: string | null,
      repoId: string | null,
      agent?: OfficeDeveloperAgent
    ): Promise<void> =>
      run(() =>
        agent === undefined
          ? window.api.officeCreateDeveloper(name, worktreeId, repoId)
          : window.api.officeCreateDeveloper(name, worktreeId, repoId, agent)
      ),
    [run]
  )
  const answerQuestion = useCallback(
    (id: string, answer: string): Promise<void> =>
      run(() => window.api.officeAnswerQuestion(id, answer)),
    [run]
  )
  const submitAnswers = useCallback(
    (answers: readonly OfficeAnswerInput[]): Promise<void> =>
      run(() => window.api.officeAnswerQuestions(answers)),
    [run]
  )
  const saveSettings = useCallback(
    (settings: OfficeSettingsFile): Promise<void> =>
      run(() => window.api.officeSetSettings(settings)),
    [run]
  )
  const submitTask = useCallback(
    (
      title: string,
      description: string,
      repoId: string | null,
      options?: OfficeSubmitOptions
    ): Promise<void> =>
      run(() =>
        options === undefined
          ? window.api.officeSubmitTask(title, description, repoId)
          : window.api.officeSubmitTask(title, description, repoId, options)
      ),
    [run]
  )
  const taskAction = useCallback(
    (taskId: string, action: OfficeTaskAction): Promise<void> =>
      run(() => window.api.officeTaskAction(taskId, action)),
    [run]
  )
  const setTaskPriority = useCallback(
    (taskId: string, priority: OfficeTaskPriority): Promise<void> =>
      run(() => window.api.officeSetTaskPriority(taskId, priority)),
    [run]
  )
  const saveTemplate = useCallback(
    (taskId: string): Promise<void> => run(() => window.api.officeSaveTemplate(taskId)),
    [run]
  )
  const deleteTemplate = useCallback(
    (templateId: string): Promise<void> => run(() => window.api.officeDeleteTemplate(templateId)),
    [run]
  )
  const importIssues = useCallback(
    (repoId: string): Promise<void> => run(() => window.api.officeImportIssues(repoId)),
    [run]
  )
  const freshAdvisor = useCallback(
    (role: OfficeAdvisorRole): Promise<void> => run(() => window.api.officeFreshAdvisor(role)),
    [run]
  )
  const resetAdvisors = useCallback(
    (): Promise<void> => run(() => window.api.officeResetAdvisors()),
    [run]
  )
  const cleanupDeveloper = useCallback(
    (sessionId: string): Promise<void> => run(() => window.api.officeCleanupDeveloper(sessionId)),
    [run]
  )
  const planFeedback = useCallback(
    (taskId: string, text: string): Promise<void> =>
      run(() => window.api.officePlanFeedback(taskId, text)),
    [run]
  )
  const dismissErrors = useCallback(
    (): Promise<void> => run(() => window.api.officeDismissErrors()),
    [run]
  )
  // Opening a window does not change the snapshot, so it only needs the banner on failure.
  const viewChanges = useCallback(async (worktreeId: string): Promise<void> => {
    try {
      await window.api.detachChanges(worktreeId)
      if (mounted.current) setError(null)
    } catch (err: unknown) {
      if (mounted.current) setError(plainError(err))
    }
  }, [])
  const setDeveloperConfig = useCallback(
    (sessionId: string, config: OfficeDeveloperConfig | null): Promise<void> =>
      run(() => window.api.officeSetDeveloperConfig(sessionId, config)),
    [run]
  )
  const addRepo = useCallback(
    (folder: string): Promise<void> => run(() => window.api.officeAddRepo(folder)),
    [run]
  )
  const removeRepo = useCallback(
    (repoId: string): Promise<void> => run(() => window.api.officeRemoveRepo(repoId)),
    [run]
  )
  const buildKnowledge = useCallback(
    (folder: string): Promise<void> => run(() => window.api.officeBuildKnowledge(folder)),
    [run]
  )

  // Reading a report is not a mutation of the screen's data, so it does not raise the busy flag; the dialog shows its
  // own loading state. The banner error is still set, and the rejection is rethrown so the dialog can show it too.
  const readReport = useCallback(async (taskId: string): Promise<string> => {
    try {
      const markdown = await window.api.officeReadReport(taskId)
      if (mounted.current) setError(null)
      return markdown
    } catch (err: unknown) {
      if (mounted.current) setError(plainError(err))
      throw err
    }
  }, [])

  // Release notes are a read for the screen too (main saves the file): no busy flag, the dialog shows its own loading.
  const releaseNotes = useCallback(async (days: number): Promise<OfficeReleaseNotes> => {
    try {
      const notes = await window.api.officeReleaseNotes(days)
      if (mounted.current) setError(null)
      return notes
    } catch (err: unknown) {
      if (mounted.current) setError(plainError(err))
      throw err
    }
  }, [])

  // D106: writing and reading a config file is a dialog plus a file, not a change of the screen's data: no busy flag
  // beyond the dialog's own, and the banner error is still set (and rethrown, so the Setup header can stop).
  const exportConfig = useCallback(async (): Promise<string | null> => {
    try {
      const path = await window.api.officeExportConfig()
      if (mounted.current) setError(null)
      return path
    } catch (err: unknown) {
      if (mounted.current) setError(plainError(err))
      throw err
    }
  }, [])

  const readConfigFile = useCallback(async (): Promise<OfficeConfigImportPreview | null> => {
    try {
      const preview = await window.api.officeReadConfigFile()
      if (mounted.current) setError(null)
      return preview
    } catch (err: unknown) {
      if (mounted.current) setError(plainError(err))
      throw err
    }
  }, [])

  return {
    snapshot,
    error,
    busy,
    startAdvisors,
    createDeveloper,
    answerQuestion,
    submitAnswers,
    saveSettings,
    submitTask,
    taskAction,
    setTaskPriority,
    saveTemplate,
    deleteTemplate,
    releaseNotes,
    importIssues,
    freshAdvisor,
    resetAdvisors,
    cleanupDeveloper,
    planFeedback,
    dismissErrors,
    viewChanges,
    readReport,
    setDeveloperConfig,
    addRepo,
    removeRepo,
    buildKnowledge,
    exportConfig,
    readConfigFile
  }
}
