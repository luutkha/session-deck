// Office mode (D120): landing — the developer's branch merged into its base, the pull request opened and
// the other tasks of the repo told to merge the base in (D122). One land per repo at a time.

import type { OfficeWiringContext } from './context'
import { execFile } from 'node:child_process'
import type { OfficeLandMode, OfficeTaskRisk } from '../../../shared/officeTypes'
import { assessRisk } from '../../../shared/officeRisk'
import type { MergeResult, Session } from '../../../shared/types'
import { errorMessage } from '../../../shared/guards'
import type { OfficeTask } from '../officeContract'
import { officeFileId } from '../officeLaunch'
import { openTaskPr as openPullRequest, prBody, readPrStatus } from '../officePr'
import type { GitRun } from '../officePr'
import type { GhRun } from '../../git/pullRequest'
import { testsStaleAfterLanding } from '../officeRecovery'
import { syncBaseBrief } from '../officeTaskPrompt'
import { isDefaultIntegrationBranch } from '../officeWiringLogic'
import { PR_GIT_TIMEOUT_MS, SYNC_BASE_STATUSES, runGitSync, sameTaskRepo } from './rules'

export interface CreateLandDeps extends Pick<OfficeWiringContext, 'addFlow' | 'deps' | 'ensurePrPoll' | 'io' | 'officeTasks' | 'readSettings' | 'reportsDir' | 'runLifecycleCleanup' | 'sendStep' | 'sessionNameOf'> {}

export interface CreateLandCapability extends Pick<OfficeWiringContext, 'landQueues' | 'serialLand' | 'appendMergeReport' | 'developerWorktreeOf' | 'landMode' | 'riskForTask' | 'openPrForTask' | 'landTaskOnce' | 'landTask' | 'landAllForRepo' | 'ghRunForPr'> {}

