// Shared contract: Code mode - repos, worktrees, the git results and the changed-file lists.
// Split out of the old single-file contract; this file is re-exported by ../types.ts, so every caller keeps
// the same import path.

import type { Id, AgentKind } from './base'
import type { Session } from './session'


/** Code mode (D31): a git repository the user added. Worktrees are created from it. */
export interface Repo {
  readonly id: Id
  /** Display name: the folder name of `path`. */
  readonly name: string
  /** Absolute path of the repository's main working tree (git top-level), Windows separators. Unique. */
  readonly path: string
  readonly createdAt: number // epoch ms
  readonly collapsed: boolean
}


/** Code mode (D31): a linked git worktree on its own branch, created by SessionDeck from a Repo. */
export interface Worktree {
  readonly id: Id
  readonly repoId: Id
  /** Display name the user typed (1..WORKTREE_NAME_MAX chars). */
  readonly name: string
  /** Branch created for it (`git worktree add -b <branch>`). */
  readonly branch: string
  /** Absolute path of the worktree folder, Windows separators. Unique. */
  readonly path: string
  /** Local branch it was created from; changes are shown against merge-base(baseBranch, HEAD). */
  readonly baseBranch: string
  /** Commit of baseBranch at creation (fallback base when baseBranch no longer exists). 40-char hex sha. */
  readonly baseCommit: string
  readonly createdAt: number // epoch ms
  readonly collapsed: boolean
  /** D57: the repo's own folder (its main checkout), opened as a workspace; no branch was created for it. */
  readonly main?: boolean
  /**
   * D151 (#8): a branch, tag or commit the Changes panel compares with instead of merge-base(baseBranch, HEAD).
   * Absent = the base as before. Validated by `isCompareRef`.
   */
  readonly compareRef?: string
}

/** D151 (#8): longest compare ref accepted (a branch, tag, sha or `main~3`). */
export const COMPARE_REF_MAX = 200
const COMPARE_REF_PATTERN = /^[A-Za-z0-9._/@~^{}+-]+$/

/** A compare ref git can read as one revision: no leading dash (never an option), no range, no whitespace. */
export function isCompareRef(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= COMPARE_REF_MAX && !value.startsWith('-') &&
    !value.includes('..') && !value.includes('@{') && COMPARE_REF_PATTERN.test(value)
}

/** D151 (#8): what the Compare picker offers for one worktree. */
export interface CompareChoices {
  readonly baseBranch: string
  readonly compareRef: string | null
  /** Local branches, then remote-tracking ones (`origin/main`), at most 100 in all. */
  readonly branches: readonly string[]
  /** Newest tags first, at most 30. */
  readonly tags: readonly string[]
  /** The last commits of HEAD, newest first, at most 20. */
  readonly commits: readonly { readonly sha: string; readonly subject: string }[]
}


export const WORKTREE_NAME_MAX = 60


/** D57: where a Code mode workspace comes from. new = a new branch from baseBranch; existing = an existing local branch; main = the repo's own folder. */
export type WorktreeSource = 'new' | 'existing' | 'main'


/** Code mode: create a branch + worktree from a repo and start the first session in it. */
export interface CreateWorktreeInput {
  readonly repoId: Id
  /** 1..WORKTREE_NAME_MAX chars; the branch and folder name are derived from it (see branchNameFor). */
  readonly name: string
  /** An existing local branch of the repo: the new branch starts from it, and changes are shown against it. */
  readonly baseBranch: string
  /** D57: absent = 'new'. */
  readonly source?: WorktreeSource
  /** D57, source 'existing': the local branch to check out (it must not be open in another worktree). */
  readonly branch?: string
  /** D88: an Ops session to move into the new worktree INSTEAD of starting a first session there (agent/model are then ignored). */
  readonly moveSessionId?: Id
  /** Agent of the first session started in the new worktree. */
  readonly agent: AgentKind
  /** OpenCode only: "provider/model". */
  readonly model?: string
  /** D92: with agent 'shell', the first session runs this extra agent CLI (registry id). */
  readonly cliAgent?: string
}


export interface CreateWorktreeResult {
  readonly worktree: Worktree
  readonly session: Session
}


/** Local branches of a repo, for the New worktree dialog. */
export interface RepoBranches {
  /** Branch checked out in the repo's main working tree; null = detached HEAD. */
  readonly current: string | null
  /** Local branch names (refs/heads), sorted. */
  readonly branches: readonly string[]
  /** D57: branches checked out in a worktree (the main one included), with its folder. Git allows one worktree per branch. */
  readonly checkedOut?: readonly { readonly branch: string; readonly path: string }[]
}


