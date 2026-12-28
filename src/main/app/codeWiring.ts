import { ipcMain, type WebContents } from 'electron'
import path from 'node:path'
import { isCompareRef, type CompareChoices, type ConflictFile, type ConflictPick, type ConflictResult, type CreateWorktreeResult, type DiscardResult, type FileDiff, type FilePreview, type HookEvent, type Id, type Repo, type RepoBranches, type Worktree, type WorktreeChanges, type WorktreePrStatus } from '../../shared/types'
import { IPC } from '../../shared/ipc'
import type { SessionStore } from '../store'
import { createWorktreeWatcher, gitDirOf, readWorktreePr, abortOperation, continueOperation, markConflictResolved, readConflictFile, writeConflictPicks, compareRefError, createGitWorktree, readCompareChoices, resolveCompareRef, defaultWorktreesRoot, discardFile, discardHunk, listBranches, readFileDiff, resolveCommit, readWorktreeChanges, readWorktreePreview, repoFolderName, resolveRepoRoot, validateWorktreeName } from '../git'
import { asCreateWorktreeInput, assertBoolean, assertId, assertNonEmptyString } from './ipcValidation'
import type { SessionController } from './sessionController'
import { createCodeGitOps, type CodeGitOps } from './codeGitOps'
import { asCommitInput, asPullRequestInput, asWorktreeRemoveOptions } from './codeGitValidation'
import { openInEditor } from './editorOpen'
import { createLimiter } from '../git/limiter'
import { createEditorDeps } from './editorOpenReal'
import { errorMessage, isRecord } from '../../shared/guards'

/** A turn that just ended has usually written its files; give the file system a moment before diffing. */
export const CHANGES_AFTER_TURN_MS = 1500
const MAX_PATH_LENGTH = 4096

/** Pollers read this IPC repeatedly (10 s per Changes panel, 30 s per sidebar badge); reuse a recent scan. */
export const CHANGES_CACHE_TTL_MS = 4000

/** D123: the PR pills poll every 2 minutes per worktree; a result this young is shared (gh calls cost a network trip). */
export const PR_CACHE_TTL_MS = 90_000

/** What makes two results different for the windows (the time they were computed does not). */
function changesKey(changes: WorktreeChanges): string {
  return JSON.stringify([changes.files, changes.truncated, changes.error ?? null, changes.compareRef ?? null, changes.operation ?? null])
}

interface CachedChanges {
  readonly at: number
  readonly result: WorktreeChanges
}

export interface CodeWiringDeps {
  readonly store: SessionStore
  readonly controller: SessionController
  /** Sends an event to every open window. */
  readonly broadcast: (channel: string, ...args: unknown[]) => void
  readonly homedir: string
  readonly now: () => number
  readonly onError: (where: string, error: unknown) => void
  /** D60: opens a web page in the user's browser (the PR page when the GitHub CLI is not set up). */
  readonly openExternal: (url: string) => Promise<void>
  /** D60: GitHub CLI installed and signed in (cached). */
  readonly ghReady: () => Promise<boolean>
}

/** Code mode (D31): repos, worktrees and their changes, wired to the store, the controller and IPC. */
export interface CodeWiring {
  registerIpc(): void
  /** Adds a repo (also reachable from the createWorktree/addRepo tests). */
  addRepo(rawFolder: unknown): Promise<Repo>
  /** Creates a branch + worktree and starts the first session in it (also reachable from createWorktree tests). */
  createWorktree(raw: unknown): Promise<CreateWorktreeResult>
  /** D102: a branch + worktree with no session (Office developers). */
  createBareWorktree(repoId: Id, name: string): Promise<Worktree>
  /** D54 (Jarvis): local branches of a repo, a worktree's changes, and worktree removal (same paths as the IPC). */
  branches(repoId: Id): Promise<RepoBranches>
  changes(worktreeId: Id, allowCached?: boolean): Promise<WorktreeChanges>
  removeWorktree(worktreeId: Id): void
  /** D55 (Jarvis): removes a repo with its worktrees and sessions; one file's diff (same paths as the IPC). */
  removeRepo(repoId: Id): void
  fileDiff(rawWorktreeId: unknown, rawPath: unknown): Promise<FileDiff>
  /** D123 (#8): compare with a branch/tag/commit (resolved first), or null = the base again; returns the new changes. */
  setCompareRef(worktreeId: Id, ref: string | null): Promise<WorktreeChanges>
  compareChoices(worktreeId: Id): Promise<CompareChoices>
  /** D123: the GitHub PR of the worktree's branch and its CI checks (cached PR_CACHE_TTL_MS unless fresh). */
  prStatus(worktreeId: Id, allowCached?: boolean): Promise<WorktreePrStatus>
  /** D123 (#9): the conflict view (read, pick sides, mark resolved) and Continue / Abort of the stopped operation. */
  readonly conflicts: {
    read(worktreeId: Id, path: string): Promise<ConflictFile>
    pick(worktreeId: Id, path: string, picks: readonly (ConflictPick | null)[]): Promise<ConflictResult>
    mark(worktreeId: Id, path: string, how: 'keep' | 'delete'): Promise<ConflictResult>
    continueOperation(worktreeId: Id): Promise<ConflictResult>
    abortOperation(worktreeId: Id): Promise<ConflictResult>
  }
  /** D60: commit, push, pull request, merge, delete from disk (the Changes panel and Jarvis). */
  readonly git: CodeGitOps
  /** A turn ended in some session: refresh the changes of its worktree and push them to the windows. */
  onHookEvent(event: HookEvent): void
  shutdown(): void
}