export function createLand(ctx: CreateLandDeps): CreateLandCapability {

  const {
    addFlow,
    deps,
    ensurePrPoll,
    io,
    officeTasks,
    readSettings,
    reportsDir,
    runLifecycleCleanup,
    sendStep,
    sessionNameOf
  } = ctx

  /** D105: merges of one repo run one at a time, so a second land never sees the first one half done. */
  const landQueues = new Map<string, Promise<void>>()

  const serialLand = (key: string, run: () => Promise<void>): Promise<void> => {
    const previous = landQueues.get(key) ?? Promise.resolve()
    const next = previous.then(run, run)
    landQueues.set(
      key,
      next.then(
        () => undefined,
        () => undefined
      )
    )
    return next
  }

  /** D119: a land (success or failure) leaves one line in the task's report file, when it has one. */
  const appendMergeReport = async (taskId: string, message: string): Promise<void> => {
    try {
      const path = io.join(reportsDir, `${officeFileId(taskId)}.md`)
      const text = await io.readFile(path)
      if (text === null) return
      const base = text.endsWith('\n') ? text : `${text}\n`
      await io.writeFile(path, `${base}Merge: ${message}\n`)
    } catch (error) {
      // The merge result stands even when the report file cannot be written.
      deps.onError('office merge report', error)
    }
  }

  /**
   * D120: the developer's session and worktree for a task (undefined when it has neither). PR landing needs the branch,
   * its base and the folder the branch lives in.
   */
  const developerWorktreeOf = (
    task: OfficeTask
  ): { readonly session: Session; readonly worktree: { readonly branch: string; readonly baseBranch: string } } | undefined => {
    const session =
      task.developerSession === undefined
        ? undefined
        : deps.store.get().sessions.find((candidate) => candidate.id === task.developerSession)
    if (session?.worktreeId === undefined) return undefined
    const worktree = deps.store.get().worktrees?.find((candidate) => candidate.id === session.worktreeId)
    return worktree === undefined ? undefined : { session, worktree }
  }

  /** D120: what Land, Land all and auto-land do now; absent = 'merge', so an old config keeps merging. */
  const landMode = (): 'merge' | 'pr' => readSettings().workflow.landMode ?? 'merge'

  /**
   * D122: the latest risk check of a task, from the developer worktree's diff against its base. assessRisk adds the
   * built-in patterns itself; workflow.riskPatterns only add to them. Absent when the task has no developer worktree.
   */
  const riskForTask = async (task: OfficeTask): Promise<OfficeTaskRisk | undefined> => {
    const found = developerWorktreeOf(task)
    if (found === undefined) return undefined
    const git = deps.runGit ?? runGitSync
    const stdout = git(found.session.cwd, ['diff', '--numstat', `${found.worktree.baseBranch}...HEAD`])
    if (stdout === null) return undefined
    let linesChanged = 0
    const files: string[] = []
    for (const line of stdout.split(/\r?\n/)) {
      const parts = line.split('\t')
      if (parts.length < 3) continue
      const [added, removed] = parts
      if (/^\d+$/.test(added)) linesChanged += Number(added)
      if (/^\d+$/.test(removed)) linesChanged += Number(removed)
      const file = parts.slice(2).join('\t').trim()
      if (file.length > 0) files.push(file)
    }
    const patterns = readSettings().workflow.riskPatterns
    const risk = assessRisk(
      {
        files,
        linesChanged,
        ...(task.attempt !== undefined ? { attempt: task.attempt } : {}),
        ...(patterns !== undefined ? { patterns } : {})
      },
      io.now()
    )
    await officeTasks.update(task.id, { risk })
    return risk
  }

  /** D120: officePr's async git, fed by the test fake when there is one, else a real `git` (no shell). */
  const gitRunForPr: GitRun = async (args, cwd) => {
    if (deps.runGit !== undefined) {
      try {
        const stdout = deps.runGit(cwd, args)
        return stdout === null ? { code: 1, stdout: '', stderr: 'git failed' } : { code: 0, stdout, stderr: '' }
      } catch (error) {
        return { code: 1, stdout: '', stderr: errorMessage(error) }
      }
    }
    return new Promise((done) => {
      execFile(
        'git',
        [...args],
        { cwd, encoding: 'utf8', windowsHide: true, timeout: PR_GIT_TIMEOUT_MS },
        (error, stdout, stderr) => {
          const code = error === null ? 0 : 1
          done({ code, stdout: stdout ?? '', stderr: stderr ?? '' })
        }
      )
    })
  }

  /** D120: officePr's gh runner over the app's own runGh (which resolves with stdout and rejects on failure). */
  const ghRunForPr: GhRun = async (args, cwd) => {
    try {
      return { code: 0, stdout: await deps.runGh(cwd, args), stderr: '' }
    } catch (error) {
      return { code: 1, stdout: '', stderr: errorMessage(error) }
    }
  }

  /**
   * D120: pushes the developer's branch and opens its PR whatever the land mode. An already open PR is refreshed
   * instead (the gh call is cheap and the person may have pressed Open PR twice). A failure is noted on the task.
   */
  const openPrForTask = async (task: OfficeTask): Promise<void> => {
    if (task.landed !== undefined) throw new Error(`Task ${task.id} was already landed: ${task.landed.message}`)
    const found = developerWorktreeOf(task)
    if (found === undefined) throw new Error('This task has no developer worktree to open a pull request from.')

    if (task.pr?.state === 'open') {
      const refreshed = await readPrStatus(found.session.cwd, task.pr.number, ghRunForPr, io.now)
      await officeTasks.update(task.id, { pr: refreshed, note: `PR #${refreshed.number} refreshed` })
      ensurePrPoll()
      return
    }

    let pr
    try {
      pr = await openPullRequest(
        {
          cwd: found.session.cwd,
          branch: found.worktree.branch,
          base: found.worktree.baseBranch,
          title: task.title,
          body: prBody(task)
        },
        gitRunForPr,
        ghRunForPr,
        io.now
      )
    } catch (error) {
      await officeTasks.update(task.id, { note: `Could not open PR: ${errorMessage(error)}` })
      throw error
    }
    await officeTasks.update(task.id, { pr, note: `Opened PR #${pr.number}` })
    addFlow(task.id, `Opened PR #${pr.number}`)
    ensurePrPoll()
  }

  /** D104: merges the developer's branch into its base from the task card and records what happened. */
  const landTaskOnce = async (task: OfficeTask, worktreeId: string, mode?: OfficeLandMode): Promise<void> => {
    if (task.landed !== undefined) throw new Error(`Task ${task.id} was already landed: ${task.landed.message}`)
    // D105: the person may want to read the changes before anything reaches the base branch.
    if (readSettings().workflow.reviewBeforeLand && task.reviewed === undefined) {
      throw new Error('Mark the changes reviewed before merging.')
    }
    // D120: 'pr' mode replaces the local merge with a pushed branch and a pull request. D121: a flow's land step wins.
    if ((mode ?? landMode()) === 'pr') {
      await openPrForTask(task)
      return
    }

    let result: MergeResult
    try {
      result = await deps.mergeWorktree(worktreeId)
    } catch (error) {
      // The merge itself failed (a dirty worktree, a git refusal): keep the reason on the task for the next reader.
      await officeTasks.update(task.id, { note: `Land failed: ${errorMessage(error)}` })
      await appendMergeReport(task.id, `failed (${errorMessage(error)})`)
      throw error
    }
    if (!result.merged) {
      const conflicts = result.conflicts ?? []
      const failure = conflicts.length > 0 ? `${result.message} Conflicts: ${conflicts.join(', ')}` : result.message
      await officeTasks.update(task.id, { note: `Land failed: ${failure}` })
      await appendMergeReport(task.id, failure)
      throw new Error(failure)
    }
    const landedBase =
      deps.store.get().worktrees?.find((candidate) => candidate.id === worktreeId)?.baseBranch ?? ''
    const landed = await officeTasks.update(task.id, {
      landed: { at: io.now(), message: result.message },
      note: `Landed: ${result.message}`
    })
    await appendMergeReport(task.id, result.message)

    // D105: the other open tasks of the same repo passed their test on an older base now: ask the Tester again.
    const tasks = await officeTasks.list()
    for (const id of testsStaleAfterLanding(tasks, landed)) {
      try {
        await officeTasks.update(id, {
          testStale: true,
          note: 'Test again: another branch was merged into the base'
        })
      } catch (error) {
        deps.onError('office stale test', error)
      }
    }

    // D122: every other task of this repo still being worked on now builds on an older base; ask its developer to
    // merge the base in. A send failure is reported and never stops the land.
    const base = landedBase.trim() || 'the base branch'
    const sessions = deps.store.get().sessions
    for (const other of tasks) {
      if (other.id === landed.id) continue
      if (!SYNC_BASE_STATUSES.includes(other.status)) continue
      if (other.landed !== undefined) continue
      if (other.developerSession === undefined) continue
      if (!sameTaskRepo(other, landed)) continue
      if (!sessions.some((session) => session.id === other.developerSession)) continue
      try {
        await sendStep(other.id, other.developerSession, 'Merge the base', syncBaseBrief(other, base, landed.title))
        await officeTasks.update(other.id, {
          syncBase: { at: io.now(), base },
          note: `Merge ${base}: ${landed.title} was merged into it`
        })
        addFlow(other.id, `Asked ${sessionNameOf(other.developerSession)} to merge ${base} into its branch`)
      } catch (error) {
        deps.onError('office sync base', error)
      }
    }

    // D145: after sync-base nudges, a land into main/master cleans up this task's sessions and worktree.
    if (isDefaultIntegrationBranch(landedBase)) {
      await runLifecycleCleanup([landed], new Set([landed.id]))
    }
  }

  const landTask = async (task: OfficeTask, mode?: OfficeLandMode): Promise<void> => {
    const session =
      task.developerSession === undefined
        ? undefined
        : deps.store.get().sessions.find((candidate) => candidate.id === task.developerSession)
    const worktreeId = session?.worktreeId
    if (worktreeId === undefined) throw new Error('This task has no developer worktree to merge.')
    if (task.status !== 'review' && task.status !== 'done') {
      throw new Error(`Task ${task.id} is ${task.status}; only work in review or done can be landed.`)
    }
    if (task.landed !== undefined) throw new Error(`Task ${task.id} was already landed: ${task.landed.message}`)
    const worktree = deps.store.get().worktrees?.find((candidate) => candidate.id === worktreeId)
    // One queue per repo (a worktree without a repo queues by its own folder), so parallel developers land in turn.
    const key = worktree?.repoId ?? worktree?.path ?? worktreeId
    return serialLand(key, () => landTaskOnce(task, worktreeId, mode))
  }

  /**
   * D120: Land all for one repo: every done task still on its own branch, oldest first, through the same serial land
   * (and the same land mode). Every task is tried; the failures come back as one message at the end.
   */
  const landAllForRepo = async (repoId: string): Promise<void> => {
    const tasks = await officeTasks.list()
    const sessions = deps.store.get().sessions
    const ready = tasks
      .filter((task) => {
        if (task.status !== 'done' || task.landed !== undefined || task.pr?.state === 'open') return false
        const repos = task.repoIds ?? (task.repoId === undefined ? [] : [task.repoId])
        if (!repos.includes(repoId)) return false
        const session = sessions.find((candidate) => candidate.id === task.developerSession)
        return session?.worktreeId !== undefined
      })
      .sort((left, right) => left.createdAt - right.createdAt)
    const failures: string[] = []
    for (const task of ready) {
      try {
        await landTask(task)
      } catch (error) {
        failures.push(`${task.title}: ${errorMessage(error)}`)
      }
    }
    if (failures.length > 0) {
      throw new Error(
        `Land all failed for ${String(failures.length)} ${failures.length === 1 ? 'task' : 'tasks'}: ${failures.join(
          '; '
        )}`
      )
    }
  }

  return {
    landQueues,
    serialLand,
    appendMergeReport,
    developerWorktreeOf,
    landMode,
    riskForTask,
    openPrForTask,
    landTaskOnce,
    landTask,
    landAllForRepo,
    ghRunForPr
  }

}