/** How a file differs from the worktree's base. */
export type ChangeKind = 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked'


export interface ChangedFile {
  /** Path relative to the worktree root, forward slashes. For a rename: the new path. */
  readonly path: string
  /** Renames only: the old path. */
  readonly oldPath?: string
  readonly kind: ChangeKind
  /** Changed line counts; null for binary files (or an untracked file too large to count). */
  readonly additions: number | null
  readonly deletions: number | null
  /** D60: true = the file also differs from HEAD (staged, unstaged or untracked), so it can still be committed. Absent = committed already. */
  readonly uncommitted?: boolean
  /** D151 (#9): git lists the path as unmerged (a merge, rebase, cherry-pick or revert stopped on it). */
  readonly conflict?: boolean
}

/** D151 (#9): a git operation stopped half way in a worktree (conflicts to resolve, then Continue or Abort). */
export type ConflictOperation = 'merge' | 'rebase' | 'cherry-pick' | 'revert'

/** D151 (#9): the text of one conflicted file, read for the conflict view (capped at CONFLICT_FILE_MAX_BYTES). */
export interface ConflictFile {
  readonly worktreeId: Id
  readonly path: string
  /** null = the file is not in the working tree (deleted on one side): keep or delete it as a whole. */
  readonly text: string | null
  /** The file was too large to resolve here: open it in the editor. */
  readonly tooLarge: boolean
}

export const CONFLICT_FILE_MAX_BYTES = 1024 * 1024

/** D151 (#9): what one conflict block becomes. */
export type ConflictPick = 'ours' | 'theirs' | 'both' | 'base'

/** D151 (#9): a conflict action's answer; error = a readable sentence, nothing changed. */
export interface ConflictResult {
  readonly ok: boolean
  readonly error?: string
}


/** D60: where a worktree's branch stands against its remote and base (Changes panel: Push, Create PR, Merge). */
export interface BranchStatus {
  readonly worktreeId: Id
  /** Checked-out branch; null = detached HEAD. */
  readonly branch: string | null
  readonly baseBranch: string
  /** The remote a push goes to (the upstream's remote, else "origin", else the only remote); null = no remote. */
  readonly remote: string | null
  /** e.g. "origin/fix-login"; null = the branch was never pushed. */
  readonly upstream: string | null
  /** Commits a push would send: ahead of the upstream, or (never pushed) commits on the branch that the base lacks. */
  readonly ahead: number
  /** Commits on the upstream the branch lacks (as of the last fetch). */
  readonly behind: number
  /** Files that differ from HEAD (what Commit can take). */
  readonly uncommitted: number
  /** D57: the repository's own folder (no Merge into base, no delete from disk). */
  readonly repoFolder: boolean
  /** The host's new-pull-request page for this branch (GitHub, GitLab, Bitbucket); null = unknown host or no remote. */
  readonly compareUrl: string | null
  /** GitHub CLI installed and signed in: Create PR makes the PR itself. */
  readonly ghReady: boolean
  /** Readable reason when the status could not be read (other fields are then defaults). */
  readonly error?: string
}

/** D151 (Wave 3): the GitHub pull request of a worktree's branch and its rolled-up CI checks (read with gh). */
export interface WorktreePr {
  readonly url: string
  readonly number: number
  readonly state: 'open' | 'merged' | 'closed'
  /** 'none' = the repository has no checks on it. */
  readonly checks: 'pending' | 'pass' | 'fail' | 'none'
  readonly failing?: readonly string[]
  readonly title?: string
  readonly draft?: boolean
  readonly checkedAt: number
}

/**
 * D151: what the PR pill shows. pr null + reason = why there is no status: 'no-gh' (GitHub CLI missing or signed out),
 * 'not-github' (no GitHub remote), 'no-branch' (detached HEAD), 'none' (no PR for the branch), 'error' (see error).
 */
export interface WorktreePrStatus {
  readonly worktreeId: Id
  readonly pr: WorktreePr | null
  readonly reason?: 'no-gh' | 'not-github' | 'no-branch' | 'none' | 'error'
  readonly error?: string
  readonly checkedAt: number
}


/** D60: commit the given changed files of a worktree. */
export interface CommitInput {
  readonly worktreeId: Id
  readonly message: string
  /** Paths from the Changes list that are uncommitted (1..CHANGES_MAX_FILES). */
  readonly paths: readonly string[]
}