export function createCodeWiring(deps: CodeWiringDeps): CodeWiring {
  const { store, controller, broadcast, onError } = deps
  /** Last computed changes per worktree: a diff request is only answered for a path in this list. */
  const latest = new Map<Id, WorktreeChanges>()
  const changesCache = new Map<Id, CachedChanges>()
  const inFlight = new Map<Id, Promise<WorktreeChanges>>()
  const timers = new Map<Id, ReturnType<typeof setTimeout>>()

  function worktreeOrThrow(id: Id): Worktree {
    const worktree = store.getWorktree(id)
    if (worktree === undefined) throw new Error('Worktree not found')
    return worktree
  }

  function repoOrThrow(id: Id): Repo {
    const repo = store.getRepo(id)
    if (repo === undefined) throw new Error('Repository not found')
    return repo
  }

  /** The run that starts after the one in flight, shared by every `fresh` caller that arrived meanwhile. */
  const trailing = new Map<Id, Promise<WorktreeChanges>>()

  /**
   * One git run per worktree at a time. A background caller arriving meanwhile shares the running one. A `fresh` caller
   * (an internal change just happened: Stop hook, commit/push/merge refresh, discard) never gets a result older than its
   * request: it gets the next run, which starts after the running one ends. Git slots are limited (gitRunner), so a run
   * can stay in flight for a while; without this, such a caller read a snapshot from before its write. IPC reads are not
   * fresh: they use the short TTL cache in `changes()` instead.
   */
  function computeChanges(worktree: Worktree, fresh = false): Promise<WorktreeChanges> {
    const running = inFlight.get(worktree.id)
    if (running !== undefined) {
      if (!fresh) return running
      const queued = trailing.get(worktree.id)
      if (queued !== undefined) return queued
      const after = running.then(() => undefined, () => undefined).then(() => {
        trailing.delete(worktree.id)
        return computeChanges(worktree, true)
      })
      trailing.set(worktree.id, after)
      return after
    }
    const next = readWorktreeChanges(worktree, deps.now).then((changes) => {
      const previous = latest.get(worktree.id)
      latest.set(worktree.id, changes)
      // A forced run that finished after its worktree was removed must not bring its cache entry back.
      if (store.getWorktree(worktree.id) !== undefined) changesCache.set(worktree.id, { at: deps.now(), result: changes })
      // Every window (sidebar counts, an open Changes tab) learns about a different result, whoever asked for it.
      if (previous === undefined || changesKey(previous) !== changesKey(changes)) broadcast(IPC.evWorktreeChanges, changes)
      return changes
    }).finally(() => inFlight.delete(worktree.id))
    inFlight.set(worktree.id, next)
    return next
  }

  function scheduleRefresh(worktreeId: Id): void {
    const pending = timers.get(worktreeId)
    if (pending !== undefined) clearTimeout(pending)
    timers.set(worktreeId, setTimeout(() => {
      timers.delete(worktreeId)
      const worktree = store.getWorktree(worktreeId)
      if (worktree === undefined) return
      computeChanges(worktree, true)
        .catch((error: unknown) => onError('worktree changes refresh', error))
    }, CHANGES_AFTER_TURN_MS))
  }

  function forget(worktreeId: Id): void {
    prCache.delete(worktreeId)
    latest.delete(worktreeId)
    changesCache.delete(worktreeId)
    const pending = timers.get(worktreeId)
    if (pending !== undefined) clearTimeout(pending)
    timers.delete(worktreeId)
  }

  async function addRepo(rawFolder: unknown): Promise<Repo> {
    const folder = assertNonEmptyString(rawFolder, 'folder', MAX_PATH_LENGTH)
    const root = await resolveRepoRoot(folder)
    // A drive root (D:\) has no basename; the worktrees folder still needs a usable name.
    return store.addRepo({ name: path.basename(root) || repoFolderName(root), path: root })
  }

  async function createWorktree(raw: unknown): Promise<CreateWorktreeResult> {
    const input = asCreateWorktreeInput(raw)
    const repo = repoOrThrow(input.repoId)
    const name = validateWorktreeName(input.name)
    // D88: check the session BEFORE anything is created on disk.
    if (input.moveSessionId !== undefined) {
      const mover = store.get().sessions.find((x) => x.id === input.moveSessionId)
      if (mover === undefined) throw new Error(`Unknown session: ${input.moveSessionId}`)
      if (mover.worktreeId !== undefined) throw new Error(`"${mover.name}" is already a Code session.`)
      if (mover.role === 'jarvis') throw new Error('The Jarvis session cannot move to Code mode.')
    }
    let worktree: Worktree
    if (input.source === 'main') {
      // D57: the repo's own folder as a workspace. No branch is created; nothing on disk changes.
      const open = (store.get().worktrees ?? []).find((w) => w.repoId === repo.id && w.main === true)
      if (open !== undefined) throw new Error(`The repository folder is already open in SessionDeck as "${open.name}".`)
      const head = await listBranches(repo.path)
      const branch = head.current ?? 'HEAD'
      const baseCommit = await resolveCommit(repo.path, 'HEAD')
      worktree = store.addWorktree({ repoId: repo.id, name, branch, path: repo.path, baseBranch: branch, baseCommit, main: true })
    } else {
      const configured = store.getSettings().code.worktreesRoot
      const root = configured.length > 0 ? configured : defaultWorktreesRoot(deps.homedir)
      const created = await createGitWorktree({
        repoPath: repo.path, repoName: repo.name, root, name, baseBranch: input.baseBranch,
        ...(input.source === 'existing' && input.branch !== undefined ? { existingBranch: input.branch } : {})
      })
      worktree = store.addWorktree({
        repoId: repo.id, name: created.name, branch: created.branch, path: created.path, baseBranch: input.baseBranch, baseCommit: created.baseCommit
      })
    }
    try {
      const session = input.moveSessionId !== undefined ? controller.moveToWorktree(input.moveSessionId, worktree.id) : controller.createSession({
        cwd: worktree.path, agent: input.agent, worktreeId: worktree.id, ...(input.cliAgent !== undefined ? { cliAgent: input.cliAgent } : {}), ...(input.model !== undefined ? { model: input.model } : {})
      })
      return { worktree, session }
    } catch (error) {
      // Its session never started, so the worktree has no sessions: remove it again instead of leaving a
      // sessionless one (before Fix B there was no way back once the row button had no open session).
      store.removeWorktree(worktree.id)
      forget(worktree.id)
      const reason = errorMessage(error)
      throw new Error(
        `The worktree could not be created: its session did not start (${reason}). Nothing was kept — files stay on disk.`
      )
    }
  }

  /**
   * D102: a new branch + worktree of the repo with NO session in it (the Office starts its developer there). The
   * branch starts from the repo's current branch, so the developer builds on what the user has checked out.
   */
  async function createBareWorktree(repoId: Id, rawName: string): Promise<Worktree> {
    const repo = repoOrThrow(repoId)
    const name = validateWorktreeName(rawName)
    const head = await listBranches(repo.path)
    if (head.current === null) throw new Error(`The repository ${repo.name} has no checked-out branch (detached HEAD).`)
    const configured = store.getSettings().code.worktreesRoot
    const root = configured.length > 0 ? configured : defaultWorktreesRoot(deps.homedir)
    const created = await createGitWorktree({ repoPath: repo.path, repoName: repo.name, root, name, baseBranch: head.current })
    return store.addWorktree({
      repoId: repo.id, name: created.name, branch: created.branch, path: created.path, baseBranch: head.current, baseCommit: created.baseCommit
    })
  }

  async function fileDiff(rawId: unknown, rawPath: unknown): Promise<FileDiff> {
    const worktree = worktreeOrThrow(assertId(rawId, 'worktree id'))
    const filePath = assertNonEmptyString(rawPath, 'file path', MAX_PATH_LENGTH)
    const current = latest.get(worktree.id) ?? await computeChanges(worktree)
    return readFileDiff(worktree, filePath, current)
  }

  // D86: discard always works from a freshly computed list (never the cache), and afterwards recomputes so every
  // open Changes view (side panel, detached window) shows the new state.
  async function discardOneFile(rawId: unknown, rawPath: unknown): Promise<DiscardResult> {
    const worktree = worktreeOrThrow(assertId(rawId, 'worktree id'))
    const filePath = assertNonEmptyString(rawPath, 'file path', MAX_PATH_LENGTH)
    const current = await computeChanges(worktree, true)
    const result = await discardFile(worktree, filePath, current)
    if (result.ok) await computeChanges(worktree, true)
    return result
  }

  async function discardOneHunk(rawId: unknown, rawPath: unknown, rawIndex: unknown, rawHeader: unknown): Promise<DiscardResult> {
    const worktree = worktreeOrThrow(assertId(rawId, 'worktree id'))
    const filePath = assertNonEmptyString(rawPath, 'file path', MAX_PATH_LENGTH)
    if (typeof rawIndex !== 'number' || !Number.isInteger(rawIndex) || rawIndex < 0) throw new Error('hunk index must be a non-negative integer')
    const header = assertNonEmptyString(rawHeader, 'hunk header', MAX_PATH_LENGTH)
    const current = await computeChanges(worktree, true)
    const result = await discardHunk(worktree, filePath, rawIndex, header, current)
    if (result.ok) await computeChanges(worktree, true)
    return result
  }

  async function filePreview(rawId: unknown, rawPath: unknown): Promise<FilePreview> {
    const worktree = worktreeOrThrow(assertId(rawId, 'worktree id'))
    const filePath = assertNonEmptyString(rawPath, 'file path', MAX_PATH_LENGTH)
    return readWorktreePreview(worktree, filePath)
  }

  function branches(repoId: Id): Promise<RepoBranches> {
    return listBranches(repoOrThrow(repoId).path)
  }

  /** `allowCached`: a background poll may take a result younger than CHANGES_CACHE_TTL_MS; every other caller gets a fresh scan. */
  function changes(worktreeId: Id, allowCached = false): Promise<WorktreeChanges> {
    const worktree = worktreeOrThrow(worktreeId)
    if (!allowCached) return computeChanges(worktree, true)
    // A run already in flight (or queued behind a forced one) is newer than the cache: share it, never start another.
    const queued = trailing.get(worktreeId)
    if (queued !== undefined) return queued
    const running = inFlight.get(worktreeId)
    if (running !== undefined) return running
    const cached = changesCache.get(worktreeId)
    if (cached !== undefined) {
      const age = deps.now() - cached.at
      if (age >= 0 && age < CHANGES_CACHE_TTL_MS) return Promise.resolve(cached.result)
    }
    // G2/G5: pollers and panels share a recent result instead of each starting its own git scan.
    return computeChanges(worktree)
  }

  async function setCompareRef(worktreeId: Id, rawRef: string | null): Promise<WorktreeChanges> {
    const worktree = worktreeOrThrow(worktreeId)
    const ref = rawRef === null ? null : rawRef.trim()
    if (ref !== null) {
      if (!isCompareRef(ref)) throw new Error(compareRefError(ref))
      await resolveCompareRef(worktree.path, ref)
    }
    store.setWorktreeCompareRef(worktreeId, ref)
    changesCache.delete(worktreeId)
    return computeChanges(worktreeOrThrow(worktreeId), true)
  }

  function compareChoices(worktreeId: Id): Promise<CompareChoices> {
    const worktree = worktreeOrThrow(worktreeId)
    return readCompareChoices(worktree.path, worktree.baseBranch, worktree.compareRef ?? null)
  }

  /** Runs a conflict action on a freshly computed list, then recomputes so every window shows the new state. */
  async function afterConflict(worktreeId: Id, action: (worktree: Worktree, current: WorktreeChanges) => Promise<ConflictResult>): Promise<ConflictResult> {
    const worktree = worktreeOrThrow(worktreeId)
    const current = await computeChanges(worktree, true)
    const result = await action(worktree, current)
    await computeChanges(worktree, true)
    return result
  }

  const prCache = new Map<Id, WorktreePrStatus>()
  /** gh makes a network call: a sidebar of many worktrees asks at most two at a time. */
  const prSlots = createLimiter(2)
  const prInFlight = new Map<Id, Promise<WorktreePrStatus>>()
  function prKey(status: WorktreePrStatus): string {
    return JSON.stringify([status.pr === null ? null : { ...status.pr, checkedAt: 0 }, status.reason ?? null, status.error ?? null])
  }
  function prStatus(worktreeId: Id, allowCached = false): Promise<WorktreePrStatus> {
    const worktree = worktreeOrThrow(worktreeId)
    const cached = prCache.get(worktreeId)
    if (allowCached && cached !== undefined && deps.now() - cached.checkedAt < PR_CACHE_TTL_MS) return Promise.resolve(cached)
    const running = prInFlight.get(worktreeId)
    if (running !== undefined) return running
    const next = prSlots(() => readWorktreePr(worktree, { ghReady: deps.ghReady, now: deps.now })).then((status) => {
      const previous = prCache.get(worktreeId)
      if (store.getWorktree(worktreeId) !== undefined) prCache.set(worktreeId, status)
      if (previous === undefined || prKey(previous) !== prKey(status)) broadcast(IPC.evWorktreePr, status)
      return status
    }).finally(() => prInFlight.delete(worktreeId))
    prInFlight.set(worktreeId, next)
    return next
  }

  // D123 Wave 5 (#28): a worktree whose Changes view is open is watched (files + its git dir) instead of polled.
  const watchedBy = new Map<number, { readonly sender: WebContents; readonly ids: Map<Id, number> }>()
  const watcher = createWorktreeWatcher({
    onChange: (worktreeId) => {
      const worktree = store.getWorktree(worktreeId)
      if (worktree === undefined) return
      computeChanges(worktree, true).then((changes) => {
        // Straight to every window watching it (a detached Changes window gets no broadcast).
        for (const { sender, ids } of watchedBy.values()) {
          if (ids.has(worktreeId) && !sender.isDestroyed()) sender.send(IPC.evWorktreeChanges, changes)
        }
      }, (error: unknown) => onError('worktree watch refresh', error))
    }
  })
  async function setWatch(sender: WebContents, worktreeId: Id, on: boolean): Promise<boolean> {
    const worktree = worktreeOrThrow(worktreeId)
    let entry = watchedBy.get(sender.id)
    if (on) {
      const count = entry?.ids.get(worktreeId)
      if (entry !== undefined && count !== undefined) {
        entry.ids.set(worktreeId, count + 1)
        return true
      }
      const gitDir = await gitDirOf(worktree.path)
      const ok = watcher.acquire(worktreeId, gitDir !== null && !gitDir.startsWith(worktree.path) ? [worktree.path, gitDir] : [worktree.path])
      if (!ok) return false
      if (entry === undefined) {
        entry = { sender, ids: new Map<Id, number>() }
        watchedBy.set(sender.id, entry)
        const senderId = sender.id
        sender.once('destroyed', () => {
          const gone = watchedBy.get(senderId)
          if (gone === undefined) return
          for (const id of gone.ids.keys()) watcher.release(id)
          watchedBy.delete(senderId)
        })
      }
      entry.ids.set(worktreeId, 1)
      return true
    }
    const count = entry?.ids.get(worktreeId)
    if (entry === undefined || count === undefined) return false
    if (count > 1) entry.ids.set(worktreeId, count - 1)
    else {
      entry.ids.delete(worktreeId)
      watcher.release(worktreeId)
    }
    return false
  }

  const PICKS: ReadonlySet<string> = new Set(['ours', 'theirs', 'both', 'base'])
  const conflicts: CodeWiring['conflicts'] = {
    read: async (worktreeId, filePath) => {
      const worktree = worktreeOrThrow(worktreeId)
      return readConflictFile(worktree, filePath, latest.get(worktreeId) ?? await computeChanges(worktree, true))
    },
    pick: (worktreeId, filePath, picks) => afterConflict(worktreeId, (wt, current) => writeConflictPicks(wt, filePath, picks, current)),
    mark: (worktreeId, filePath, how) => afterConflict(worktreeId, (wt, current) => markConflictResolved(wt, filePath, how, current)),
    continueOperation: (worktreeId) => afterConflict(worktreeId, (wt, current) => continueOperation(wt, current)),
    abortOperation: (worktreeId) => afterConflict(worktreeId, (wt) => abortOperation(wt))
  }

  function asPicks(raw: unknown): (ConflictPick | null)[] {
    if (!Array.isArray(raw) || raw.length > 1000) throw new Error('picks must be a list of at most 1000 entries')
    return raw.map((pick: unknown): ConflictPick | null => {
      if (pick === null) return null
      if (typeof pick !== 'string' || !PICKS.has(pick)) throw new Error('a pick must be ours, theirs, both, base or null')
      return pick as ConflictPick
    })
  }

  function removeWorktree(worktreeId: Id): void {
    forget(worktreeId)
    controller.removeWorktree(worktreeId)
  }

  function removeRepo(id: Id): void {
    for (const worktree of store.get().worktrees ?? []) {
      if (worktree.repoId === id) forget(worktree.id)
    }
    controller.removeRepo(id)
  }

  const git = createCodeGitOps({
    store,
    removeFromSessionDeck: removeWorktree,
    refreshChanges: (worktree) => computeChanges(worktree, true),
    latestChanges: (id) => latest.get(id),
    openExternal: deps.openExternal,
    ghReady: deps.ghReady
  })

  function registerIpc(): void {
    ipcMain.handle(IPC.repoAdd, (_event, raw: unknown) => addRepo(raw))
    ipcMain.handle(IPC.repoRemove, (_event, rawId: unknown): void => removeRepo(assertId(rawId, 'repo id')))
    ipcMain.handle(IPC.repoSetCollapsed, (_event, rawId: unknown, rawCollapsed: unknown): void => {
      store.setRepoCollapsed(assertId(rawId, 'repo id'), assertBoolean(rawCollapsed, 'collapsed'))
    })
    ipcMain.handle(IPC.repoBranches, (_event, rawId: unknown): Promise<RepoBranches> => branches(assertId(rawId, 'repo id')))
    ipcMain.handle(IPC.worktreeCreate, (_event, raw: unknown) => createWorktree(raw))
    ipcMain.handle(IPC.worktreeRemove, (_event, rawId: unknown, rawOptions: unknown) =>
      git.remove(assertId(rawId, 'worktree id'), asWorktreeRemoveOptions(rawOptions)))
    ipcMain.handle(IPC.worktreeRemovalInfo, (_event, rawId: unknown) => git.removalInfo(assertId(rawId, 'worktree id')))
    ipcMain.handle(IPC.worktreeBranchStatus, (_event, rawId: unknown) => git.branchStatus(assertId(rawId, 'worktree id')))
    ipcMain.handle(IPC.worktreeCommit, (_event, raw: unknown) => git.commit(asCommitInput(raw)))
    // D123: a push or a new PR changes what the PR pill shows; read it again right after.
    const refreshPr = (id: Id): void => { prStatus(id).catch((error: unknown) => onError('worktree pr status', error)) }
    ipcMain.handle(IPC.worktreePush, async (_event, rawId: unknown) => {
      const id = assertId(rawId, 'worktree id')
      const result = await git.push(id)
      refreshPr(id)
      return result
    })
    ipcMain.handle(IPC.worktreeOpenInEditor, (_event, rawId: unknown, rawPath: unknown, rawLine: unknown) => {
      const worktree = store.getWorktree(assertId(rawId, 'worktree id'))
      if (worktree === undefined) throw new Error('Worktree not found')
      const line = typeof rawLine === 'number' ? rawLine : 1
      return openInEditor(createEditorDeps(), worktree.path, assertNonEmptyString(rawPath, 'file path'), line)
    })
    ipcMain.handle(IPC.worktreePull, (_event, rawId: unknown) => git.pull(assertId(rawId, 'worktree id')))
    ipcMain.handle(IPC.worktreeCreatePr, async (_event, rawId: unknown, raw: unknown) => {
      const id = assertId(rawId, 'worktree id')
      const result = await git.createPr(id, asPullRequestInput(raw))
      refreshPr(id)
      return result
    })
    ipcMain.handle(IPC.worktreeMerge, (_event, rawId: unknown) => git.merge(assertId(rawId, 'worktree id')))
    ipcMain.handle(IPC.worktreeSetCollapsed, (_event, rawId: unknown, rawCollapsed: unknown): void => {
      store.setWorktreeCollapsed(assertId(rawId, 'worktree id'), assertBoolean(rawCollapsed, 'collapsed'))
    })
    ipcMain.handle(
      IPC.worktreeChanges,
      (_event, rawId: unknown, rawOptions?: unknown): Promise<WorktreeChanges> =>
        changes(assertId(rawId, 'worktree id'), isRecord(rawOptions) && rawOptions.allowCached === true)
    )
    ipcMain.handle(IPC.worktreeSetCompareRef, (_event, rawId: unknown, rawRef: unknown) => {
      if (rawRef !== null && typeof rawRef !== 'string') throw new Error('compare ref must be a string or null')
      return setCompareRef(assertId(rawId, 'worktree id'), rawRef)
    })
    ipcMain.handle(IPC.worktreeCompareChoices, (_event, rawId: unknown) => compareChoices(assertId(rawId, 'worktree id')))
    const filePathArg = (raw: unknown): string => assertNonEmptyString(raw, 'file path', MAX_PATH_LENGTH)
    ipcMain.handle(IPC.worktreeConflictRead, (_event, rawId: unknown, rawPath: unknown) => conflicts.read(assertId(rawId, 'worktree id'), filePathArg(rawPath)))
    ipcMain.handle(IPC.worktreeConflictPick, (_event, rawId: unknown, rawPath: unknown, rawPicks: unknown) =>
      conflicts.pick(assertId(rawId, 'worktree id'), filePathArg(rawPath), asPicks(rawPicks)))
    ipcMain.handle(IPC.worktreeConflictMark, (_event, rawId: unknown, rawPath: unknown, rawHow: unknown) => {
      if (rawHow !== 'keep' && rawHow !== 'delete') throw new Error('how must be keep or delete')
      return conflicts.mark(assertId(rawId, 'worktree id'), filePathArg(rawPath), rawHow)
    })
    ipcMain.handle(IPC.worktreeOperationContinue, (_event, rawId: unknown) => conflicts.continueOperation(assertId(rawId, 'worktree id')))
    ipcMain.handle(IPC.worktreeOperationAbort, (_event, rawId: unknown) => conflicts.abortOperation(assertId(rawId, 'worktree id')))
    ipcMain.handle(IPC.worktreeWatchCount, (): number => watcher.size())
    ipcMain.handle(IPC.worktreeWatch, (event, rawId: unknown, rawOn: unknown) =>
      setWatch(event.sender, assertId(rawId, 'worktree id'), assertBoolean(rawOn, 'on')))
    ipcMain.handle(IPC.worktreePrStatus, (_event, rawId: unknown, rawOptions?: unknown) =>
      prStatus(assertId(rawId, 'worktree id'), isRecord(rawOptions) && rawOptions.allowCached === true))
    // D123: opens the PR page main read from gh (never a URL from the renderer).
    ipcMain.handle(IPC.worktreeOpenPr, async (_event, rawId: unknown): Promise<void> => {
      const status = await prStatus(assertId(rawId, 'worktree id'), true)
      if (status.pr === null) throw new Error('This worktree has no pull request.')
      await deps.openExternal(status.pr.url)
    })
    ipcMain.handle(IPC.worktreeFileDiff, (_event, rawId: unknown, rawPath: unknown) => fileDiff(rawId, rawPath))
    ipcMain.handle(IPC.worktreeDiscardFile, (_event, rawId: unknown, rawPath: unknown) => discardOneFile(rawId, rawPath))
    ipcMain.handle(IPC.worktreeDiscardHunk, (_event, rawId: unknown, rawPath: unknown, rawIndex: unknown, rawHeader: unknown) => discardOneHunk(rawId, rawPath, rawIndex, rawHeader))
    ipcMain.handle(IPC.filePreviewRead, (_event, rawId: unknown, rawPath: unknown) => filePreview(rawId, rawPath))
  }

  return {
    registerIpc,
    addRepo,
    createWorktree,
    createBareWorktree,
    branches,
    changes,
    removeWorktree,
    removeRepo,
    fileDiff,
    setCompareRef,
    compareChoices,
    conflicts,
    prStatus,
    git,
    onHookEvent: (event) => {
      if (event.event !== 'Stop') return
      const worktreeId = store.get().sessions.find((s) => s.id === event.sessionId)?.worktreeId
      if (worktreeId !== undefined) scheduleRefresh(worktreeId)
    },
    shutdown: () => {
      watcher.closeAll()
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
    }
  }
}