export interface CommitResult {
  readonly sha: string
  /** First line of the message. */
  readonly subject: string
  readonly files: number
}


export interface PushResult {
  readonly remote: string
  readonly branch: string
}


/** D89: how a changed file was opened: VS Code at the line, or the OS default app (no line). */
export interface OpenInEditorResult {
  readonly via: 'vscode' | 'default'
  readonly file: string
  readonly line: number
}


/** Fetch + fast-forward only: `updated` is false when the branch was already up to date. */
export interface PullResult {
  readonly remote: string
  readonly branch: string
  readonly updated: boolean
}


/** D60: title/body for a PR made with the GitHub CLI (ignored when the browser page is opened instead). */
export interface PullRequestInput {
  readonly title?: string
  readonly body?: string
}


export interface PullRequestResult {
  readonly url: string
  /** true = the GitHub CLI created the PR; false = the host's new-pull-request page was opened in the browser. */
  readonly created: boolean
}


export interface MergeResult {
  readonly merged: boolean
  /** What happened, in plain words ("Merged fix-login into main.", "Already up to date."). */
  readonly message: string
  /** Files that conflicted (the merge was undone). */
  readonly conflicts?: readonly string[]
}


/** D60: what removing a worktree from disk would lose (the Remove dialog's warnings). */
export interface WorktreeRemovalInfo {
  readonly worktreeId: Id
  readonly repoFolder: boolean
  readonly branch: string
  readonly baseBranch: string
  readonly path: string
  readonly uncommitted: number
  /** The branch's commits are all in the base branch (deleting it loses nothing). */
  readonly branchMerged: boolean
  readonly folderExists: boolean
}


export interface WorktreeRemoveOptions {
  /** Also `git worktree remove` the folder and delete the branch (never for the repository folder). */
  readonly deleteFromDisk?: boolean
  /** With deleteFromDisk: delete even with uncommitted files (they are lost). */
  readonly discardChanges?: boolean
  /** With deleteFromDisk: delete the branch even when it has commits the base lacks (`git branch -D`). */
  readonly deleteUnmergedBranch?: boolean
}


export interface WorktreeRemoveResult {
  readonly folderDeleted: boolean
  readonly branchDeleted: boolean
  /** Why something stayed on disk, in plain words; absent when everything asked for was done. */
  readonly note?: string
}


/** Everything that differs between merge-base(baseBranch, HEAD) and the worktree on disk (committed, staged, unstaged, untracked). */
export interface WorktreeChanges {
  readonly worktreeId: Id
  /** Sorted by path. At most CHANGES_MAX_FILES entries (truncated = true when there were more). */
  readonly files: readonly ChangedFile[]
  readonly truncated: boolean
  /** Sums of the known counts. */
  readonly additions: number
  readonly deletions: number
  readonly computedAt: number // epoch ms
  /** User-readable reason when the changes could not be read (folder missing, git missing...). files is [] then. */
  readonly error?: string
  /** D151 (#8): set when this result was compared with the worktree's compare ref instead of its base. */
  readonly compareRef?: string
  /** D151 (#8): the base branch the default comparison uses (shown in the Compare picker). */
  readonly baseBranch?: string
  /** D151 (#9): a merge/rebase/cherry-pick/revert is in progress in this worktree. */
  readonly operation?: ConflictOperation
}


export interface FileDiff {
  readonly worktreeId: Id
  readonly path: string
  /** Unified diff text (git diff output) of this one file; '' when binary. Cut at DIFF_MAX_BYTES. */
  readonly diff: string
  readonly binary: boolean
  readonly truncated: boolean
}


export const CHANGES_MAX_FILES = 500

export const DIFF_MAX_BYTES = 512 * 1024


/** Rendered preview of one worktree file (Code mode, rich previews): image or text/markdown. */
export interface FilePreview {
  readonly worktreeId: Id
  readonly path: string
  readonly kind: 'image' | 'markdown' | 'text'
  /** image: the bytes as a base64 data-URL payload (mime included in the renderer's src). */
  readonly base64: string
  /** markdown/text: the decoded content (capped; truncated says so). */
  readonly content: string
  readonly mime: string
  /** True when the file exceeded its size cap and was cut (markdown/text only). */
  readonly truncated: boolean
}


/** Size caps of a rendered preview (server-side, previewRead.ts). */
export const PREVIEW_IMAGE_MAX_BYTES = 5 * 1024 * 1024

export const PREVIEW_TEXT_MAX_BYTES = 500 * 1024
